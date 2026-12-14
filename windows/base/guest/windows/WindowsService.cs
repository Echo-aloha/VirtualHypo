#nullable enable
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace VirtualHypo.Windows;

internal sealed class WindowsService
{
    private const int OwnProcess = 0x10;
    private const int Stopped = 1;
    private const int StartPending = 2;
    private const int StopPending = 3;
    private const int Running = 4;
    private const int AcceptStopAndShutdown = 5;

    private readonly string name;
    private readonly Func<CancellationToken, Task> run;
    private readonly Func<CancellationToken, Task>? initialize;
    private readonly Action? entering;
    private int checkpoint;
    private readonly CancellationTokenSource cancellation = new();
    private readonly ServiceMain serviceMain;
    private readonly Handler controlHandler;
    private IntPtr handle;
    private int exitCode;
    private int serviceExitCode;

    private WindowsService(string name, Func<CancellationToken, Task> run,
        Func<CancellationToken, Task>? initialize, Action? entering)
    {
        this.name = name;
        this.run = run;
        this.initialize = initialize;
        this.entering = entering;
        serviceMain = Main;
        controlHandler = Control;
    }

    internal static int Dispatch(string name, Func<CancellationToken, Task> run,
        Func<CancellationToken, Task>? initialize = null, Action? entering = null)
    {
        var service = new WindowsService(name, run, initialize, entering);
        using (service.cancellation)
        {
            var table = new[]
            {
                new TableEntry { Name = name, Callback = service.serviceMain },
                new TableEntry()
            };
            if (!StartServiceCtrlDispatcher(table))
                throw new IOException("SERVICE_DISPATCHER", new Win32Exception(Marshal.GetLastWin32Error()));
            GC.KeepAlive(service);
            return service.exitCode;
        }
    }

    private void Main(int argc, IntPtr argv)
    {
        entering?.Invoke();
        handle = RegisterServiceCtrlHandlerEx(name, controlHandler, IntPtr.Zero);
        if (handle == IntPtr.Zero)
        {
            exitCode = Marshal.GetLastWin32Error();
            return;
        }

        try
        {
            Report(StartPending);
            if (initialize is not null)
                WaitForInitialization().GetAwaiter().GetResult();
            var work = run(cancellation.Token);
            if (!work.IsCompleted)
                Report(Running);
            work.GetAwaiter().GetResult();
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
        catch (Exception error)
        {
            (exitCode, serviceExitCode) = FailureCodes(error);
            Console.Error.WriteLine(error is System.Net.Sockets.SocketException socket
                ? $"SOCKET:{socket.NativeErrorCode}" : error.GetType().Name);
        }
        finally
        {
            Report(Stopped);
        }
    }

    private static (int ExitCode, int ServiceExitCode) FailureCodes(Exception error) =>
        error is WindowsColdBoot.StartupException startup
            ? (1066, startup.Stage) // ERROR_SERVICE_SPECIFIC_ERROR
            : (1064, 0);

    private async Task WaitForInitialization()
    {
        var pending = initialize!(cancellation.Token);
        while (!pending.IsCompleted)
        {
            var delay = Task.Delay(TimeSpan.FromSeconds(4));
            if (await Task.WhenAny(pending, delay) == delay && !pending.IsCompleted)
                Report(StartPending);
        }
        await pending;
    }

    private int Control(int code, int type, IntPtr data, IntPtr context)
    {
        if (code is not (1 or 5)) return 120;
        Report(StopPending);
        cancellation.Cancel();
        return 0;
    }

    private void Report(int state)
    {
        var status = new Status
        {
            ServiceType = OwnProcess,
            CurrentState = state,
            Accepted = state == Running ? AcceptStopAndShutdown : 0,
            ExitCode = state == Stopped ? exitCode : 0,
            ServiceExitCode = state == Stopped ? serviceExitCode : 0,
            CheckPoint = state is StartPending or StopPending ? Interlocked.Increment(ref checkpoint) : 0,
            WaitHint = state is StartPending or StopPending ? 12000 : 0
        };
        _ = SetServiceStatus(handle, ref status);
    }

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    private delegate void ServiceMain(int argc, IntPtr argv);

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    private delegate int Handler(int control, int type, IntPtr data, IntPtr context);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct TableEntry
    {
        internal string? Name;
        internal ServiceMain? Callback;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Status
    {
        internal int ServiceType, CurrentState, Accepted, ExitCode, ServiceExitCode, CheckPoint, WaitHint;
    }

    [DllImport("advapi32.dll", EntryPoint = "StartServiceCtrlDispatcherW", SetLastError = true)]
    private static extern bool StartServiceCtrlDispatcher([In] TableEntry[] table);

    [DllImport("advapi32.dll", EntryPoint = "RegisterServiceCtrlHandlerExW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr RegisterServiceCtrlHandlerEx(string name, Handler handler, IntPtr context);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetServiceStatus(IntPtr handle, ref Status status);
}
