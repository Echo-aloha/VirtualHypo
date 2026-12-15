#nullable enable
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace VirtualHypo.Windows;

internal static partial class WorkspaceFiles
{
    private const uint ReadAttributes = 0x80;
    private const uint GenericRead = 0x80000000;
    private const uint ShareRead = 1;
    private const uint DeleteAccess = 0x00010000;
    private const int FileDispositionInfo = 4;
    private const int FileDispositionInfoEx = 21;
    private const uint DispositionDelete = 1, IgnoreReadOnlyAttribute = 0x10;
    private const uint OpenExisting = 3;
    private const uint OpenReparsePoint = 0x00200000;
    private const uint BackupSemantics = 0x02000000;
    private const uint DirectoryAttribute = 0x10;
    private const uint ReparseAttribute = 0x400;

    [GeneratedRegex(@"^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,47}$", RegexOptions.CultureInvariant)]
    private static partial Regex Segment();

    [GeneratedRegex(@"^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Reserved();

    internal static void ValidatePaths(IEnumerable<string> paths)
    {
        var used = new Dictionary<string, (string Original, bool Directory)>(StringComparer.OrdinalIgnoreCase);
        foreach (var path in paths)
        {
            var parts = Split(path);
            for (var i = 1; i <= parts.Length; i++)
            {
                var relative = string.Join('/', parts, 0, i);
                var directory = i < parts.Length;
                if (used.TryGetValue(relative, out var prior) &&
                    (!directory || !prior.Directory || prior.Original != relative))
                    throw new InvalidDataException("WORKSPACE_COLLISION");
                used[relative] = (relative, directory);
            }
        }
    }

    private static string[] Split(string name)
    {
        var parts = name.Split('/');
        if (name.Length > 120 || parts.Length > 5 ||
            parts.Any(part => !Segment().IsMatch(part) || part.EndsWith('.') || Reserved().IsMatch(part)))
            throw new InvalidDataException("WORKSPACE_PATH");
        return parts;
    }

    internal static void VerifyEmptyDirectory(string workspace)
    {
        VerifyRootPath(workspace);
        using var handle = Open(workspace, directory: true);
        if (Directory.EnumerateFileSystemEntries(workspace).Any())
            throw new InvalidDataException("WORKSPACE_NOT_EMPTY");
    }

    // The Supervisor calls this only after the task process tree has drained.
    // Keep ancestors open without share-delete and unlink the verified object
    // by handle. An unexpected reparse point or hard link fences the runtime.
    internal static void ClearDirectory(string workspace, CancellationToken stop)
    {
        VerifyRootPath(workspace);
        var paths = new Stack<string>();
        for (var path = workspace; path != Path.GetPathRoot(path); path = Path.GetDirectoryName(path)!)
            paths.Push(path);
        var held = new Stack<SafeFileHandle>();
        try
        {
            foreach (var path in paths) held.Push(Open(path, directory: true));
            int remaining = 16384;
            foreach (var path in Directory.EnumerateFileSystemEntries(workspace).Take(remaining + 1).ToArray())
                Unlink(path, 0, ref remaining, stop);
            if (Directory.EnumerateFileSystemEntries(workspace).Any())
                throw new InvalidDataException("WORKSPACE_NOT_EMPTY");
        }
        finally
        {
            while (held.TryPop(out var handle)) handle.Dispose();
        }
    }

    private static void Unlink(string path, int depth, ref int remaining, CancellationToken stop)
    {
        stop.ThrowIfCancellationRequested();
        if (depth > 64 || --remaining < 0) throw new InvalidDataException("WORKSPACE_CLEANUP_LIMIT");
        bool directory = (File.GetAttributes(path) & FileAttributes.Directory) != 0;
        using var handle = Open(path, directory, delete: true);
        if (directory)
            foreach (var child in Directory.EnumerateFileSystemEntries(path).Take(remaining + 1).ToArray())
                Unlink(child, depth + 1, ref remaining, stop);
        var attributes = Verify(handle, path, directory);
        if (!directory && attributes.HasFlag(FileAttributes.ReadOnly))
        {
            // Keep normal sharing and delete-pending semantics. Never clear attributes by name.
            uint flags = DispositionDelete | IgnoreReadOnlyAttribute;
            if (!SetFileInformationByHandle(handle, FileDispositionInfoEx, ref flags, sizeof(uint)))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "WORKSPACE_UNLINK");
            return;
        }
        byte delete = 1;
        if (!SetFileInformationByHandle(handle, FileDispositionInfo, ref delete, 1))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "WORKSPACE_UNLINK");
    }

    private static void VerifyRootPath(string workspace)
    {
        if (!Path.IsPathFullyQualified(workspace) || workspace.StartsWith(@"\\", StringComparison.Ordinal) ||
            Path.GetFullPath(workspace) != workspace || Path.GetPathRoot(workspace) == workspace)
            throw new InvalidDataException("WORKSPACE_ROOT");
    }

    // Call after the Job Object is empty. Keeping all components open without
    // FILE_SHARE_DELETE pins the chain during the read and rejects a busy writer.
    internal static byte[] Read(string workspace, string relative, int maximumBytes)
    {
        if (maximumBytes is < 0 or > 4194304) throw new ArgumentOutOfRangeException(nameof(maximumBytes));
        var parts = Split(relative);
        VerifyRootPath(workspace);

        var paths = new Stack<string>();
        for (var directory = workspace; directory != Path.GetPathRoot(directory); directory = Path.GetDirectoryName(directory)!)
            paths.Push(directory);
        var locks = new Stack<SafeFileHandle>();
        try
        {
            foreach (var directory in paths) locks.Push(Open(directory, directory: true));
            for (var i = 0; i < parts.Length - 1; i++)
            {
                workspace = Path.Combine(workspace, parts[i]);
                locks.Push(Open(workspace, directory: true));
            }

            var leaf = Path.Combine(workspace, parts[^1]);
            using var file = Open(leaf, directory: false);
            using var stream = new FileStream(file, FileAccess.Read);
            if (stream.Length > maximumBytes) throw new InvalidDataException("ARTIFACT_LIMIT");
            var data = new byte[(int)stream.Length];
            stream.ReadExactly(data);
            if (stream.ReadByte() != -1) throw new InvalidDataException("ARTIFACT_CHANGED");
            Verify(file, leaf, false);
            return data;
        }
        finally
        {
            while (locks.TryPop(out var handle)) handle.Dispose();
        }
    }

    internal static FileStream OpenVerifiedRead(string path) => new(Open(path,false),FileAccess.Read);

    internal static void ClearFile(string path)
    {
        using var handle=Open(path,false,delete:true);
        byte delete=1;
        if(!SetFileInformationByHandle(handle,FileDispositionInfo,ref delete,1))
            throw new Win32Exception(Marshal.GetLastWin32Error(),"PACKAGE_UNLINK");
    }

    internal static string Identity(FileStream file, string path)
    {
        var handle = file.SafeFileHandle;
        Verify(handle,path,false);
        if (!GetFileInformationByHandle(handle,out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return $"{info.Volume:x8}:{info.IndexHigh:x8}{info.IndexLow:x8}";
    }

    private static SafeFileHandle Open(string path, bool directory, bool delete = false)
    {
        uint access = directory ? ReadAttributes : GenericRead;
        if (delete) access |= DeleteAccess;
        var handle = CreateFile(path, access, ShareRead, IntPtr.Zero,
            OpenExisting, OpenReparsePoint | BackupSemantics, IntPtr.Zero);
        try
        {
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error(), "WORKSPACE_OPEN");
            Verify(handle, path, directory);
            return handle;
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    private static FileAttributes Verify(SafeFileHandle handle, string path, bool directory)
    {
        if (!GetFileInformationByHandle(handle, out var data))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "WORKSPACE_ATTRIBUTES");
        if ((data.Attributes & ReparseAttribute) != 0 ||
            ((data.Attributes & DirectoryAttribute) != 0) != directory ||
            (!directory && data.Links != 1))
            throw new InvalidDataException("WORKSPACE_OBJECT");

        var resolved = new StringBuilder(32768);
        var n = GetFinalPathNameByHandle(handle, resolved, (uint)resolved.Capacity, 0);
        if (n == 0 || n >= resolved.Capacity ||
            !string.Equals(@"\\?\" + path, resolved.ToString(), StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("WORKSPACE_OBJECT_PATH");
        return (FileAttributes)data.Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        internal uint Attributes;
        internal System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle file, int informationClass, ref byte information, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle file, int informationClass, ref uint information, uint length);

    [DllImport("kernel32.dll", EntryPoint = "GetFinalPathNameByHandleW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint length, uint flags);
}
