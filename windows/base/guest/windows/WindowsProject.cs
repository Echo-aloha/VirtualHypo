#nullable enable
using System.Buffers.Binary;
using System.ComponentModel;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;

namespace VirtualHypo.Windows;

internal static class WindowsProject
{
    internal const int MaxInput = 8 * 1024 * 1024;
    internal const int MaxHeader = 128 * 1024;
    internal const int MaxFiles = 512;
    internal const int MaxArtifacts = 8;
    internal const int MaxOutput = 4 * 1024 * 1024;

    internal sealed record Descriptor(int Size, int Count, string Sha256);
    internal sealed record Artifact(string Path, byte[]? Bytes, string? Sha256);
    private sealed record Entry(string Path, int Offset, int Size);

    private static string Digest(ReadOnlySpan<byte> data) =>
        Convert.ToHexStringLower(SHA256.HashData(data));

    internal static void CheckContainer(Stream package,Descriptor descriptor,string entrypoint) =>
        Verify(package,descriptor,entrypoint);

    private static List<Entry> Verify(Stream package, Descriptor descriptor, string entrypoint)
    {
        if (!package.CanSeek || package.Length != descriptor.Size || package.Length is < 5 or > MaxInput + MaxHeader + 4 ||
            descriptor.Count is < 1 or > MaxFiles)
            throw new InvalidDataException("PROJECT_DIGEST");
        package.Position = 0;
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        Span<byte> prefix = stackalloc byte[4];
        package.ReadExactly(prefix);
        digest.AppendData(prefix);
        int header = BinaryPrimitives.ReadInt32BigEndian(prefix);
        if (header <= 0 || header > MaxHeader || header > package.Length - 4 ||
            package.Length - 4 - header > MaxInput)
            throw new InvalidDataException("PROJECT_HEADER");

        byte[] bytes = new byte[header];
        package.ReadExactly(bytes);
        digest.AppendData(bytes);
        using var document = JsonDocument.Parse(bytes, new JsonDocumentOptions { MaxDepth = 3 });
        var root = document.RootElement;
        if (root.ValueKind != JsonValueKind.Array || root.GetArrayLength() != descriptor.Count)
            throw new InvalidDataException("PROJECT_MANIFEST");

        var entries = new List<Entry>(descriptor.Count);
        int offset = 4 + header;
        string last = "";
        var buffer = new byte[WindowsPackageStream.Chunk];
        using var fileHash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var file in root.EnumerateArray())
        {
            if (file.ValueKind != JsonValueKind.Object || file.EnumerateObject().Count() != 3 ||
                !file.TryGetProperty("path", out var relative) || relative.ValueKind != JsonValueKind.String ||
                !file.TryGetProperty("size", out var length) || !length.TryGetInt32(out int size) ||
                !file.TryGetProperty("sha256", out var sum) || sum.ValueKind != JsonValueKind.String)
                throw new InvalidDataException("PROJECT_MANIFEST");
            string path = relative.GetString()!;
            if (string.CompareOrdinal(last, path) >= 0 || size < 0 || size > package.Length - offset)
                throw new InvalidDataException("PROJECT_FILE_DIGEST");
            ForBytes(package, size, buffer, part => { digest.AppendData(part); fileHash.AppendData(part); });
            if (Convert.ToHexStringLower(fileHash.GetHashAndReset()) != sum.GetString())
                throw new InvalidDataException("PROJECT_FILE_DIGEST");
            entries.Add(new Entry(path, offset, size));
            last = path;
            offset += size;
        }
        WorkspaceFiles.ValidatePaths(entries.Select(entry => entry.Path));
        if (offset != package.Length || !entries.Any(entry => entry.Path == entrypoint) ||
            Convert.ToHexStringLower(digest.GetHashAndReset()) != descriptor.Sha256)
            throw new InvalidDataException("PROJECT_INCOMPLETE");
        return entries;
    }

    private delegate void ReadPart(ReadOnlySpan<byte> bytes);
    private static void ForBytes(Stream package, int length, byte[] buffer, ReadPart read)
    {
        while (length != 0)
        {
            var part = buffer.AsSpan(0, Math.Min(buffer.Length, length));
            package.ReadExactly(part);
            read(part);
            length -= part.Length;
        }
    }

    internal static void Unpack(Stream package, Descriptor descriptor, string entrypoint, string workspace)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!identity.IsSystem) throw new UnauthorizedAccessException("TASK_SUPERVISOR");
        var entries = Verify(package, descriptor, entrypoint);
        // Only a fresh supervisor-owned directory on the session workspace
        // is eligible. No business token exists yet.
        WorkspaceFiles.VerifyEmptyDirectory(workspace);
        var buffer = new byte[WindowsPackageStream.Chunk];
        foreach (var entry in entries)
        {
            string target = Path.Combine(workspace, entry.Path.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            using var stream = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            package.Position = entry.Offset;
            ForBytes(package, entry.Size, buffer, stream.Write);
        }
    }

    internal static IReadOnlyList<Artifact> ReadArtifacts(string workspace, IReadOnlyList<string> declared)
    {
        if (declared.Count > MaxArtifacts) throw new InvalidDataException("ARTIFACT_LIMIT");
        WorkspaceFiles.ValidatePaths(declared);
        int remaining = MaxOutput;
        var artifacts = new List<Artifact>(declared.Count);
        foreach (string relative in declared)
        {
            try
            {
                byte[] bytes = WorkspaceFiles.Read(workspace, relative, remaining);
                remaining -= bytes.Length;
                artifacts.Add(new Artifact(relative, bytes, Digest(bytes)));
            }
            catch (Win32Exception error) when (error.NativeErrorCode is 2 or 3)
            {
                artifacts.Add(new Artifact(relative, null, null));
            }
        }
        return artifacts;
    }
}
