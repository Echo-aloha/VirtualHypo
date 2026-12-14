#nullable enable
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace VirtualHypo.Windows;

internal static class TaskAccount
{
    internal const string UserName = "vh3task";
    private const string SecretName = "L$VirtualHypoV3WindowsTask";

    internal static SafeAccessTokenHandle Open()
    {
        using var caller = WindowsIdentity.GetCurrent();
        if (!caller.IsSystem) throw new UnauthorizedAccessException("TASK_SUPERVISOR");

        var policy = OpenPolicy(0x4);
        try
        {
            using var key = new NativeString(SecretName);
            var name = key.Value;
            Check(LsaRetrievePrivateData(policy, ref name, out var pointer), "TASK_SECRET_READ");
            try
            {
                var secret = Marshal.PtrToStructure<UnicodeString>(pointer);
                if (secret.Buffer == IntPtr.Zero || secret.Length is < 48 or > 256 || secret.Length % 2 != 0 ||
                    secret.MaximumLength < secret.Length)
                    throw new InvalidDataException("TASK_SECRET_FORMAT");
                var terminated = Marshal.AllocHGlobal(secret.Length + 2);
                try
                {
                    for (var i = 0; i < secret.Length; i += 2)
                        Marshal.WriteInt16(terminated, i, Marshal.ReadInt16(secret.Buffer, i));
                    Marshal.WriteInt16(terminated, secret.Length, 0);
                    if (!LogonUser(UserName, Environment.MachineName, terminated, 4, 0, out var token))
                        throw new Win32Exception(Marshal.GetLastWin32Error(), "TASK_BATCH_LOGON");
                    return token;
                }
                finally
                {
                    for (var i = 0; i <= secret.Length; i += 2) Marshal.WriteInt16(terminated, i, 0);
                    Marshal.FreeHGlobal(terminated);
                }
            }
            finally
            {
                if (pointer != IntPtr.Zero)
                {
                    var secret = Marshal.PtrToStructure<UnicodeString>(pointer);
                    if (secret.Buffer != IntPtr.Zero && secret.Length <= secret.MaximumLength)
                        for (var i = 0; i < secret.Length; i += 2) Marshal.WriteInt16(secret.Buffer, i, 0);
                    _ = LsaFreeMemory(pointer);
                }
            }
        }
        finally { _ = LsaClose(policy); }
    }

    internal static void Enroll(string password)
    {
        using var caller = WindowsIdentity.GetCurrent();
        if (!new WindowsPrincipal(caller).IsInRole(WindowsBuiltInRole.Administrator) ||
            password.Length is < 24 or > 120 || password.Contains('\0'))
            throw new UnauthorizedAccessException("TASK_ENROLLMENT");

        var sid = (SecurityIdentifier)new NTAccount(Environment.MachineName, UserName).Translate(typeof(SecurityIdentifier));
        var bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        var binarySid = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, binarySid, bytes.Length);
            var policy = OpenPolicy(0x20 | 0x10 | 0x800);
            try
            {
                foreach (var right in new[] { "SeBatchLogonRight", "SeDenyInteractiveLogonRight",
                         "SeDenyRemoteInteractiveLogonRight", "SeDenyNetworkLogonRight", "SeDenyServiceLogonRight" })
                {
                    using var text = new NativeString(right);
                    var item = text.Value;
                    Check(LsaAddAccountRights(policy, binarySid, ref item, 1), "TASK_LOGON_POLICY");
                }

                using var key = new NativeString(SecretName);
                using var secret = new NativeString(password);
                var name = key.Value;
                var value = secret.Value;
                Check(LsaStorePrivateData(policy, ref name, ref value), "TASK_SECRET_STORE");
            }
            finally { _ = LsaClose(policy); }
        }
        finally { Marshal.FreeHGlobal(binarySid); }
    }

    private static IntPtr OpenPolicy(uint access)
    {
        var properties = new ObjectAttributes { Length = (uint)Marshal.SizeOf<ObjectAttributes>() };
        Check(LsaOpenPolicy(IntPtr.Zero, ref properties, access, out var policy), "TASK_LSA_OPEN");
        return policy;
    }

    private static void Check(uint result, string code)
    {
        if (result != 0) throw new Win32Exception((int)LsaNtStatusToWinError(result), code);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ObjectAttributes
    {
        internal uint Length;
        internal IntPtr RootDirectory, ObjectName;
        internal uint Attributes;
        internal IntPtr SecurityDescriptor, SecurityQualityOfService;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString
    {
        internal ushort Length, MaximumLength;
        internal IntPtr Buffer;
    }

    private sealed class NativeString(string text) : IDisposable
    {
        internal readonly UnicodeString Value = new()
        {
            Length = checked((ushort)(text.Length * 2)),
            MaximumLength = checked((ushort)(text.Length * 2 + 2)),
            Buffer = Marshal.StringToHGlobalUni(text)
        };

        public void Dispose() => Marshal.ZeroFreeGlobalAllocUnicode(Value.Buffer);
    }

    [DllImport("advapi32.dll")]
    private static extern uint LsaOpenPolicy(IntPtr name, ref ObjectAttributes attributes, uint access, out IntPtr policy);
    [DllImport("advapi32.dll")]
    private static extern uint LsaClose(IntPtr handle);
    [DllImport("advapi32.dll")]
    private static extern uint LsaFreeMemory(IntPtr buffer);
    [DllImport("advapi32.dll")]
    private static extern uint LsaNtStatusToWinError(uint status);
    [DllImport("advapi32.dll")]
    private static extern uint LsaStorePrivateData(IntPtr policy, ref UnicodeString key, ref UnicodeString value);
    [DllImport("advapi32.dll")]
    private static extern uint LsaRetrievePrivateData(IntPtr policy, ref UnicodeString key, out IntPtr value);
    [DllImport("advapi32.dll")]
    private static extern uint LsaAddAccountRights(IntPtr policy, IntPtr sid, ref UnicodeString rights, uint count);
    [DllImport("advapi32.dll", EntryPoint = "LogonUserW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool LogonUser(string user, string domain, IntPtr password, int logonType, int provider,
        out SafeAccessTokenHandle token);
}
