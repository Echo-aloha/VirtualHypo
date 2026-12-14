// Framework-only probe for an isolated GUID namespace. Never uses a managed scope.
using System;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Diagnostics;
using System.Collections.Generic;

internal static class PipeLab {
    static int io,broken,ok,failed,early,partial,asyncCount,syncCount,aclChecked;
    static string pipeName;
    static readonly object printLock=new object();
    static readonly SecurityIdentifier self=WindowsIdentity.GetCurrent().User;
    static int Main(string[] args) {
        Guid id;
        if(args.Length<2 || !Guid.TryParseExact(args[1],"D",out id) || args[1]!=id.ToString("D") ||
           args[1][14]!='4' || new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))return 5;
        pipeName="VirtualHypoV3.test."+id+".linux";
        if(args[0]=="count") {
            var assembly=Assembly.LoadFrom(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"VhController-R1.exe"));
            AppDomain.CurrentDomain.FirstChanceException+=(s,e)=>{
                var ex=e.Exception as IOException;
                if(ex!=null) {
                    Interlocked.Increment(ref io);
                    if(ex.HResult==unchecked((int)0x80131620))Interlocked.Increment(ref broken);
                }
            };
            var result=assembly.EntryPoint.Invoke(null,new object[]{new[]{"listen",args[1],"linux"}});
            Console.WriteLine("COUNTS "+io+" "+broken);
            return (int)result;
        }
        if(args[0]=="pending"){
            using(var c=Open(true)){
                Write(c,new byte[]{0,0},true);
                Thread.Sleep(2450);
            }
            Console.WriteLine("READ_TIMEOUT_CLIENT_CLOSED");
            return 0;
        }
        int total=int.Parse(args[2]),width=int.Parse(args[3]);
        if(total<=0 || total>10000 || width<1 || width>8)return 6;
        var watch=Stopwatch.StartNew();
        if(args[0]=="capacity") {
            var opened=new List<NamedPipeClientStream>();
            try{
                for(int i=0;i<8;i++)opened.Add(Open(false));
                try{using(Open(false)){throw new InvalidDataException("EXTRA_INSTANCE");}}
                catch(TimeoutException) { Console.WriteLine("CAPACITY_OK 8"); }
                catch(IOException ex) {
                    if(ex.HResult!=unchecked((int)0x80070079) && ex.HResult!=unchecked((int)0x800700E7)) throw;
                    Console.WriteLine("CAPACITY_OK 8 "+ex.HResult.ToString("X8"));
                }
            }finally{foreach(var p in opened)p.Dispose();}
            return 0;
        }
        var start=new ManualResetEventSlim(false);
        var runners=new Task[width];
        for(int i=0;i<width;i++){
            int index=i;
            runners[i]=Task.Factory.StartNew(()=>{
                start.Wait();
                for(int seq=index;seq<total && Volatile.Read(ref failed)==0;seq+=width){
                    try{One(seq,args[0]);}
                    catch(Exception ex){
                        Interlocked.Increment(ref failed);
                        lock(printLock)Console.Error.WriteLine(seq+" "+ex.GetType().Name+" "+ex.Message);
                    }
                }
            },TaskCreationOptions.LongRunning);
        }
        start.Set();
        if(!Task.WaitAll(runners,95000))return 11;
        Console.WriteLine("RESULT "+ok+" "+failed+" "+early+" "+partial+" "+syncCount+" "+asyncCount+" "+aclChecked+" "+watch.ElapsedMilliseconds);
        return failed==0 && total==ok+early+partial ? 0 : 1;
    }
    static NamedPipeClientStream Open(bool asyncIO){
        var c=new NamedPipeClientStream(".",pipeName,PipeDirection.InOut,asyncIO?PipeOptions.Asynchronous:PipeOptions.None,
            TokenImpersonationLevel.Identification);
        try{
            c.Connect(650);
            if(Interlocked.CompareExchange(ref aclChecked,1,0)==0){
                var acl=c.GetAccessControl();
                var rules=acl.GetAccessRules(true,true,typeof(SecurityIdentifier));
                if(!acl.GetOwner(typeof(SecurityIdentifier)).Equals(self)||!acl.AreAccessRulesProtected||rules.Count!=1)
                    throw new InvalidDataException("ACL");
                var r=(PipeAccessRule)rules[0];
                if(!r.IdentityReference.Equals(self)||r.AccessControlType!=AccessControlType.Allow||r.PipeAccessRights!=PipeAccessRights.FullControl)
                    throw new InvalidDataException("ACE");
            }
            return c;
        }catch{c.Dispose();throw;}
    }
    static void Write(Stream p,byte[] bytes,bool asyncIO) {
        if(asyncIO)p.WriteAsync(bytes,0,bytes.Length).GetAwaiter().GetResult();
        else p.Write(bytes,0,bytes.Length);
    }
    static void Send(Stream p,byte[] bytes,bool asyncIO){
        var frame=new byte[4+bytes.Length];
        Buffer.BlockCopy(BitConverter.GetBytes(System.Net.IPAddress.HostToNetworkOrder(bytes.Length)),0,frame,0,4);
        Buffer.BlockCopy(bytes,0,frame,4,bytes.Length);
        Write(p,frame,asyncIO);
    }
    static byte[] Read(Stream p,int size,bool asyncIO){
        if(size<=0||size>65536)throw new InvalidDataException("SIZE");
        var bytes=new byte[size];
        for(int i=0;i<size;){
            int n=asyncIO?p.ReadAsync(bytes,i,size-i).GetAwaiter().GetResult():p.Read(bytes,i,size-i);
            if(n<=0)throw new EndOfStreamException();
            i+=n;
        }
        return bytes;
    }
    static byte[] Receive(Stream p,bool asyncIO){return Read(p,System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(Read(p,4,asyncIO),0)),asyncIO);}
    static void One(int seq,string mode){
        bool asyncIO=(seq&1)!=0;
        using(var c=Open(asyncIO)){
            if(mode=="early" || (mode=="mix" && seq%11==1)){Interlocked.Increment(ref early);return;}
            var id=Guid.NewGuid();
            Send(c,id.ToByteArray(),asyncIO);
            if(new Guid(Receive(c,asyncIO))!=id)throw new InvalidDataException("HANDSHAKE");
            if(mode=="partial" || (mode=="mix" && seq%11==5)){
                Write(c,new byte[]{0,0,0,24,123},asyncIO);
                Thread.Sleep(2);
                Interlocked.Increment(ref partial);
                return;
            }
            long end=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+4900;
            string body="{\"version\":\"3.0\",\"requestId\":\""+id+"\",\"platform\":\"linux\",\"op\":\"nodeStatus\",\"deadlineUtc\":"+end+",\"payload\":{}}";
            Send(c,Encoding.UTF8.GetBytes(body),asyncIO);
            var reply=Encoding.UTF8.GetString(Receive(c,asyncIO));
            if(!reply.Contains("\"requestId\":\""+id+"\"")||!reply.Contains("\"ok\":true")||
              !reply.Contains("\"identity\":\"OS_PIPE\"")||!reply.Contains("\"dispatchable\":false")||
              !reply.Contains("\"state\":\"TEST_FIXTURE\""))throw new InvalidDataException("STATUS "+reply.Substring(0,Math.Min(reply.Length,180)));
            Interlocked.Increment(ref ok);
            if(asyncIO)Interlocked.Increment(ref asyncCount);else Interlocked.Increment(ref syncCount);
        }
    }
}
