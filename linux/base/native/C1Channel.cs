// PowerShell 7.6, in-process only. No listener or generic address/command API.
using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace VirtualHypo.C1 {
 public sealed class Channel {
    public const int Limit = 16384;
    public const string Service = "0000c301-facb-11e6-bd58-64006a7986d3";
    public const string WindowsService = "0000c304-facb-11e6-bd58-64006a7986d3";
    const int Family = 34, Raw = 1, Size = 36;
    public string Stage {get; private set;} = "prepare";
    public int Sent {get; private set;}
    public string Peer {get; private set;}
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly int budget;
    readonly int frameLimit;
    readonly Guid serviceId;
    public Channel(int milliseconds) : this(milliseconds,false) {}
    public Channel(int milliseconds, bool project) : this(milliseconds,project,Service) {}
    public Channel(int milliseconds, bool project, string service) {
        frameLimit = project ? 524288 : Limit;
        if (milliseconds < 1 || milliseconds > 10000) throw new ArgumentOutOfRangeException();
        if (service != Service && service != WindowsService) throw new ArgumentOutOfRangeException(nameof(service));
        serviceId = Guid.Parse(service);
        budget = milliseconds;
    }
    int Remaining() {
        long n = budget - clock.ElapsedMilliseconds;
        if (n <= 0) throw new TimeoutException("DEADLINE");
        return (int)n;
    }
    // Read the kernel's connected address independently of the requested endpoint.
    [DllImport("ws2_32.dll", SetLastError=true)]
    static extern int getpeername(SafeSocketHandle socket, [Out] byte[] name, ref int length);

    sealed class Target : EndPoint {
        readonly Guid vm;
        readonly Guid serviceId;
        public Target(Guid id, Guid service) { vm = id; serviceId = service; }
        public override AddressFamily AddressFamily => (AddressFamily)Family;
        public override SocketAddress Serialize() {
            var address = new SocketAddress(AddressFamily, Size);
            var a = vm.ToByteArray(); var b = serviceId.ToByteArray();
            for(int i=0;i<16;i++) { address[4+i]=a[i]; address[20+i]=b[i]; }
            return address;
        }
        public override EndPoint Create(SocketAddress address) {
            if(address.Size!=Size || address.Family!=AddressFamily) throw new InvalidDataException("ADDRESS");
            var expected=Serialize();
            for(int i=4;i<Size;i++) if(address[i]!=expected[i]) throw new InvalidDataException("PEER");
            return this;
        }
    }
    static void Require(bool b,string code) { if(!b) throw new InvalidDataException(code); }
    public static void ValidateJson(byte[] bytes) { ValidateJson(bytes,false); }
    static void ValidateJson(byte[] bytes, bool project) {
        Require(bytes.Length>0 && bytes.Length<=(project ? 524288 : Limit),"FRAME_LIMIT");
        using var doc=JsonDocument.Parse(bytes,new JsonDocumentOptions { MaxDepth=6 });
        void Visit(JsonElement e) {
            if(e.ValueKind==JsonValueKind.Array) throw new InvalidDataException("ARRAY");
            if(e.ValueKind!=JsonValueKind.Object) return;
            var keys=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var p in e.EnumerateObject()) {
                Require(keys.Add(p.Name),"DUPLICATE");
                Visit(p.Value);
            }
        }
        Require(doc.RootElement.ValueKind==JsonValueKind.Object,"OBJECT");
        Visit(doc.RootElement);
    }
    // Authenticate exact UTF-8 JSON bytes, not a re-serialization of untrusted data.
    public static byte[] Pack(byte[] key, byte[] json, string side) { return Pack(key,json,side,false); }
    public static byte[] Pack(byte[] key, byte[] json, string side, bool project) {
        ValidateJson(json,project);
        Require(key.Length==32 && (side=="host" || side=="guest"),"AUTH");
        string body=Convert.ToBase64String(json);
        string mac=Convert.ToHexString(HMACSHA256.HashData(key,Encoding.ASCII.GetBytes("VH3-C1/"+side+"/"+body)));
        byte[] data=JsonSerializer.SerializeToUtf8Bytes(new {body,mac});
        Require(data.Length<=(project ? 524288 : Limit),"FRAME_LIMIT");
        return data;
    }
    public static byte[] Unpack(byte[] key,byte[] data,string side) { return Unpack(key,data,side,false); }
    public static byte[] Unpack(byte[] key,byte[] data,string side,bool project) {
        ValidateJson(data,project);
        using var doc=JsonDocument.Parse(data);
        var root=doc.RootElement;
        string body=root.GetProperty("body").GetString();
        byte[] mac=Convert.FromHexString(root.GetProperty("mac").GetString());
        int n=0; foreach(var p in root.EnumerateObject()) n++;
        Require(n==2 && key.Length==32 && (side=="guest" || side=="host"),"AUTH");
        var expected=HMACSHA256.HashData(key,Encoding.ASCII.GetBytes("VH3-C1/"+side+"/"+body));
        Require(CryptographicOperations.FixedTimeEquals(mac,expected),"AUTH");
        byte[] json=Convert.FromBase64String(body);
        Require(Convert.ToBase64String(json)==body,"BASE64");
        ValidateJson(json,project);
        return json;
    }
    void Wait(Socket s, SelectMode mode) {
        if(!s.Poll(Remaining()*1000,mode)) throw new TimeoutException("DEADLINE");
        Remaining();
    }
    byte[] Read(Socket s,int count) {
        Require(count>0 && count<=frameLimit,"FRAME_LIMIT");
        byte[] data=new byte[count];
        for(int i=0;i<count;) {
            Wait(s,SelectMode.SelectRead);
            int n=s.Receive(data,i,count-i,SocketFlags.None);
            if(n==0) throw new EndOfStreamException("SHORT_FRAME");
            i+=n;
        }
        return data;
    }
    public long? ColdConnectUtcMs {get; private set;}
    public byte[] Exchange(Guid vm,byte[] frame) => Exchange(vm,frame,false);
    public byte[] Exchange(Guid vm,byte[] frame,bool coldHello) {
        Require(vm!=Guid.Empty && frame.Length>0 && frame.Length<=frameLimit && Sent==0,"ARGUMENT");
        Stage="socket";
        using var s=new Socket((AddressFamily)Family,SocketType.Stream,(ProtocolType)Raw);
        s.Blocking=false;
        Stage="connect";
        if(coldHello) ColdConnectUtcMs=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        try { s.Connect(new Target(vm,serviceId)); }
        catch(SocketException ex) when(ex.SocketErrorCode==SocketError.WouldBlock ||
              ex.SocketErrorCode==SocketError.InProgress || ex.SocketErrorCode==SocketError.AlreadyInProgress) {
            var wr=new List<Socket>{s}; var er=new List<Socket>{s};
            // Only a cold hello can give up early, before any frame is sent.
            int waitMs=Remaining();
            if(coldHello) waitMs=Math.Min(waitMs,1000);
            Socket.Select(null,wr,er,waitMs*1000);
            if(wr.Count+er.Count==0) throw new TimeoutException("DEADLINE");
            int error=(int)s.GetSocketOption(SocketOptionLevel.Socket,SocketOptionName.Error);
            if(error!=0) throw new SocketException(error);
            Require(wr.Count==1 && s.Connected,"CONNECT_INCOMPLETE");
        }
        Stage="peer"; Remaining();
        byte[] addr=new byte[Size]; int length=addr.Length;
        if(getpeername(s.SafeHandle,addr,ref length)!=0) throw new SocketException(Marshal.GetLastWin32Error());
        Require(length==Size && BinaryPrimitives.ReadUInt16LittleEndian(addr)==Family &&
                new Guid(addr.AsSpan(4,16))==vm && new Guid(addr.AsSpan(20,16))==serviceId,"PEER");
        Peer=vm.ToString("D")+"/"+serviceId.ToString("D");
        byte[] packet=new byte[4+frame.Length];
        BinaryPrimitives.WriteInt32BigEndian(packet,frame.Length);
        frame.CopyTo(packet,4);
        Stage="send";
        while(Sent<packet.Length) {
            Wait(s,SelectMode.SelectWrite);
            int n=s.Send(packet,Sent,packet.Length-Sent,SocketFlags.None);
            if(n==0) throw new EndOfStreamException("SEND_EOF");
            Sent+=n;
        }
        // One exchange per connection. Linux Hyper-V transports may not support half-close.
        Stage="header"; int size=BinaryPrimitives.ReadInt32BigEndian(Read(s,4));
        Stage="response"; byte[] body=Read(s,size);
        Stage="end"; Wait(s,SelectMode.SelectRead);
        Require(s.Receive(new byte[1])==0,"TRAILING_DATA");
        Remaining(); Stage="verify";
        return body;
    }
 }
}
