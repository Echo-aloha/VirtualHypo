using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Security.Principal;
using System.ServiceProcess;
using TimeoutException = System.TimeoutException;
using System.Threading;
using System.Threading.Tasks;

internal sealed class ControllerHost : IDisposable
{
    readonly Topology config;
    readonly bool stall;
    readonly List<NamedPipeServerStream> pipes = new List<NamedPipeServerStream>();
    readonly List<Task> loops = new List<Task>();
    readonly SemaphoreSlim workerGate = new SemaphoreSlim(1,1);
    Process worker;
    SecurityIdentifier caller;
    volatile bool closing;

    internal ControllerHost(Topology topology, bool simulateHang)
    {
        config=topology;
        stall=simulateHang;
    }

    readonly object logLock=new object();
    void Log(string code)
    {
        if (!config.Managed) { Console.Error.WriteLine(code); return; }
        try
        {
            lock (logLock)
            using (var file=new FileStream(Path.Combine(config.Root,"logs","host.log"),FileMode.Append,
                FileAccess.Write,FileShare.Read))
            {
                byte[] data=PipeEndpoint.Utf8.GetBytes(DateTime.UtcNow.ToString("o")+" "+code+Environment.NewLine);
                file.Write(data,0,data.Length);
                file.Flush(true);
            }
        }
        catch (IOException) {}
        catch (UnauthorizedAccessException) {}
    }

    internal void StartFailure(Exception ex)
    {
        var trace=new TraceStep();
        trace.At("SERVICE_START","Start");
        Log(trace.Record(config,TraceStep.Code(ex),ex));
    }

    internal void Start()
    {
        var self=WindowsIdentity.GetCurrent().User;
        caller=config.Managed
            ? new SecurityIdentifier(File.ReadAllText(Path.Combine(config.Root,"config","client.sid")).Trim())
            : self;
        if (config.Managed && caller.Equals(self)) throw new InvalidOperationException("INVALID_CLIENT_ACCOUNT");
        for (int i=0; i<Topology.Slots; i++) pipes.Add(PipeEndpoint.Listen(config,caller,i==0));

        string bin=AppDomain.CurrentDomain.BaseDirectory;
        string app=Path.GetFullPath(Path.Combine(bin,".."));
        var start=new ProcessStartInfo {
            FileName=Path.Combine(bin,"node.exe"), WorkingDirectory=app, UseShellExecute=false,
            Arguments="--disable-warning=ExperimentalWarning src/node-entry.mjs worker "+config.Scope+" "+config.Role,
            RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true, CreateNoWindow=true
        };
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        start.EnvironmentVariables.Remove("NODE_PATH");
        worker=Process.Start(start);
        worker.ErrorDataReceived += (sender,e) => {
            if (e.Data!=null) Log(System.Text.RegularExpressions.Regex.IsMatch(e.Data,"^STORE [A-Z_]{1,64}$") ?
                e.Data : "WORKER_DIAGNOSTIC");
        };
        worker.BeginErrorReadLine();
        var ready=worker.StandardOutput.ReadLineAsync();
        if (!ready.Wait(8000) || ready.Result!="READY") throw new InvalidOperationException("WORKER_START_FAILED");
        worker.Exited += (sender,e) => {
            if (!closing)
            {
                Log("WORKER_EXIT_"+worker.ExitCode);
                Environment.Exit(worker.ExitCode==0 ? 70 : worker.ExitCode);
            }
        };
        worker.EnableRaisingEvents=true;
        if (config.Test)
        {
            using (var me=Process.GetCurrentProcess())
                File.WriteAllText(Path.Combine(config.Root,"config","instance"),me.Id+"/"+me.StartTime.ToFileTimeUtc());
        }
        foreach (var pipe in pipes) loops.Add(Serve(pipe));
        if (!config.Managed) Console.WriteLine("READY "+config.PipeName+" "+worker.Id);
        else Log("READY");
    }

    async Task<byte[]> Forward(byte[] request, SecurityIdentifier observed, Stopwatch clock, TraceStep trace)
    {
        int left=4500-(int)clock.ElapsedMilliseconds;
        if (left<=0 || !await workerGate.WaitAsync(left)) return Error("BUSY");
        try
        {
            if (closing) throw new IOException();
            string message=observed.Value+" "+Convert.ToBase64String(request);
            var exchange=RoundTrip(message,trace);
            left=Math.Max(1,4750-(int)clock.ElapsedMilliseconds);
            if (await Task.WhenAny(exchange,Task.Delay(left))!=exchange)
            {
                // Never associate a late worker response with a different client.
                if (!closing) Environment.Exit(71);
                throw new TimeoutException();
            }
            return PipeEndpoint.Utf8.GetBytes(await exchange);
        }
        finally { workerGate.Release(); }
    }

    async Task<string> RoundTrip(string line,TraceStep trace)
    {
        await worker.StandardInput.WriteLineAsync(line);
        trace.At("WORKER_REPLY","ReadLineAsync");
        string result=await worker.StandardOutput.ReadLineAsync();
        if (result==null) throw new EndOfStreamException();
        return result;
    }

    static byte[] Error(string code)
    {
        return PipeEndpoint.Utf8.GetBytes("{\"version\":\"3.0\",\"requestId\":null,\"op\":null,\"ok\":false,\"error\":{\"code\":\""+code+"\",\"dispatchable\":false}}");
    }

    async Task Serve(NamedPipeServerStream pipe)
    {
        while (!closing)
        {
            var trace=new TraceStep();
            bool accepted=false;
            try
            {
                await pipe.WaitForConnectionAsync();
                accepted=true;
                var clock=Stopwatch.StartNew();
                byte[] reply;
                try
                {
                    trace.At("HELLO_READ","Read");
                    trace.Id=new Guid(await PipeEndpoint.Read(pipe,clock,true,true));
                    trace.At("CONNECTION_TOKEN","RunAsClient");
                    SecurityIdentifier observed=null;
                    pipe.RunAsClient(delegate {
                        trace.At("CONNECTION_TOKEN","GetCurrent");
                        using (var identity=WindowsIdentity.GetCurrent(true))
                            if (identity!=null) observed=identity.User;
                    });
                    trace.At("RESTORE_CONTEXT","GetCurrent");
                    using (var restored=WindowsIdentity.GetCurrent())
                        if (!restored.User.Equals(config.ServiceSid())) Environment.Exit(74);
                    trace.At("CLIENT_MATCH","CompareSid");
                    if (observed==null || !caller.Equals(observed)) throw new UnauthorizedAccessException();
                    trace.At("HELLO_ACK","Write");
                    await PipeEndpoint.Write(pipe,trace.Id.ToByteArray(),clock);
                    trace.At("REQUEST_READ","Read");
                    byte[] bytes=await PipeEndpoint.Read(pipe,clock,true);
                    trace.Sent=true;
                    if (stall) { await Task.Delay(5200); continue; }
                    trace.At("WORKER_FORWARD","WriteLineAsync");
                    reply=await Forward(bytes,observed,clock,trace);
                    if (config.Managed) Log(trace.Record(config,"RECEIVED",null));
                }
                catch (Exception ex)
                {
                    string code=TraceStep.Code(ex);
                    Log(trace.Record(config,code,ex));
                    if (!(ex is InvalidDataException || ex is TimeoutException || ex is UnauthorizedAccessException)) throw;
                    reply=Error(code);
                }
                trace.At("RESPONSE_WRITE","Write");
                await PipeEndpoint.Write(pipe,reply,clock);
                await PipeEndpoint.Finish(pipe);
            }
            catch (IOException) {}
            catch (TimeoutException) {}
            catch (OperationCanceledException) {}
            catch (Exception)
            {
                if (!closing) Environment.Exit(72);
                return;
            }
            finally
            {
                // A read can move Connected to Broken before this finally runs.
                // Both states need Disconnect. Never re-enter Wait on a failed slot.
                if (!closing)
                {
                    if (!accepted) Environment.Exit(73);
                    try { pipe.Disconnect(); }
                    catch (Exception) { if (!closing) Environment.Exit(73); }
                }
            }
        }
    }

    public void Dispose()
    {
        closing=true;
        if (config.Managed) Log("STOPPING");
        foreach (var pipe in pipes) pipe.Dispose();
        if (worker==null) return;
        try
        {
            if (!worker.HasExited)
            {
                worker.StandardInput.Close();
                if (!worker.WaitForExit(3000)) { worker.Kill(); worker.WaitForExit(2000); }
            }
        }
        catch (InvalidOperationException) {}
        catch (IOException) { if (!worker.HasExited) worker.Kill(); }
        finally { worker.Dispose(); }
    }
}

internal sealed class NodeService : ServiceBase
{
    readonly ControllerHost host;
    internal NodeService(Topology t)
    {
        ServiceName=t.ServiceName;
        CanShutdown=true;
        AutoLog=false;
        host=new ControllerHost(t,false);
    }
    protected override void OnStart(string[] args)
    {
        try { host.Start(); }
        catch (Exception ex) { host.StartFailure(ex); host.Dispose(); throw; }
    }
    protected override void OnStop() { host.Dispose(); }
    protected override void OnShutdown() { host.Dispose(); }

    static int Main(string[] args)
    {
        try
        {
            if (args.Length!=3 && !(args.Length==4 && args[0]=="client"))
                throw new InvalidOperationException("INVALID_ARGUMENTS");
            var t=new Topology(args[1],args[2]);
            if (args[0]=="client")
            {
                var trace=new TraceStep();
                if (args.Length==4 && !Guid.TryParseExact(args[3],"D",out trace.Id))
                    throw new InvalidOperationException("INVALID_ARGUMENTS");
                try { PipeEndpoint.Client(t,trace).GetAwaiter().GetResult(); }
                catch (Exception ex)
                {
                    string code=TraceStep.Code(ex);
                    if (args.Length==4) Console.Error.WriteLine(trace.Record(t,code,ex));
                    Console.Error.WriteLine(code);
                    return 1;
                }
            }
            else if (args[0]=="scm" && t.Scope=="a2" && t.Role=="linux")
                ServiceBase.Run(new NodeService(t));
            else if ((args[0]=="listen" && !t.Managed) || (args[0]=="test-stall" && t.Test))
            {
                using (var host=new ControllerHost(t,args[0]=="test-stall"))
                {
                    host.Start();
                    while (true)
                    {
                        string line=Console.ReadLine();
                        if (line==null || line=="stop") break;
                    }
                }
            }
            else throw new InvalidOperationException("INVALID_MODE");
            return 0;
        }
        catch (TimeoutException) { Console.Error.WriteLine("DEADLINE"); }
        catch (UnauthorizedAccessException) { Console.Error.WriteLine("ACCESS_DENIED"); }
        catch (IOException) { Console.Error.WriteLine("SERVICE_UNAVAILABLE"); }
        catch (InvalidOperationException e) {
            Console.Error.WriteLine(System.Text.RegularExpressions.Regex.IsMatch(e.Message,"^[A-Z_]+$") ? e.Message : "HOST_ERROR");
        }
        catch (Exception) { Console.Error.WriteLine("HOST_ERROR"); }
        return 1;
    }
}
