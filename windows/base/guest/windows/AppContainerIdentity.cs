#nullable enable
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace VirtualHypo.Windows;

internal static class AppContainerIdentity
{
    private const string Name = "VirtualHypoV3.WindowsTask.Diagnostics";

    internal static SecurityIdentifier Derive()
    {
        var hr = DeriveAppContainerSidFromAppContainerName(Name, out var pointer);
        Marshal.ThrowExceptionForHR(hr);
        try { return new SecurityIdentifier(pointer); }
        finally { _ = FreeSid(pointer); }
    }

    internal static (SecurityIdentifier Sid, bool Created) Prepare(SafeAccessTokenHandle token)
    {
        return WindowsIdentity.RunImpersonated(token, () =>
        {
            var hr = CreateAppContainerProfile(Name, "VirtualHypo Windows diagnostics", "Fixed toolchain diagnostics",
                IntPtr.Zero, 0, out var pointer);
            if (hr == unchecked((int)0x800700B7)) return (Derive(), false);
            Marshal.ThrowExceptionForHR(hr);
            try { return (new SecurityIdentifier(pointer), true); }
            finally { _ = FreeSid(pointer); }
        });
    }

    internal static string StoragePath(SafeAccessTokenHandle token, SecurityIdentifier package) =>
        WindowsIdentity.RunImpersonated(token, () =>
        {
            Marshal.ThrowExceptionForHR(GetAppContainerFolderPath(package.Value, out var pointer));
            try { return Marshal.PtrToStringUni(pointer) ?? throw new InvalidDataException("TASK_APPCONTAINER_STORAGE"); }
            finally { Marshal.FreeCoTaskMem(pointer); }
        });

    internal static void RemoveDiagnosticProfile(SafeAccessTokenHandle token) =>
        WindowsIdentity.RunImpersonated(token, () =>
        {
            Marshal.ThrowExceptionForHR(DeleteAppContainerProfile(Name));
        });

    internal static bool IsExpectedToken(SafeAccessTokenHandle token, SecurityIdentifier expected)
    {
        const int TokenIsAppContainer = 29, TokenCapabilities = 30, TokenAppContainerSid = 31;
        const uint bufferSize = 128;
        var buffer = Marshal.AllocHGlobal((int)bufferSize);
        try
        {
            if (!GetTokenInformation(token, TokenIsAppContainer, buffer, 4, out _) ||
                Marshal.ReadInt32(buffer) == 0)
                return false;
            if (!GetTokenInformation(token, TokenAppContainerSid, buffer, bufferSize, out _))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "TASK_APPCONTAINER_TOKEN");
            var sid = Marshal.ReadIntPtr(buffer);
            if (sid == IntPtr.Zero || new SecurityIdentifier(sid) != expected) return false;
            if (!GetTokenInformation(token, TokenCapabilities, buffer, bufferSize, out _))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "TASK_APPCONTAINER_CAPABILITIES");
            return Marshal.ReadInt32(buffer) == 0;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int CreateAppContainerProfile(string name, string displayName, string description,
        IntPtr capabilities, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetAppContainerFolderPath(string appContainerSid, out IntPtr path);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll")]
    private static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, int infoClass, IntPtr data,
        uint byteCount, out uint returned);
}
