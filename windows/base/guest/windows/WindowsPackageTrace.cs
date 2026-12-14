#nullable enable
using System.ComponentModel;
using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace VirtualHypo.Windows;

// Bounded maintenance evidence. Data bytes, credentials and exception messages are excluded.
internal sealed class WindowsPackageTrace(Guid runId)
{
    private sealed record Entry(string Stage, long Milliseconds, Guid TransferId, Guid PackageId, int? Bytes, string? ErrorType,
        int? HResult, int? NativeStatus, string? InnerType, int? InnerHResult, string? Code);
    private readonly Queue<Entry> entries = new();
    private readonly Stopwatch clock = Stopwatch.StartNew();
    internal Guid RunId { get; } = runId;

    internal void Mark(string stage, WindowsPackageStream.Ticket ticket, int? bytes = null, Exception? error = null)
    {
        int? native = (error as Win32Exception ?? error?.InnerException as Win32Exception)?.NativeErrorCode;
        string? code=error is not null && Regex.IsMatch(error.Message,@"\APACKAGE_[A-Z_]{1,48}\z")?error.Message:null;
        lock (entries)
        {
            if (entries.Count == 48) entries.Dequeue();
            entries.Enqueue(new(stage, clock.ElapsedMilliseconds, ticket.TransferId, ticket.PackageId, bytes, error?.GetType().FullName,
                error?.HResult, native, error?.InnerException?.GetType().FullName, error?.InnerException?.HResult,code));
        }
    }

    internal string Read()
    {
        lock (entries)
            return JsonSerializer.Serialize(entries);
    }

    internal static WindowsPackageTrace? For(WindowsPackageStream.Ticket ticket) =>
        ticket.Acceptance is { } acceptance ? new(acceptance.RunId) : null;
}
