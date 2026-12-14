using System;
using System.ComponentModel;
using System.Threading;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

internal sealed class Topology
{
    internal readonly string Role, Scope, PipeName, ServiceName, Root;
    internal readonly bool Test, Managed;
    internal const int Limit = 65536;
    internal const int Slots = 8;

    internal Topology(string scope, string role)
    {
        if (role != "linux" && role != "windows") throw new InvalidOperationException("INVALID_PLATFORM");
        Guid run;
        Test = Guid.TryParseExact(scope, "D", out run) && run.ToString("D") == scope && scope[14] == '4';
        Managed = scope == "production" || scope == "a2";
        if (!Test && !Managed && scope != "development") throw new InvalidOperationException("INVALID_SCOPE");
        Role = role;
        Scope = scope;
        string family = scope == "a2" ? "VirtualHypoV3-A2" : "VirtualHypoV3";
        ServiceName = family + "-" + (role == "linux" ? "Linux" : "Windows");
        PipeName = "VirtualHypoV3." + (Test ? "test." : "") + scope + "." + role;
        Root = Test ? Path.Combine(Path.GetTempPath(), "VirtualHypoV3-A1", scope, role)
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), scope=="a2" ? family+"-R1" : family, role);
    }

    internal SecurityIdentifier ServiceSid()
    {
        if (!Managed) return WindowsIdentity.GetCurrent().User;
        return (SecurityIdentifier)new NTAccount(@"NT SERVICE", ServiceName).Translate(typeof(SecurityIdentifier));
    }
}

// No exception text, account identity, request body or token is serialized.
internal sealed class TraceStep
{
    internal Guid Id=Guid.NewGuid();
    internal string Stage="START", Api="Main";
    internal uint Mask;
    internal bool Sent;
    internal void At(string stage, string api, uint mask=0) { Stage=stage; Api=api; Mask=mask; }

    internal string Record(Topology t, string code, Exception e)
    {
        var native=e as Win32Exception;
        int hr=e==null ? 0 : e.HResult;
        string win=native!=null ? native.NativeErrorCode.ToString() :
            (hr>>16)==-32761 ? (hr & 65535).ToString() : "NA";
        return String.Join("|", "VH3", t.Role, Id.ToString("D"), DateTime.UtcNow.ToString("o"),
            Stage, Api, Mask.ToString("X"), win, hr.ToString("X8"),
            e==null ? "None" : e.GetType().Name, code, Sent ? "1" : "0");
    }
    internal static string Code(Exception e)
    {
        var native=e as Win32Exception;
        if (e is UnauthorizedAccessException || (native!=null && native.NativeErrorCode==5)) return "ACCESS_DENIED";
        if (e is TimeoutException) return "DEADLINE";
        if ((e is InvalidDataException || e is InvalidOperationException) &&
            System.Text.RegularExpressions.Regex.IsMatch(e.Message,"^[A-Z_]+$")) return e.Message;
        if (e is IOException || native!=null) return "SERVICE_UNAVAILABLE";
        return "HOST_ERROR";
    }
}

internal static class PipeEndpoint
{
    // CreateFileW also needs FILE_READ_ATTRIBUTES. A2 mask-only reproduction: test/pipe-rights.ps1.
    const PipeAccessRights Data = PipeAccessRights.ReadData | PipeAccessRights.WriteData |
                                  PipeAccessRights.ReadPermissions | PipeAccessRights.Synchronize | PipeAccessRights.ReadAttributes;
    internal static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes { public int Length; public IntPtr Descriptor; public int Inherit; }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafePipeHandle CreateNamedPipe(string name, uint access, uint mode, int instances,
        int output, int input, int timeout, ref SecurityAttributes attributes);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle handle, out int pid);
    [DllImport("kernel32.dll")]
    static extern bool CancelIoEx(SafePipeHandle handle, IntPtr overlapped);
    [DllImport("kernel32.dll")]
    static extern bool PeekNamedPipe(SafePipeHandle handle, IntPtr buffer, int size,
        IntPtr read, out int available, IntPtr left);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode,SetLastError=true)]
    static extern IntPtr OpenSCManager(string machine, string database, uint access);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode,SetLastError=true)]
    static extern IntPtr OpenService(IntPtr manager, string name, uint access);
    [DllImport("advapi32.dll",SetLastError=true)]
    static extern bool QueryServiceStatusEx(IntPtr service, int level, [Out] int[] status, int size, out int needed);
    [DllImport("advapi32.dll")]
    static extern bool CloseServiceHandle(IntPtr handle);

    internal static NamedPipeServerStream Listen(Topology t, SecurityIdentifier caller, bool first)
    {
        var service = t.ServiceSid();
        if (!service.Equals(WindowsIdentity.GetCurrent().User)) throw new InvalidOperationException("SERVICE_ACCOUNT_MISMATCH");
        var acl = new PipeSecurity();
        acl.SetOwner(service);
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new PipeAccessRule(service, PipeAccessRights.FullControl, AccessControlType.Allow));
        if (!caller.Equals(service)) acl.AddAccessRule(new PipeAccessRule(caller, Data, AccessControlType.Allow));
        var pin = GCHandle.Alloc(acl.GetSecurityDescriptorBinaryForm(), GCHandleType.Pinned);
        try
        {
            var sa = new SecurityAttributes { Length=Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor=pin.AddrOfPinnedObject() };
            // Duplex, overlapped, first-instance exclusion, reject remote clients. No inheritable handle.
            uint flags = 3u | 0x40000000u | (first ? 0x80000u : 0u);
            var handle = CreateNamedPipe(@"\\.\pipe\" + t.PipeName, flags, 8, Topology.Slots,
                Topology.Limit, Topology.Limit, 0, ref sa);
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            var stream=new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
            try
            {
                var actual=stream.GetAccessControl();
                if (!actual.GetOwner(typeof(SecurityIdentifier)).Equals(service) || !actual.AreAccessRulesProtected)
                    throw new InvalidOperationException("PIPE_OWNER_OR_DACL");
                bool server=false, client=caller.Equals(service);
                foreach (PipeAccessRule rule in actual.GetAccessRules(true,true,typeof(SecurityIdentifier)))
                {
                    if (rule.AccessControlType!=AccessControlType.Allow || rule.IsInherited)
                        throw new InvalidOperationException("PIPE_DACL");
                    if (rule.IdentityReference.Equals(service) && rule.PipeAccessRights==PipeAccessRights.FullControl)
                        server=true;
                    else if (rule.IdentityReference.Equals(caller) && rule.PipeAccessRights==Data)
                        client=true;
                    else throw new InvalidOperationException("PIPE_DACL");
                }
                if (!server || !client) throw new InvalidOperationException("PIPE_DACL");
                return stream;
            }
            catch { stream.Dispose(); throw; }
        }
        finally { pin.Free(); }
    }

    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern SafePipeHandle CreateFile(string path,uint mask,uint share,IntPtr attrs,
        uint disposition,uint flags,IntPtr template);

    // Request the exact access bits in the client ACE. Do not request generic write.
    static NamedPipeClientStream Connect(Topology t, TraceStep trace)
    {
        trace.At("PIPE_CONNECT","CreateFileW",(uint)Data);
        var clock=Stopwatch.StartNew();
        for (;;)
        {
            // OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION
            var h=CreateFile(@"\\.\pipe\"+t.PipeName,(uint)Data,0,IntPtr.Zero,3,0x40000000u|0x100000u|0x10000u,IntPtr.Zero);
            if (!h.IsInvalid)
            {
                try { return new NamedPipeClientStream(PipeDirection.InOut,true,true,h); }
                catch { h.Dispose(); throw; }
            }
            int error=Marshal.GetLastWin32Error();
            h.Dispose();
            if ((error!=2 && error!=231) || clock.ElapsedMilliseconds>=1900) throw new Win32Exception(error);
            Thread.Sleep(35);
        }
    }

    static void CheckService(string name, int pid, TraceStep trace)
    {
        trace.At("SCM_OPEN","OpenSCManagerW",1);
        IntPtr manager=OpenSCManager(null,null,1);
        if (manager==IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try
        {
            trace.At("SERVICE_OPEN","OpenServiceW",4);
            IntPtr service=OpenService(manager,name,4);
            if (service==IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                trace.At("SCM_PID","QueryServiceStatusEx",4);
                int needed;
                int[] info=new int[9];
                if (!QueryServiceStatusEx(service,0,info,36,out needed))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                trace.At("SERVICE_MATCH","ComparePid");
                if (info[1]!=4 || info[7]!=pid) throw new InvalidOperationException("SERVER_IDENTITY_MISMATCH");
            }
            finally { CloseServiceHandle(service); }
        }
        finally { CloseServiceHandle(manager); }
    }

    static int AuthenticateServer(NamedPipeClientStream pipe, Topology t, TraceStep trace)
    {
        trace.At("PIPE_OWNER","GetAccessControl",0x20000);
        var owner=pipe.GetAccessControl().GetOwner(typeof(SecurityIdentifier));
        trace.At("PIPE_PID","GetNamedPipeServerProcessId");
        int pid;
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        trace.At("SERVICE_MATCH","ServiceSid");
        if (pid<=0 || !owner.Equals(t.ServiceSid())) throw new InvalidOperationException("SERVER_IDENTITY_MISMATCH");
        if (t.Managed) CheckService(t.ServiceName,pid,trace);
        else
        {
            trace.At("TEST_PROCESS","GetProcessById");
            using (var process=Process.GetProcessById(pid))
            {
                bool valid=String.Equals(process.MainModule.FileName,typeof(Topology).Assembly.Location,
                    StringComparison.OrdinalIgnoreCase) && !process.HasExited;
                if (t.Test) valid &= File.ReadAllText(Path.Combine(t.Root,"config","instance")) ==
                    pid + "/" + process.StartTime.ToFileTimeUtc();
                if (!valid) throw new InvalidOperationException("SERVER_IDENTITY_MISMATCH");
            }
        }
        return pid;
    }

    static async Task<T> Timed<T>(PipeStream pipe, Task<T> operation, int ms)
    {
        if (ms > 0)
        {
            if (operation.IsCompleted) return await operation;
            using (var timer=new CancellationTokenSource())
            {
                if (await Task.WhenAny(operation,Task.Delay(ms,timer.Token)) == operation)
                {
                    timer.Cancel();
                    return await operation;
                }
            }
        }
        // Drain the outstanding read/write before Serve resets this instance.
        CancelIoEx(pipe.SafePipeHandle,IntPtr.Zero);
        try { await operation; } catch (IOException) {} catch (OperationCanceledException) {}
        throw new TimeoutException();
    }

    static async Task ReadExact(PipeStream pipe, byte[] data, int endMs, Stopwatch clock)
    {
        int offset = 0;
        while (offset < data.Length)
        {
            int remaining = endMs - (int)clock.ElapsedMilliseconds;
            if (remaining <= 0) throw new TimeoutException();
            int n = await Timed(pipe,pipe.ReadAsync(data,offset,data.Length-offset),remaining);
            if (n == 0) throw new EndOfStreamException();
            offset += n;
        }
    }

    internal static async Task<byte[]> Read(PipeStream pipe, Stopwatch clock, bool server, bool hello=false)
    {
        var h = new byte[4];
        await ReadExact(pipe,h,server ? 2000 : 5000,clock);
        int size = (h[0]<<24) | (h[1]<<16) | (h[2]<<8) | h[3];
        if (size <= 0 || size > Topology.Limit || (hello && size!=16)) throw new InvalidDataException("FRAME_LIMIT");
        var body = new byte[size];
        await ReadExact(pipe,body,server ? 4000 : 5000,clock);
        int available;
        if (PeekNamedPipe(pipe.SafePipeHandle,IntPtr.Zero,0,IntPtr.Zero,out available,IntPtr.Zero) && available != 0)
            throw new InvalidDataException("EXTRA_DATA");
        return body;
    }

    static async Task<bool> WriteAll(PipeStream pipe, byte[] data)
    {
        await pipe.WriteAsync(data,0,data.Length);
        return true;
    }

    internal static Task<bool> Write(PipeStream pipe, byte[] body, Stopwatch clock)
    {
        int n = body.Length;
        if (n == 0 || n > Topology.Limit) throw new InvalidDataException("FRAME_LIMIT");
        var frame = new byte[n+4];
        frame[1]=(byte)(n>>16); frame[2]=(byte)(n>>8); frame[3]=(byte)n;
        Buffer.BlockCopy(body,0,frame,4,n);
        int left = Math.Min(2000,5000-(int)clock.ElapsedMilliseconds);
        if (left <= 0) throw new TimeoutException();
        return Timed(pipe,WriteAll(pipe,frame),left);
    }

    internal static async Task Finish(NamedPipeServerStream pipe)
    {
        // Give the reader time to consume the response before reusing this instance.
        await Timed(pipe,pipe.ReadAsync(new byte[1],0,1),250);
    }

    internal static async Task Client(Topology t, TraceStep trace)
    {
        var clock=Stopwatch.StartNew();
        using (var pipe=Connect(t,trace))
        {
            int pid=AuthenticateServer(pipe,t,trace);
            trace.At("HELLO_WRITE","Write");
            await Write(pipe,trace.Id.ToByteArray(),clock);
            trace.At("HELLO_ACK","Read");
            byte[] ack=await Read(pipe,clock,false);
            if (ack.Length!=16 || new Guid(ack)!=trace.Id) throw new InvalidOperationException("ACCESS_DENIED");
            trace.At("INPUT","ReadStdin");
            var input=new byte[Topology.Limit+1];
            int n=0, read;
            var source=Console.OpenStandardInput();
            while (n<input.Length && (read=source.Read(input,n,input.Length-n))!=0) n+=read;
            if (n==0 || n>Topology.Limit) throw new InvalidDataException("FRAME_LIMIT");
            Array.Resize(ref input,n);
            if (AuthenticateServer(pipe,t,trace)!=pid) throw new InvalidOperationException("SERVER_IDENTITY_MISMATCH");
            trace.At("REQUEST_WRITE","Write");
            trace.Sent=true; // conservative: a partial write is an uncertain delivery
            await Write(pipe,input,clock);
            trace.At("RESPONSE_READ","Read");
            var body=await Read(pipe,clock,false);
            Console.OpenStandardOutput().Write(body,0,body.Length);
        }
    }
}
