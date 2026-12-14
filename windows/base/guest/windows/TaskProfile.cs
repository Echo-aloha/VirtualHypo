#nullable enable
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace VirtualHypo.Windows;

internal sealed class TaskProfile : IDisposable
{
    private readonly SafeAccessTokenHandle token;
    private IntPtr profile;

    internal TaskProfile(SafeAccessTokenHandle token)
    {
        this.token = token;
        var data = new ProfileInfo
        {
            Size = (uint)Marshal.SizeOf<ProfileInfo>(),
            Flags = 1,
            UserName = TaskAccount.UserName
        };
        if (!LoadUserProfile(token, ref data) || data.Profile == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "LOAD_TASK_PROFILE");
        profile = data.Profile;
    }

    internal Dictionary<string, string> DiagnosticEnvironment()
    {
        if (!CreateEnvironmentBlock(out var block, token, false))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "TASK_ENVIRONMENT_BLOCK");
        try
        {
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (var offset = 0; offset < 65536;)
            {
                var entry = Marshal.PtrToStringUni(block + offset)
                    ?? throw new InvalidDataException("TASK_ENVIRONMENT_ENTRY");
                if (entry.Length == 0) return result;
                var separator = entry.IndexOf('=');
                if (separator > 0 && IsDiagnosticVariable(entry[..separator]))
                    result.Add(entry[..separator], entry[(separator + 1)..]);
                offset = checked(offset + (entry.Length + 1) * 2);
            }
            throw new InvalidDataException("TASK_ENVIRONMENT_SIZE");
        }
        finally { _ = DestroyEnvironmentBlock(block); }
    }

    private static bool IsDiagnosticVariable(string key) => key.ToUpperInvariant() is
        "USERNAME" or "USERDOMAIN" or "USERPROFILE" or "APPDATA" or "LOCALAPPDATA" or "HOMEDRIVE" or "HOMEPATH";

    public void Dispose()
    {
        if (profile == IntPtr.Zero) return;
        if (!UnloadUserProfile(token, profile))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "UNLOAD_TASK_PROFILE");
        profile = IntPtr.Zero;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProfileInfo
    {
        internal uint Size, Flags;
        internal string? UserName, ProfilePath, DefaultPath, ServerName, PolicyPath;
        internal IntPtr Profile;
    }

    [DllImport("userenv.dll", EntryPoint = "LoadUserProfileW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool LoadUserProfile(SafeAccessTokenHandle token, ref ProfileInfo profileInfo);
    [DllImport("userenv.dll", SetLastError = true)]
    private static extern bool UnloadUserProfile(SafeAccessTokenHandle token, IntPtr profile);
    [DllImport("userenv.dll", SetLastError = true)]
    private static extern bool CreateEnvironmentBlock(out IntPtr block, SafeAccessTokenHandle token, bool inherit);
    [DllImport("userenv.dll", SetLastError = true)]
    private static extern bool DestroyEnvironmentBlock(IntPtr block);
}
