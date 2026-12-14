#nullable enable
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using Microsoft.Win32.SafeHandles;

namespace VirtualHypo.Windows;

internal static class ObjectDirectory
{
    internal sealed record Security(string Path, uint Status, string? Dacl);

    internal static Security Read(string path)
    {
        var text = Marshal.StringToHGlobalUni(path);
        var name = Marshal.AllocHGlobal(Marshal.SizeOf<UnicodeString>());
        try
        {
            Marshal.StructureToPtr(new UnicodeString
            {
                Length = checked((ushort)(path.Length * 2)),
                MaximumLength = checked((ushort)(path.Length * 2 + 2)),
                Buffer = text
            }, name, false);
            var attributes = new ObjectAttributes
            {
                Length = (uint)Marshal.SizeOf<ObjectAttributes>(),
                Name = name,
                Attributes = 0x40
            };
            const uint ReadControl = 0x20000, DaclInformation = 4;
            var status = Open(out var handle, ReadControl, ref attributes);
            if (status != 0) return new Security(path, status, null);
            using (handle)
            {
                _ = Query(handle, DaclInformation, null, 0, out var length);
                if (length is < 20 or > 65536) return new Security(path, 0xC0000004, null);
                var bytes = new byte[length];
                status = Query(handle, DaclInformation, bytes, (uint)bytes.Length, out _);
                return new Security(path, status, status == 0
                    ? new RawSecurityDescriptor(bytes, 0).GetSddlForm(AccessControlSections.Access) : null);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(name);
            Marshal.FreeHGlobal(text);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString
    {
        internal ushort Length, MaximumLength;
        internal IntPtr Buffer;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ObjectAttributes
    {
        internal uint Length;
        internal IntPtr Root, Name;
        internal uint Attributes;
        internal IntPtr Security, QualityOfService;
    }

    [DllImport("ntdll.dll", EntryPoint = "NtOpenDirectoryObject")]
    private static extern uint Open(out SafeFileHandle handle, uint access, ref ObjectAttributes attributes);
    [DllImport("ntdll.dll", EntryPoint = "NtQuerySecurityObject")]
    private static extern uint Query(SafeFileHandle handle, uint information, [Out] byte[]? data, uint size, out uint length);
}
