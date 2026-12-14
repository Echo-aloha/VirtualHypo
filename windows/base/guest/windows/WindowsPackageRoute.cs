#nullable enable
using System.IO.Pipes;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using Ticket = VirtualHypo.Windows.WindowsPackageStream.Ticket;
using Link = VirtualHypo.Windows.WindowsPackageStream.Link;

namespace VirtualHypo.Windows;

internal sealed class WindowsPackageRoute(CancellationToken session) : IDisposable
{
    internal sealed record Permit(Ticket Ticket, string Key)
    {
        internal byte[] Decode()
        {
            WindowsPackageStream.Check(Ticket);
            if (!WindowsPackageStream.IsDigest(Key)) throw new InvalidDataException("PACKAGE_KEY");
            return Convert.FromHexString(Key);
        }
    }
    internal sealed class Carrier(Stream stream, WindowsPackageEndpoint.Peer? peer = null) : IDisposable
    {
        internal Stream Stream=>stream;
        internal Func<WindowsPackageStream.PeerStamp,Action>? Attest=>peer is null?null:peer.Attest;
        public void Dispose()
        {
            peer?.Dispose();
            stream.Dispose();
        }
    }

    internal sealed record Project(string Entrypoint, WindowsProject.Descriptor Descriptor);
    internal sealed record GuestChain(Permit Guest, Permit Supervisor, Project? Input = null)
    {
        internal Ticket Validate()
        {
            CryptographicOperations.ZeroMemory(Guest.Decode());
            CryptographicOperations.ZeroMemory(Supervisor.Decode());
            var ticket=Guest.Ticket;
            if(!ticket.MatchesPackage(Supervisor.Ticket)||ticket.TransferId==Supervisor.Ticket.TransferId||
                Guest.Key==Supervisor.Key||!ValidInput(ticket,Input))
                throw new InvalidDataException("PACKAGE_ROUTE_BINDING");
            return ticket;
        }
    }
    internal sealed record Chain(Permit Host, Permit Guest, Permit Supervisor, Project? Input = null)
    {
        internal GuestChain Remote()=>new(Guest,Supervisor,Input);
        internal Ticket Validate()
        {
            var tickets = new[] { Host, Guest, Supervisor };
            foreach (var permit in tickets) CryptographicOperations.ZeroMemory(permit.Decode());
            var source = Host.Ticket;
            if (!tickets.All(permit => source.MatchesPackage(permit.Ticket)) ||
                tickets.Select(permit => permit.Ticket.TransferId).Distinct().Count() != tickets.Length ||
                tickets.Select(permit => permit.Key).Distinct(StringComparer.Ordinal).Count() != tickets.Length ||
                !ValidInput(source,Input))
                throw new InvalidDataException("PACKAGE_ROUTE_BINDING");
            return source;
        }
    }
    private static bool ValidInput(Ticket ticket,Project? input)=>ticket.Direction=="input"
        ? input?.Descriptor is { } descriptor && descriptor.Size==ticket.Size && descriptor.Sha256==ticket.Sha256
        : input is null;

    private sealed class Entry(Permit inbound, Func<Link, CancellationToken, Task> run, CancellationTokenSource stop)
    {
        internal readonly Permit Inbound = inbound;
        internal readonly Func<Link, CancellationToken, Task> Run = run;
        internal readonly CancellationTokenSource Stop = stop;
        internal readonly TaskCompletionSource Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal bool Used;
    }

    private readonly object sync = new();
    private Entry? entry;
    private WindowsPackageTrace? diagnostic;

    internal string? ReadDiagnostic(Guid runId)
    {
        lock (sync) return diagnostic?.RunId == runId ? diagnostic.Read() : null;
    }

    internal void Arm(Permit inbound, Func<Link, CancellationToken, Task> run)
    {
        CryptographicOperations.ZeroMemory(inbound.Decode());
        lock (sync)
        {
            session.ThrowIfCancellationRequested();
            if (entry is { Used: true } || entry is { Stop.IsCancellationRequested: false })
                throw new InvalidDataException("PACKAGE_ROUTE_BUSY");
            entry?.Stop.Dispose();
            entry = new Entry(inbound, run, WindowsPackageStream.Deadline(inbound.Ticket, session));
            diagnostic = WindowsPackageTrace.For(inbound.Ticket);
            diagnostic?.Mark("armed", inbound.Ticket);
        }
    }

    internal void Cancel(Guid packageId)
    {
        lock (sync)
        {
            if (entry is not { } active || packageId != Guid.Empty && active.Inbound.Ticket.PackageId != packageId) return;
            active.Stop.Cancel();
            if (!active.Used) Clear();
        }
    }

    private void Clear()
    {
        entry!.Done.TrySetResult();
        entry!.Stop.Dispose();
        entry = null;
    }
    internal async Task CancelAndDrain(CancellationToken stop)
    {
        Task? done;
        lock(sync)
        {
            done=entry?.Done.Task;
            Cancel(Guid.Empty);
        }
        if(done is not null)await done.WaitAsync(TimeSpan.FromSeconds(6),stop);
    }

    private async Task Accept(Stream stream, Action peer, Func<WindowsPackageStream.PeerStamp,Action>? attest=null)
    {
        Entry? claimed = null;
        Ticket? armed;
        WindowsPackageTrace? trace;
        lock (sync) { armed=entry?.Inbound.Ticket; trace=diagnostic; }
        Link? link=null;
        string stage="authenticate-inbound";
        try
        {
            if(armed is not null)trace?.Mark("inbound-connected", armed);
            link = await WindowsPackageStream.Accept(stream, ticket =>
            {
                lock (sync)
                {
                    if (entry is not { } pending || pending.Used || pending.Stop.IsCancellationRequested ||
                        pending.Inbound.Ticket != ticket)
                        throw new UnauthorizedAccessException("PACKAGE_NOT_ARMED");
                    return pending.Inbound.Decode();
                }
            }, ticket =>
            {
                lock (sync)
                {
                    if (entry is not { } pending || pending.Used || pending.Stop.IsCancellationRequested ||
                        pending.Inbound.Ticket != ticket)
                        throw new UnauthorizedAccessException("PACKAGE_TICKET_REPLAY");
                    pending.Used = true;
                    claimed = pending;
                }
            }, () =>
            {
                stage="verify-inbound-peer";
                peer();
                stage="authenticate-inbound";
                if(armed is not null)trace?.Mark("inbound-peer-verified", armed);
            }, session,attest,trace);
            if (claimed is null) throw new UnauthorizedAccessException("PACKAGE_NOT_ARMED");
            stage="inbound-transfer";
            await claimed.Run(link, claimed.Stop.Token);
            trace?.Mark("inbound-complete",link.Ticket,link.Received+link.Sent);
        }
        catch(Exception error) when(Rejected(error))
        {
            if(armed is not null)trace?.Mark(stage,armed,link is null?null:link.Received+link.Sent,error);
            throw;
        }
        finally
        {
            link?.Dispose();
            lock (sync)
                if (claimed is not null && ReferenceEquals(entry, claimed)) Clear();
        }
    }

    internal async Task ServePipe(string name, SecurityIdentifier expected)
    {
        while (!session.IsCancellationRequested)
        {
            using var pipe = WindowsPackageEndpoint.Listen(name, expected);
            await pipe.WaitForConnectionAsync(session);
            WindowsPackageEndpoint.Peer? peer = null;
            try
            {
                await Accept(pipe, () =>
                {
                    peer = new WindowsPackageEndpoint.Peer(pipe,true,expected);
                },stamp=>peer!.Attest(stamp));
            }
            catch (Exception e) when (Rejected(e) && !session.IsCancellationRequested) { }
            finally { peer?.Dispose(); }
        }
    }

    internal async Task ServeGuest()
    {
        using var listener = new WindowsPackageEndpoint.GuestListener();
        while (!session.IsCancellationRequested)
        {
            await listener.Accept(session,async (stream, verifyPeer)=>
            {
                try { await Accept(stream,verifyPeer); }
                catch (Exception e) when (Rejected(e) && !session.IsCancellationRequested) { }
            });
        }
    }

    internal static async Task Relay(Link inbound, Permit downstream,
        Func<CancellationToken,Task<Carrier>> connect, CancellationToken token)
    {
        var ticket=downstream.Ticket;
        string stage="connect-outbound";
        int? bytes=null;
        try
        {
            inbound.Trace?.Mark(stage,ticket);
            using var carrier = await connect(token);
            stage="authenticate-outbound";
            inbound.Trace?.Mark("outbound-connected",ticket);
            byte[] key=downstream.Decode();
            try
            {
                using var outbound = await WindowsPackageStream.Connect(carrier.Stream,ticket,key,token,carrier.Attest,trace:inbound.Trace);
                stage="relay-transfer";
                try
                {
                    if (inbound.Ticket.Direction == "input") await inbound.RelayTo(outbound,token);
                    else await outbound.RelayTo(inbound,token);
                }
                finally { bytes=outbound.Sent+outbound.Received; }
            }
            finally { CryptographicOperations.ZeroMemory(key); }
        }
        catch(Exception error) when(Rejected(error))
        {
            inbound.Trace?.Mark(stage,ticket,bytes,error);
            throw;
        }
    }

    internal static async Task<Carrier> ConnectPipe(string name, SecurityIdentifier expected, CancellationToken token)
    {
        var pipe = await WindowsPackageEndpoint.ConnectPipe(name,expected,token);
        try
        {
            var peer = new WindowsPackageEndpoint.Peer(pipe,false,expected);
            return new Carrier(pipe,peer);
        }
        catch { pipe.Dispose(); throw; }
    }

    private static bool Rejected(Exception error) => error is IOException or UnauthorizedAccessException or
        InvalidDataException or OperationCanceledException or TimeoutException or SocketException or
        System.ComponentModel.Win32Exception or JsonException or CryptographicException or FormatException;

    public void Dispose() => Cancel(Guid.Empty);
}
