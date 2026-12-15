using System.ComponentModel;
using System.Runtime.InteropServices;
using VirtualHypo.Windows;

internal static class CleanupCases
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateHardLink(string name, string target, IntPtr reserved);

    internal static void Run(string lab)
    {
        var work = Directory.CreateDirectory(Path.Combine(lab, "task")).FullName;
        var nested = Directory.CreateDirectory(Path.Combine(work, "a", "b")).FullName;
        var outside = Path.Combine(lab, "sibling");
        var leaf = Path.Combine(nested, "readonly");
        var alias = Path.Combine(work, "alias");
        var busy = Path.Combine(work, "busy");
        void Clear() => WorkspaceFiles.ClearDirectory(work, CancellationToken.None);
        try
        {
            File.WriteAllText(Path.Combine(work, "normal"), "x");
            File.WriteAllText(leaf, "x");
            File.WriteAllText(outside, "keep");
            File.SetAttributes(leaf, FileAttributes.ReadOnly);
            File.SetAttributes(outside, FileAttributes.ReadOnly);
            Clear();
            Clear();
            WorkspaceFiles.VerifyEmptyDirectory(work);
            using (File.Create(busy))
            {
                try { Clear(); throw new Exception("busy accepted"); }
                catch (Win32Exception e) when (e.NativeErrorCode == 32) { }
            }
            Clear();
            if (!CreateHardLink(alias, outside, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
            try { Clear(); throw new Exception("alias accepted"); }
            catch (InvalidDataException e) when (e.Message == "WORKSPACE_OBJECT") { }
            if (!File.Exists(alias) || File.ReadAllText(outside) != "keep" ||
                !File.GetAttributes(outside).HasFlag(FileAttributes.ReadOnly)) throw new Exception("sibling changed");
        }
        finally
        {
            foreach (var path in new[] { outside, leaf })
                if (File.Exists(path)) File.SetAttributes(path, FileAttributes.Normal);
        }
        Console.WriteLine("cleanup normal readonly nested repeat busy hardlink sibling PASS");
    }
}
