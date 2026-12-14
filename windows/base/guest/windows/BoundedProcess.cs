#nullable enable
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace VirtualHypo.Windows;

internal static class BoundedProcess
{
    internal enum Restriction { None, WriteOnly, Full }
    internal sealed record Limits(int EquivalentCores, int MemoryMiB, int Processes, TimeSpan Timeout);
    internal sealed record Output(byte[] Prefix, long TotalBytes);
    internal sealed record Result(int ProcessId, bool Restricted, string? AppContainerSid, int? ExitCode, bool TimedOut, bool Cancelled,
        Output Stdout, Output Stderr);

    internal static Task<Result> Run(SafeAccessTokenHandle taskToken, string application,
        IReadOnlyList<string> arguments, string workspace, IReadOnlyDictionary<string, string> environment,
        Limits limits, CancellationToken cancel, Action? onProcessStarted = null) =>
        RunCore(taskToken, application, arguments, workspace, environment, limits, cancel,
            restriction: Restriction.None, dropPrivileges: true, appContainer: null, onProcessStarted);

    internal static Task<Result> RunFixedDiagnostic(SafeAccessTokenHandle taskToken, string application,
        IReadOnlyList<string> arguments, string workspace, IReadOnlyDictionary<string, string> environment,
        Limits limits, Restriction restriction, bool dropPrivileges,
        SecurityIdentifier? appContainer = null) =>
        RunCore(taskToken, application, arguments, workspace, environment, limits, CancellationToken.None,
            restriction, dropPrivileges, appContainer);

    private static async Task<Result> RunCore(SafeAccessTokenHandle taskToken, string application,
        IReadOnlyList<string> arguments, string workspace, IReadOnlyDictionary<string, string> environment,
        Limits limits, CancellationToken cancel, Restriction restriction, bool dropPrivileges,
        SecurityIdentifier? appContainer, Action? onProcessStarted = null)
    {
        using var caller = WindowsIdentity.GetCurrent();
        if (!caller.IsSystem || taskToken.IsInvalid || taskToken.IsClosed)
            throw new InvalidOperationException("TASK_SUPERVISOR");
        using var identity = new WindowsIdentity(taskToken.DangerousGetHandle());
        var account = (SecurityIdentifier)new NTAccount(Environment.MachineName, "vh3task").Translate(typeof(SecurityIdentifier));
        if (identity.User != account || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
            throw new InvalidOperationException("TASK_IDENTITY");

        if (!Path.IsPathFullyQualified(application) || Path.GetFullPath(application) != application ||
            !Path.IsPathFullyQualified(workspace) || Path.GetFullPath(workspace) != workspace ||
            limits.EquivalentCores is < 1 or > 2 || limits.MemoryMiB is < 128 or > 2048 ||
            limits.Processes is < 1 or > 64 || limits.Timeout <= TimeSpan.Zero || limits.Timeout > TimeSpan.FromMinutes(5))
            throw new InvalidDataException("TASK_LIMITS");

        var hasRestrictingSid = restriction != Restriction.None;
        using var restricted = hasRestrictingSid || dropPrivileges
            ? Restrict(taskToken, account, restriction, dropPrivileges) : null;
        using var job = CreateJobObject(IntPtr.Zero, null);
        Require(!job.IsInvalid, "CREATE_JOB");
        var policy = new ExtendedLimits
        {
            Basic = new BasicLimits { Flags = 0x8 | 0x200 | 0x2000, ActiveProcessLimit = (uint)limits.Processes },
            JobMemoryLimit = (UIntPtr)((ulong)limits.MemoryMiB * 1048576UL)
        };
        var cpu = new CpuLimits
        {
            Flags = 1 | 4,
            Rate = (uint)Math.Clamp(10000 * limits.EquivalentCores / Environment.ProcessorCount, 1, 10000)
        };
        Require(SetLimits(job, 9, ref policy, (uint)Marshal.SizeOf<ExtendedLimits>()), "JOB_LIMITS");
        Require(SetCpu(job, 15, ref cpu, (uint)Marshal.SizeOf<CpuLimits>()), "JOB_CPU");

        var commandLine = new StringBuilder(string.Join(' ', arguments.Prepend(application).Select(Quote)));
        var variables = environment.OrderBy(p => p.Key, StringComparer.OrdinalIgnoreCase);
        if (environment.Keys.Distinct(StringComparer.OrdinalIgnoreCase).Count() != environment.Count ||
            environment.Any(p => p.Key.Length == 0 || p.Key.IndexOfAny(['=', '\0']) >= 0 || p.Value.Contains('\0')))
            throw new InvalidDataException("TASK_ENVIRONMENT");
        var block = Marshal.StringToHGlobalUni(string.Join('\0', variables.Select(p => p.Key + "=" + p.Value)) + "\0\0");
        using var streams = new TaskStreams(appContainer);
        ProcessInfo processInfo;
        try
        {
            cancel.ThrowIfCancellationRequested();
            const uint flags = 0x4 | 0x400 | 0x80000 | 0x08000000;
            Require(CreateProcessAsUser(restricted ?? taskToken, application, commandLine, IntPtr.Zero, IntPtr.Zero,
                true, flags, block, workspace, ref streams.Startup, out processInfo), "START_SUSPENDED");
        }
        finally
        {
            Marshal.FreeHGlobal(block);
        }

        using var process = new SafeProcessHandle(processInfo.Process, ownsHandle: true);
        using var thread = new SafeFileHandle(processInfo.Thread, ownsHandle: true);
        streams.CloseChildHandles();
        if (!AssignProcessToJobObject(job, process))
        {
            var error = Marshal.GetLastWin32Error();
            Require(TerminateProcess(process, 1), "TERMINATE_UNASSIGNED_TASK");
            Require(WaitForSingleObject(process, 5000) == 0, "UNASSIGNED_TASK_EXIT");
            throw new Win32Exception(error, "ASSIGN_JOB");
        }

        var output = streams.Read();
        int? exitCode = null;
        bool timedOut = false, cancelled = false;
        try
        {
            Require(OpenProcessToken(process, 8 | 2, out var childToken), "TASK_PROCESS_TOKEN");
            using (childToken)
            using (var child = new WindowsIdentity(childToken.DangerousGetHandle()))
            {
                var tokenMatches = appContainer is null ? IsTokenRestricted(childToken) == hasRestrictingSid :
                    AppContainerIdentity.IsExpectedToken(childToken, appContainer);
                if (!tokenMatches || child.User != account ||
                    new WindowsPrincipal(child).IsInRole(WindowsBuiltInRole.Administrator))
                    throw new InvalidOperationException("TASK_PROCESS_IDENTITY");
                if (restriction == Restriction.None && dropPrivileges && appContainer is null)
                    VerifyBatchToken(childToken);
            }
            cancel.ThrowIfCancellationRequested();
            Require(ResumeThread(thread) == 1, "RESUME_TASK");
            onProcessStarted?.Invoke();
            var deadline = Stopwatch.StartNew();
            while (!cancel.IsCancellationRequested && deadline.Elapsed < limits.Timeout)
            {
                var wait = WaitForSingleObject(process, 0);
                if (wait == 0)
                {
                    Require(GetExitCodeProcess(process, out var code), "TASK_EXIT_CODE");
                    exitCode = unchecked((int)code);
                    break;
                }
                Require(wait == 258, "WAIT_TASK");
                await Task.Delay(30);
            }
            if (exitCode == null)
            {
                cancelled = cancel.IsCancellationRequested;
                timedOut = !cancelled;
            }
        }
        finally
        {
            Require(TerminateJobObject(job, 1), "TERMINATE_JOB");
            var grace = Stopwatch.StartNew();
            while (true)
            {
                Require(QueryInformationJobObject(job, 1, out var accounting,
                    (uint)Marshal.SizeOf<Accounting>(), IntPtr.Zero), "JOB_ACCOUNTING");
                if (accounting.ActiveProcesses == 0) break;
                if (grace.Elapsed >= TimeSpan.FromSeconds(5)) throw new IOException("JOB_NOT_EMPTY");
                await Task.Delay(30);
            }
        }
        var captures = await output.WaitAsync(TimeSpan.FromSeconds(5));
        return new Result((int)processInfo.ProcessId, hasRestrictingSid, appContainer?.Value, exitCode, timedOut, cancelled,
            captures[0], captures[1]);
    }

    private static void VerifyBatchToken(SafeAccessTokenHandle token)
    {
        const int TokenPrivileges = 3, TokenSessionId = 12;
        const int bufferSize = 512;
        var buffer = Marshal.AllocHGlobal(bufferSize);
        try
        {
            Require(GetTokenInformation(token, TokenSessionId, buffer, 4, out _), "TASK_TOKEN_SESSION_QUERY");
            if (Marshal.ReadInt32(buffer) != 0) throw new InvalidOperationException("TASK_TOKEN_SESSION");
            Require(GetTokenInformation(token, TokenPrivileges, buffer, bufferSize, out var size), "TASK_TOKEN_PRIVILEGES_QUERY");
            Require(LookupPrivilegeValue(null, "SeChangeNotifyPrivilege", out var traverse), "TASK_TRAVERSE_PRIVILEGE");
            var count = Marshal.ReadInt32(buffer);
            if (count != 0 && (count != 1 || size < 16 || Marshal.ReadInt64(buffer, 4) != traverse))
                throw new InvalidOperationException("TASK_TOKEN_PRIVILEGES");
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    private static SafeAccessTokenHandle Restrict(SafeAccessTokenHandle token, SecurityIdentifier account,
        Restriction restriction, bool dropPrivileges)
    {
        var hasRestrictingSid = restriction != Restriction.None;
        var pointer = hasRestrictingSid ? Marshal.AllocHGlobal(account.BinaryLength) : IntPtr.Zero;
        var list = IntPtr.Zero;
        try
        {
            if (hasRestrictingSid)
            {
                var bytes = new byte[account.BinaryLength];
                account.GetBinaryForm(bytes, 0);
                Marshal.Copy(bytes, 0, pointer, bytes.Length);
                list = Marshal.AllocHGlobal(Marshal.SizeOf<SidAndAttributes>());
                Marshal.StructureToPtr(new SidAndAttributes {Sid = pointer}, list, false);
            }
            const uint DisableMaxPrivilege = 1, WriteRestricted = 8;
            var flags = (dropPrivileges ? DisableMaxPrivilege : 0) |
                (restriction == Restriction.WriteOnly ? WriteRestricted : 0);
            Require(CreateRestrictedToken(token, flags, 0, IntPtr.Zero,
                0, IntPtr.Zero, hasRestrictingSid ? 1u : 0u, list, out var restricted), "RESTRICT_TASK_TOKEN");
            return restricted;
        }
        finally
        {
            if (pointer != IntPtr.Zero) Marshal.FreeHGlobal(pointer);
            if (list != IntPtr.Zero) Marshal.FreeHGlobal(list);
        }
    }

    private static string Quote(string arg)
    {
        if (arg.Contains('\0')) throw new InvalidDataException("TASK_ARGUMENT");
        if (arg.Length > 0 && !arg.Contains('"') && !arg.Any(char.IsWhiteSpace)) return arg;
        var result = new StringBuilder("\"");
        var slashes = 0;
        foreach (var c in arg)
        {
            if (c == '\\')
            {
                slashes++;
                continue;
            }
            result.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            result.Append(c);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }

    private static void Require(bool success, string stage)
    {
        if (!success) throw new Win32Exception(Marshal.GetLastWin32Error(), stage);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        internal long ProcessTime, JobTime;
        internal uint Flags;
        internal UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        internal uint ActiveProcessLimit;
        internal UIntPtr Affinity;
        internal uint Priority, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        internal BasicLimits Basic;
        internal ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        internal UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CpuLimits { internal uint Flags, Rate; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting
    {
        internal long User, Kernel, PeriodUser, PeriodKernel;
        internal uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SidAndAttributes { internal IntPtr Sid; internal uint Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        internal uint Size;
        internal IntPtr Reserved, Desktop, Title;
        internal uint X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
        internal ushort ShowWindow, ReservedLength;
        internal IntPtr Reserved2, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx { internal StartupInfo Standard; internal IntPtr Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes
    {
        internal uint Size;
        internal IntPtr Descriptor;
        [MarshalAs(UnmanagedType.Bool)] internal bool Inheritable;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityCapabilities
    {
        internal IntPtr AppContainerSid, Capabilities;
        internal uint Count, Reserved;
    }

    private sealed class TaskStreams : IDisposable
    {
        private SafeFileHandle? stdoutRead, stdoutWrite, stderrRead, stderrWrite, stdin;
        private IntPtr attributes;
        private IntPtr handleList;
        private IntPtr package, capabilities;
        private bool initialized;
        internal StartupInfoEx Startup;

        internal TaskStreams(SecurityIdentifier? appContainer)
        {
            try
            {
                var security = new SecurityAttributes
                {
                    Size = (uint)Marshal.SizeOf<SecurityAttributes>(),
                    Inheritable = true
                };
                Require(CreatePipe(out stdoutRead, out stdoutWrite, ref security, 4096), "TASK_STDOUT_PIPE");
                Require(CreatePipe(out stderrRead, out stderrWrite, ref security, 4096), "TASK_STDERR_PIPE");
                Require(SetHandleInformation(stdoutRead, 1, 0) && SetHandleInformation(stderrRead, 1, 0), "TASK_PIPE_INHERITANCE");
                stdin = OpenDevice("NUL", 0x80000000, 3, ref security, 3, 0, IntPtr.Zero);
                Require(!stdin.IsInvalid, "TASK_STDIN");

                UIntPtr bytes = UIntPtr.Zero;
                var count = appContainer is null ? 1 : 2;
                _ = InitializeProcThreadAttributeList(IntPtr.Zero, count, 0, ref bytes);
                Require(bytes.ToUInt64() > 0 && bytes.ToUInt64() <= 65536, "TASK_HANDLE_LIST_SIZE");
                attributes = Marshal.AllocHGlobal((int)bytes.ToUInt64());
                Require(InitializeProcThreadAttributeList(attributes, count, 0, ref bytes), "TASK_HANDLE_LIST_INIT");
                initialized = true;
                handleList = Marshal.AllocHGlobal(3 * IntPtr.Size);
                var childHandles = new[] { stdin.DangerousGetHandle(), stdoutWrite.DangerousGetHandle(), stderrWrite.DangerousGetHandle() };
                Marshal.Copy(childHandles, 0, handleList, childHandles.Length);
                Require(UpdateProcThreadAttribute(attributes, 0, (IntPtr)0x00020002, handleList,
                    (UIntPtr)(3 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "TASK_HANDLE_LIST");
                if (appContainer is not null)
                {
                    var sid = new byte[appContainer.BinaryLength];
                    appContainer.GetBinaryForm(sid, 0);
                    package = Marshal.AllocHGlobal(sid.Length);
                    Marshal.Copy(sid, 0, package, sid.Length);
                    capabilities = Marshal.AllocHGlobal(Marshal.SizeOf<SecurityCapabilities>());
                    Marshal.StructureToPtr(new SecurityCapabilities {AppContainerSid = package}, capabilities, false);
                    Require(UpdateProcThreadAttribute(attributes, 0, (IntPtr)0x00020009, capabilities,
                        (UIntPtr)Marshal.SizeOf<SecurityCapabilities>(), IntPtr.Zero, IntPtr.Zero), "TASK_APPCONTAINER_ATTRIBUTE");
                }
                Startup = new StartupInfoEx
                {
                    Standard = new StartupInfo
                    {
                        Size = (uint)Marshal.SizeOf<StartupInfoEx>(),
                        Flags = 0x100,
                        Input = childHandles[0], Output = childHandles[1], Error = childHandles[2]
                    },
                    Attributes = attributes
                };
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        internal void CloseChildHandles()
        {
            stdin?.Dispose();
            stdoutWrite?.Dispose();
            stderrWrite?.Dispose();
        }

        internal Task<Output[]> Read() => Task.WhenAll(
            Task.Run(() => Capture(stdoutRead!)), Task.Run(() => Capture(stderrRead!)));

        private static Output Capture(SafeFileHandle handle)
        {
            using var stream = new FileStream(handle, FileAccess.Read, 4096, isAsync: false);
            var retained = new byte[1024];
            long total = 0;
            var buffer = new byte[4096];
            int read;
            while ((read = stream.Read(buffer)) != 0)
            {
                if (total < retained.Length)
                    buffer.AsSpan(0, Math.Min(read, retained.Length - (int)total)).CopyTo(retained.AsSpan((int)total));
                total += read;
            }
            return new Output(retained[..(int)Math.Min(total, retained.Length)], total);
        }

        public void Dispose()
        {
            CloseChildHandles();
            stdoutRead?.Dispose();
            stderrRead?.Dispose();
            if (initialized) DeleteProcThreadAttributeList(attributes);
            if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
            if (handleList != IntPtr.Zero) Marshal.FreeHGlobal(handleList);
            if (capabilities != IntPtr.Zero) Marshal.FreeHGlobal(capabilities);
            if (package != IntPtr.Zero) Marshal.FreeHGlobal(package);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo { internal IntPtr Process, Thread; internal uint ProcessId, ThreadId; }

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CreateRestrictedToken(SafeAccessTokenHandle existing, uint flags, uint denyCount,
        IntPtr deny, uint privilegeCount, IntPtr privileges, uint restrictCount, IntPtr restrict,
        out SafeAccessTokenHandle token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(SafeProcessHandle process, uint access, out SafeAccessTokenHandle token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool IsTokenRestricted(SafeAccessTokenHandle token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, int infoClass, IntPtr data,
        uint bytes, out uint returned);
    [DllImport("advapi32.dll", EntryPoint = "LookupPrivilegeValueW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool LookupPrivilegeValue(string? system, string name, out long luid);
    [DllImport("advapi32.dll", EntryPoint = "CreateProcessAsUserW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessAsUser(SafeAccessTokenHandle token, string application, StringBuilder args,
        IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, uint flags, IntPtr environment,
        string directory, ref StartupInfoEx startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, ref SecurityAttributes security, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(SafeFileHandle handle, uint mask, uint flags);
    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle OpenDevice(string path, uint access, uint share, ref SecurityAttributes security,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref UIntPtr bytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value,
        UIntPtr size, IntPtr previous, IntPtr previousSize);
    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", EntryPoint = "CreateJobObjectW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObject(IntPtr security, string? name);
    [DllImport("kernel32.dll", EntryPoint = "SetInformationJobObject", SetLastError = true)]
    private static extern bool SetLimits(SafeFileHandle job, int kind, ref ExtendedLimits info, uint bytes);
    [DllImport("kernel32.dll", EntryPoint = "SetInformationJobObject", SetLastError = true)]
    private static extern bool SetCpu(SafeFileHandle job, int kind, ref CpuLimits info, uint bytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(SafeFileHandle thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeProcessHandle process, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(SafeProcessHandle process, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(SafeProcessHandle process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(SafeFileHandle job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, out Accounting info,
        uint bytes, IntPtr returned);
}
