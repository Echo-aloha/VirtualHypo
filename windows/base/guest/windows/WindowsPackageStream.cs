#nullable enable annotations
using System.Buffers.Binary;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace VirtualHypo.Windows;

// The data connection carries one package. No business operation is encoded in a DATA frame.
internal static class WindowsPackageStream
{
    internal const int Chunk = 65536;
    internal const int InputLimit = 4 + WindowsProject.MaxHeader + WindowsProject.MaxInput;
    internal const int ResultLimit = 4 + WindowsProject.MaxHeader + WindowsProject.MaxOutput;
    private const int HelloLimit = 4096, TagBytes = 32;
    private const byte Data = 0, Finish = 1;
    private static readonly TimeSpan Idle = TimeSpan.FromSeconds(5);
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        RespectRequiredConstructorParameters = true,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    internal sealed record Validation(Guid RunId,string ReleaseDigest);
    internal sealed record Ticket(Guid VmId, Guid DeploymentId, Guid NodeId, Guid EnvironmentId,
        Guid BootId, Guid SessionId, Guid AgentId, long Generation, Guid RequestId, Guid TaskId,
        Guid PackageId, Guid TransferId, Guid AttemptId, string Direction, int Size, string Sha256,
        string BindingDigest, long Expires, Validation? Acceptance = null)
    {
        internal bool MatchesPackage(Ticket other) =>
            this with { TransferId = other.TransferId, Expires = other.Expires } == other;
    }
    internal sealed record PeerStamp(int Pid, long Created);
    internal sealed record Hello(Ticket Ticket, string Nonce, PeerStamp Instance);

    private static PeerStamp Current()
    {
        using var process=Process.GetCurrentProcess();
        return new PeerStamp(process.Id,process.StartTime.ToFileTimeUtc());
    }

    internal static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    internal static void Check(Ticket t)
    {
        if (t is null) throw new InvalidDataException("PACKAGE_TICKET");
        if (new[] { t.VmId,t.DeploymentId,t.NodeId,t.EnvironmentId,t.BootId,t.SessionId,t.AgentId,t.RequestId,t.TaskId,t.PackageId,t.TransferId }
            .Contains(Guid.Empty) || t.Generation < 1 || t.Size < 5 ||
            t.Direction is not ("input" or "result") ||
            (t.Direction == "input" ? t.Size > InputLimit : t.Size > ResultLimit || t.AttemptId == Guid.Empty) ||
            !IsDigest(t.Sha256) || !IsDigest(t.BindingDigest) ||
            t.Acceptance is { } gate && (gate.RunId==Guid.Empty||t.TaskId!=gate.RunId||t.RequestId!=gate.RunId||
                !IsDigest(gate.ReleaseDigest)||t.BindingDigest!=gate.ReleaseDigest) ||
            t.Expires <= Now() || t.Expires > Now() + 60000)
            throw new InvalidDataException("PACKAGE_TICKET");
    }
    internal static bool IsDigest(string? value) =>
        value is { Length: 64 } && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static void Open(Ticket t)
    {
        if (t.Expires <= Now()) throw new TimeoutException("PACKAGE_EXPIRED");
    }
    private static byte[] Mac(byte[] key, string label, params byte[][] bytes)
    {
        using var mac = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256, key);
        mac.AppendData(Encoding.ASCII.GetBytes("VH3-AB23/v1/" + label + "/"));
        foreach (var piece in bytes) mac.AppendData(piece);
        return mac.GetHashAndReset();
    }
    private static byte[] FrameMac(byte[] key, byte[] header, byte[] bytes, int n)
    {
        using var mac = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256, key);
        mac.AppendData("VH3-AB23/v1/frame/"u8);
        mac.AppendData(header);
        mac.AppendData(bytes.AsSpan(0, n));
        return mac.GetHashAndReset();
    }
    internal static byte[] Derive(byte[] key, string hop)
    {
        if (key.Length != 32) throw new InvalidDataException("PACKAGE_KEY");
        return Mac(key, hop);
    }
    private static void Verify(byte[] actual, byte[] expected)
    {
        if (!CryptographicOperations.FixedTimeEquals(actual, expected))
            throw new InvalidDataException("PACKAGE_AUTHENTICATION");
    }

    private static async Task Read(Stream stream, Memory<byte> bytes, CancellationToken stop)
    {
        while (bytes.Length > 0)
        {
            using var idle = CancellationTokenSource.CreateLinkedTokenSource(stop);
            idle.CancelAfter(Idle);
            int read = await stream.ReadAsync(bytes, idle.Token);
            if (read == 0) throw new EndOfStreamException("PACKAGE_TRUNCATED");
            bytes = bytes[read..];
        }
    }
    private static async Task Write(Stream stream, ReadOnlyMemory<byte> bytes, CancellationToken stop)
    {
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(stop);
        idle.CancelAfter(Idle);
        await stream.WriteAsync(bytes, idle.Token);
    }
    private static async Task<byte[]> Read(Stream stream, int size, CancellationToken stop)
    {
        byte[] value = new byte[size];
        await Read(stream, value.AsMemory(), stop);
        return value;
    }
    private static string Hex(byte[] bytes) => Convert.ToHexStringLower(bytes);

    internal sealed class Link(Stream stream, Ticket ticket, byte[] key, Action? verifyPeer = null,
        WindowsPackageTrace? trace = null) : IDisposable
    {
        internal Ticket Ticket { get; } = ticket;
        internal WindowsPackageTrace? Trace => trace;
        internal int Sent { get; private set; }
        internal int Received { get; private set; }
        private bool transferred;
        private bool terminal;
        private void Start()
        {
            if (transferred) throw new InvalidDataException("PACKAGE_CONNECTION_USED");
            verifyPeer?.Invoke();
            transferred = true;
        }

        internal Task Send(Stream input, CancellationToken stop) => Send(input, Ticket.Sha256, stop);

        internal Task SendAcceptanceDigestFixture(Stream input, CancellationToken stop)
        {
            // This is the single fixed maintenance input with its final payload byte changed.
            if(Ticket.Acceptance is null || Ticket.Direction!="input" || Ticket.Size!=1048698 ||
                Ticket.Sha256!="a612ad309db3388f5429617b149c8525661f5e4c4be777a1a398e4b2282a1424")
                throw new InvalidDataException("PACKAGE_ACCEPTANCE_TICKET");
            return Send(input, "6190ba45ad8e862af38ce698ae77ebb8124a9a6c17a423b5d8ea16100e62051b", stop);
        }

        private async Task Send(Stream input, string inputSha256, CancellationToken stop)
        {
            Start();
            using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var page = new byte[Chunk];
            int offset = 0, sequence = 0;
            while (offset < Ticket.Size)
            {
                int length = Math.Min(Chunk, Ticket.Size - offset);
                await Read(input, page.AsMemory(0,length), stop);
                digest.AppendData(page.AsSpan(0, length));
                await SendFrame(Data, sequence++, offset, page, length, stop);
                offset += length;
            }
            if (await input.ReadAsync(page.AsMemory(0,1), stop) != 0 ||
                !string.Equals(Hex(digest.GetHashAndReset()), inputSha256, StringComparison.Ordinal))
                throw new InvalidDataException("PACKAGE_SOURCE_CHANGED");
            await SendFrame(Finish, sequence, offset, [], 0, stop);
            trace?.Mark("fin-sent", Ticket, offset);
            await Confirm(stop);
        }

        internal async Task Receive(Stream output, Func<CancellationToken,Task> seal, CancellationToken stop)
        {
            await Pump(output, null, stop);
            Open(Ticket);
            verifyPeer?.Invoke();
            await seal(stop);
            trace?.Mark("receiver-sealed", Ticket, Ticket.Size);
            await Acknowledge(stop);
        }

        // The ingress is acknowledged only after the egress terminal receiver has sealed the package.
        internal async Task RelayTo(Link egress, CancellationToken stop)
        {
            if (Ticket.TransferId == egress.Ticket.TransferId || !Ticket.MatchesPackage(egress.Ticket))
                throw new InvalidDataException("PACKAGE_RELAY_BINDING");
            egress.Start();
            await Pump(null, egress, stop);
            await egress.Confirm(stop);
            await Acknowledge(stop);
        }

        private async Task Pump(Stream? output, Link? egress, CancellationToken stop)
        {
            Start();
            using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            byte[] head = new byte[13], page = new byte[Chunk];
            int offset = 0, sequence = 0;
            while (true)
            {
                await Read(stream, head.AsMemory(), stop);
                Open(Ticket);
                int n = BinaryPrimitives.ReadInt32BigEndian(head.AsSpan(9));
                if (BinaryPrimitives.ReadInt32BigEndian(head.AsSpan(1)) != sequence ||
                    BinaryPrimitives.ReadInt32BigEndian(head.AsSpan(5)) != offset ||
                    n < 0 || n > Chunk || n > Ticket.Size - offset ||
                    (head[0] == Data ? n == 0 : head[0] != Finish || n != 0 || offset != Ticket.Size))
                    throw new InvalidDataException("PACKAGE_FRAME");
                if (n != 0) await Read(stream, page.AsMemory(0,n), stop);
                Verify(await Read(stream, TagBytes, stop), FrameMac(key, head, page, n));
                if (n == 0)
                {
                    if (Hex(digest.GetHashAndReset()) != Ticket.Sha256)
                        throw new InvalidDataException("PACKAGE_DIGEST");
                    terminal = true;
                    trace?.Mark("fin-verified", Ticket, offset);
                    if (egress is not null)
                    {
                        await egress.SendFrame(Finish, sequence, offset, [], 0, stop);
                        egress.Trace?.Mark("fin-relayed", egress.Ticket, offset);
                    }
                    return;
                }
                digest.AppendData(page.AsSpan(0,n));
                Received += n;
                if (output is not null) await Write(output,page.AsMemory(0,n),stop);
                if (egress is not null) await egress.SendFrame(Data,sequence,offset,page,n,stop);
                offset += n;
                sequence++;
            }
        }
        private async Task SendFrame(byte kind, int seq, int offset, byte[] page, int n, CancellationToken stop)
        {
            Open(Ticket);
            var head = new byte[13];
            head[0] = kind;
            BinaryPrimitives.WriteInt32BigEndian(head.AsSpan(1), seq);
            BinaryPrimitives.WriteInt32BigEndian(head.AsSpan(5), offset);
            BinaryPrimitives.WriteInt32BigEndian(head.AsSpan(9), n);
            await Write(stream, head, stop);
            if (n != 0) await Write(stream, page.AsMemory(0,n), stop);
            await Write(stream, FrameMac(key, head, page, n), stop);
            Sent += n;
        }

        private async Task Acknowledge(CancellationToken stop)
        {
            if (!terminal) throw new InvalidDataException("PACKAGE_NOT_SEALED");
            verifyPeer?.Invoke();
            trace?.Mark("ack-send", Ticket);
            await Write(stream, Mac(key,"sealed"), stop);
            trace?.Mark("ack-sent", Ticket);
        }
        private async Task Confirm(CancellationToken stop)
        {
            trace?.Mark("ack-wait", Ticket);
            Verify(await Read(stream, TagBytes, stop), Mac(key,"sealed"));
            trace?.Mark("ack-verified", Ticket);
        }

        public void Dispose() => CryptographicOperations.ZeroMemory(key);
    }

    internal static async Task<Link> Connect(Stream stream, Ticket ticket, byte[] key, CancellationToken stop,
        Func<PeerStamp,Action>? attest = null,bool staleAcceptancePeer=false,WindowsPackageTrace? trace=null)
    {
        Check(ticket);
        if (key.Length != 32) throw new InvalidDataException("PACKAGE_KEY");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop);
        deadline.CancelAfter(Idle);
        var token = deadline.Token;
        var local=Current();
        if(staleAcceptancePeer)
        {
            if(ticket.Acceptance is null)throw new InvalidDataException("PACKAGE_ACCEPTANCE_TICKET");
            local=local with {Created=local.Created-1};
        }
        var hello = JsonSerializer.SerializeToUtf8Bytes(new Hello(ticket, Hex(RandomNumberGenerator.GetBytes(32)),local),Wire);
        var length = new byte[4];
        BinaryPrimitives.WriteInt32BigEndian(length, hello.Length);
        await Write(stream, length, token);
        await Write(stream, hello, token);
        var nonce = await Read(stream, TagBytes+12, token);
        Verify(await Read(stream, TagBytes,token),Mac(key,"server",hello,nonce));
        var peer=attest?.Invoke(new PeerStamp(BinaryPrimitives.ReadInt32BigEndian(nonce.AsSpan(TagBytes)),
            BinaryPrimitives.ReadInt64BigEndian(nonce.AsSpan(TagBytes+4))));
        await Write(stream, Mac(key,"client",hello,nonce),token);
        Verify(await Read(stream,TagBytes,token),Mac(key,"ready",hello,nonce));
        trace?.Mark("client-authenticated", ticket);
        return new Link(stream,ticket,Mac(key,"data",hello,nonce),peer,trace);
    }

    // The lookup must validate the current session before it returns the independent hop key.
    // A ticket is marked used only after authenticating the client.
    internal static async Task<Link> Accept(Stream stream, Func<Ticket,byte[]> authorize,
        Action<Ticket> consumeTicket, Action? validatePeer, CancellationToken stop, Func<PeerStamp,Action>? attest = null,
        WindowsPackageTrace? trace = null)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop);
        deadline.CancelAfter(Idle);
        var token = deadline.Token;
        int n = BinaryPrimitives.ReadInt32BigEndian(await Read(stream,4,token));
        if (n is <1 or >HelloLimit) throw new InvalidDataException("PACKAGE_HELLO_SIZE");
        byte[] bytes = await Read(stream,n,token);
        validatePeer?.Invoke();
        var hello = JsonSerializer.Deserialize<Hello>(bytes,Wire) ?? throw new InvalidDataException("PACKAGE_HELLO");
        Check(hello.Ticket);
        if (hello.Nonce is not { Length: 64 } || !hello.Nonce.All(Uri.IsHexDigit) || hello.Instance is not {Pid:>0,Created:>0})
            throw new InvalidDataException("PACKAGE_NONCE");
        var key = authorize(hello.Ticket);
        try
        {
            if (key.Length != 32) throw new InvalidDataException("PACKAGE_KEY");
            byte[] nonce = new byte[TagBytes+12];
            RandomNumberGenerator.Fill(nonce.AsSpan(0,TagBytes));
            var local=Current();
            BinaryPrimitives.WriteInt32BigEndian(nonce.AsSpan(TagBytes),local.Pid);
            BinaryPrimitives.WriteInt64BigEndian(nonce.AsSpan(TagBytes+4),local.Created);
            await Write(stream,nonce,token);
            await Write(stream,Mac(key,"server",bytes,nonce),token);
            Verify(await Read(stream,TagBytes,token),Mac(key,"client",bytes,nonce));
            var peer=attest?.Invoke(hello.Instance);
            Open(hello.Ticket);
            consumeTicket(hello.Ticket);
            await Write(stream,Mac(key,"ready",bytes,nonce),token);
            trace?.Mark("server-authenticated", hello.Ticket);
            return new Link(stream,hello.Ticket,Mac(key,"data",bytes,nonce),peer,trace);
        }
        finally { CryptographicOperations.ZeroMemory(key); }
    }

    internal static CancellationTokenSource Deadline(Ticket ticket, CancellationToken stop)
    {
        Open(ticket);
        var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromMilliseconds(Math.Clamp(ticket.Expires-Now(),1,60000)));
        return timeout;
    }
}
