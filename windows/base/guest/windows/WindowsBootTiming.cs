#nullable enable
using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace VirtualHypo.Windows;

internal sealed class WindowsBootTiming
{
    internal sealed record Sample(int Stage, long Milliseconds,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Count = null);
    internal sealed record Snapshot(Guid EnvironmentId, Guid BootId, Sample[] Phases);
    internal const string FirstMarker = "VH3_BOOT_SCRIPT_START";
    internal const string PhasePrefix = "VH3_BOOT_PHASE ";

    private readonly List<Sample> phases = new();
    private static string PathName => Path.Combine(Path.GetDirectoryName(WindowsColdBoot.Evidence)!, "boot-timing.json");
    private long scmAt;

    internal void EnterScm(long processEntry)
    {
        scmAt = Stopwatch.GetTimestamp();
        Add(1, (long)Stopwatch.GetElapsedTime(processEntry, scmAt).TotalMilliseconds);
    }
    internal void CompleteScm() => AddElapsed(3, scmAt);
    internal void AddElapsed(int stage, long start) => Add(stage, (long)Stopwatch.GetElapsedTime(start).TotalMilliseconds);
    internal void RecordPowerShellProcess() => Add(2, 0, 1);
    private void Add(int stage, long ms, int? count = null)
    {
        lock (phases)
        {
            if (ms is >= 0 and <= 600000 && phases.Count < 24 && !phases.Exists(value => value.Stage == stage))
                phases.Add(new Sample(stage, ms, count));
        }
    }

    internal async Task ReadScript(StreamReader reader, long start)
    {
        while (await reader.ReadLineAsync() is { } line)
        {
            if (line == FirstMarker)
            {
                AddElapsed(4, start);
                continue;
            }
            if (!line.StartsWith(PhasePrefix, StringComparison.Ordinal) || line.Length > 45) continue;
            var text = line.AsSpan(PhasePrefix.Length);
            int space = text.IndexOf(' ');
            if (space > 0 && int.TryParse(text[..space], out int stage) && stage is >= 10 and <= 21 &&
                long.TryParse(text[(space + 1)..], out long ms)) Add(stage, ms);
        }
    }

    internal void Publish(Guid environmentId, Guid bootId)
    {
        string file = PathName;
        string pending = file + "." + Guid.NewGuid().ToString("N") + ".partial";
        try
        {
            if ((File.GetAttributes(Path.GetDirectoryName(file)!) & FileAttributes.ReparsePoint) != 0) return;
            if (File.Exists(file) && (File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) return;
            Sample[] captured;
            lock (phases) captured = phases.ToArray();
            using (var stream = new FileStream(pending, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                JsonSerializer.Serialize(stream, new Snapshot(environmentId, bootId, captured));
            File.Move(pending, file, overwrite: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        finally
        {
            try { File.Delete(pending); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
    }

    internal static Sample[]? Read(Guid environmentId, Guid bootId)
    {
        try
        {
            string file = PathName;
            var item = new FileInfo(file);
            if (!item.Exists || item.Length is <= 0 or > 4096 || (item.Attributes & FileAttributes.ReparsePoint) != 0) return null;
            using var stream = item.OpenRead();
            var data = JsonSerializer.Deserialize<Snapshot>(stream);
            return data?.EnvironmentId == environmentId && data.BootId == bootId &&
                Valid(data.Phases, maximumStage: 23) ? data.Phases : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return null; }
    }

    internal static string? Encode(Sample[]? samples)
    {
        if (!Valid(samples, maximumStage: 25)) return null;
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(samples);
        return bytes.Length <= 1024 ? Convert.ToBase64String(bytes) : null;
    }

    internal static Sample[]? Decode(string? encoded)
    {
        if (encoded is not {Length: > 0 and <= 1368}) return null;
        try
        {
            var bytes = Convert.FromBase64String(encoded);
            if (bytes.Length > 1024 || Convert.ToBase64String(bytes) != encoded) return null;
            var samples = JsonSerializer.Deserialize<Sample[]>(bytes);
            return Valid(samples, maximumStage: 25) ? samples : null;
        }
        catch (Exception error) when (error is JsonException or FormatException) { return null; }
    }

    internal static bool Valid(Sample[]? samples, int maximumStage) =>
        samples is {Length: > 0 and <= 24} &&
        samples.All(s => s is not null && s.Stage >= 1 && s.Stage <= maximumStage && s.Milliseconds is >= 0 and <= 600000 &&
            (s.Stage == 2 ? s.Count == 1 && s.Milliseconds == 0 : s.Count is null)) &&
        samples.Select(s => s.Stage).Distinct().Count() == samples.Length;
}
