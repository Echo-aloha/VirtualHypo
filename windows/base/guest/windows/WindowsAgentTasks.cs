#nullable enable
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace VirtualHypo.Windows;

internal sealed class WindowsAgentTasks
{
    private const int ChunkBytes = 65536;
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true
    };

    internal sealed record Command(Guid Generation, Guid AgentInstance, Guid Attempt, string Op, string Payload);
    private sealed record Begin(Guid TransferId, WindowsProject.Descriptor Descriptor);
    private sealed record Part(Guid TransferId, int Offset, byte[] Data);
    private sealed record Start(Guid TransferId, WindowsTaskRunner.Input Input);
    private sealed record Fetch(string Path, int Offset);
    private sealed record PackageStart(Guid PackageId, Guid TaskId, string BindingDigest, WindowsTaskRunner.Input Input);
    private sealed record PackageRequest(Guid PackageId, string? BindingDigest = null);
    private sealed record Response(string State, string Data);
    private readonly Guid generation;
    private readonly Guid bootId;
    private readonly Guid agentInstance;
    private readonly bool persistent;
    private readonly WindowsPackageRoute data;
    private readonly Task listener;
    private bool cleaned;
    private bool streamed;
    private WindowsPackageStream.Validation? validation;
    private bool validationRetired;
    private MemoryStream? spool;
    private Guid transferId;
    private WindowsProject.Descriptor? descriptor;
    private Guid attempt;
    private WindowsTaskRunner.Result? result;

    internal WindowsAgentTasks(Guid generation, Guid bootId, Guid agentInstance, bool persistent,
        WindowsPackageRoute data, Task listener)
    {
        this.generation = generation;
        this.bootId = bootId;
        this.agentInstance = agentInstance;
        this.persistent = persistent;
        this.data = data;
        this.listener = listener;
    }

    internal async Task<object> Handle(Command command, CancellationToken token)
    {
        if (command.Generation != generation || generation == Guid.Empty || command.AgentInstance != agentInstance)
            throw new InvalidDataException("WINDOWS_SESSION_BINDING");
        if(persistent && command.Op is ("begin" or "put" or "run" or "artifact"))
            throw new InvalidDataException("PACKAGE_STREAM_REQUIRED");
        switch (command.Op)
        {
            case "identity" when command.Attempt == Guid.Empty && command.Payload.Length == 0 && bootId != Guid.Empty:
                return Pack("PRESENT", new {bootId});
            case "package-arm" when persistent:
                if(listener.IsCompleted)await listener;
                var chain=Decode<WindowsPackageRoute.GuestChain>(command.Payload);
                var ticket=chain.Validate();
                if(ticket.EnvironmentId!=generation || ticket.BootId!=bootId || ticket.AgentId!=agentInstance)
                    throw new InvalidDataException("PACKAGE_AGENT_BINDING");
                if(ticket.Acceptance is { } gate)
                {
                    if(validationRetired||attempt!=Guid.Empty||command.Attempt!=gate.RunId||
                        validation is not null&&validation!=gate)
                        throw new InvalidDataException("PACKAGE_ACCEPTANCE_AGENT");
                    validation=gate;
                }
                else if(validation is not null&&!validationRetired || (ticket.Direction=="input"
                        ? command.Attempt!=Guid.Empty || attempt!=Guid.Empty && !cleaned
                        : command.Attempt!=attempt || ticket.AttemptId!=attempt || !streamed))
                    throw new InvalidDataException("PACKAGE_AGENT_BINDING");
                var allowed=await Exchange("package-arm",null,null,token,packageId:ticket.PackageId,
                    permit:chain.Supervisor, overrideAttempt:ticket.Acceptance?.RunId??
                        (ticket.Direction=="input"?ticket.TaskId:attempt),container:chain.Input);
                if(allowed.State!="ARMED")return new Response(allowed.State,"");
                var system=new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null);
                data.Arm(chain.Guest,(link,stop)=>WindowsPackageRoute.Relay(link,chain.Supervisor,
                    ct=>WindowsPackageRoute.ConnectPipe(WindowsPackageEndpoint.SupervisorPipe,system,ct),stop));
                return new Response("ARMED","");
            case "package-validation-result" or "package-validation-clear" when persistent && attempt==Guid.Empty:
                var test=Decode<WindowsPackageAcceptance.Request>(command.Payload);
                if(test.Acceptance.RunId!=command.Attempt||validation is not null&&validation!=test.Acceptance||
                    command.Op=="package-validation-result"&&(validation is null||validationRetired))
                    throw new InvalidDataException("PACKAGE_ACCEPTANCE_AGENT");
                if(command.Op=="package-validation-clear")await data.CancelAndDrain(token);
                var validationReply=await Exchange(command.Op,null,null,token,packageId:test.PackageId,
                    overrideAttempt:command.Attempt,acceptance:test.Acceptance);
                if(validationReply.State=="CLEARED")
                {
                    validation=test.Acceptance;
                    validationRetired=true;
                    return Pack("CLEARED",new {agent=data.ReadDiagnostic(test.Acceptance.RunId),supervisor=validationReply.PackageTrace});
                }
                return validationReply.Offered is null?new Response(validationReply.State,""):
                    Pack(validationReply.State,validationReply.Offered);
            case "package-cancel" when persistent:
                var cancel=Decode<PackageRequest>(command.Payload);
                data.Cancel(cancel.PackageId);
                return new Response((await Exchange("package-cancel",null,null,token,packageId:cancel.PackageId,
                    overrideAttempt:command.Attempt==Guid.Empty?cancel.PackageId:command.Attempt)).State,"");
            case "package-run" when persistent && (attempt==Guid.Empty || cleaned) && command.Attempt!=Guid.Empty:
                if(validation is not null&&!validationRetired)throw new InvalidDataException("PACKAGE_ACCEPTANCE_OPEN");
                var request=Decode<PackageStart>(command.Payload);
                if(request.PackageId==Guid.Empty || attempt==command.Attempt)
                    throw new InvalidDataException("PACKAGE_EXECUTION_REPLAY");
                attempt=command.Attempt;
                cleaned=false;
                streamed=true;
                var started=await Exchange("package-run",request.Input,null,token,packageId:request.PackageId,
                    bindingDigest:request.BindingDigest,taskId:request.TaskId);
                return new Response(started.State,"");
            case "package-result" when streamed && command.Attempt==attempt:
                var wanted=Decode<PackageRequest>(command.Payload);
                var offered=await Exchange("package-result",null,null,token,packageId:wanted.PackageId,
                    bindingDigest:wanted.BindingDigest);
                return offered.Offered is null?new Response(offered.State,""):Pack(offered.State,offered.Offered);
            case "begin" when (attempt == Guid.Empty || (persistent && cleaned)) && command.Attempt == Guid.Empty:
                var begin = Decode<Begin>(command.Payload);
                if (begin.TransferId == Guid.Empty || begin.Descriptor.Size is < 5 or > WindowsProject.MaxInput + WindowsProject.MaxHeader + 4 ||
                    begin.Descriptor.Count is < 1 or > WindowsProject.MaxFiles ||
                    begin.Descriptor.Sha256.Length != 64 || !begin.Descriptor.Sha256.All(char.IsAsciiHexDigit))
                    throw new InvalidDataException("WINDOWS_TRANSFER_BINDING");
                if (persistent && cleaned)
                {
                    if (transferId == begin.TransferId) throw new InvalidDataException("WINDOWS_TRANSFER_REPLAY");
                    attempt = Guid.Empty;
                    descriptor = null;
                    cleaned = false;
                }
                if (spool is null)
                {
                    transferId = begin.TransferId;
                    descriptor = begin.Descriptor;
                    spool = new MemoryStream(begin.Descriptor.Size);
                }
                if (transferId != begin.TransferId || descriptor != begin.Descriptor)
                    throw new InvalidDataException("WINDOWS_TRANSFER_BINDING");
                return Pack("RECEIVING", new {offset = spool.Length});
            case "put" when attempt == Guid.Empty && command.Attempt == Guid.Empty && spool is not null && descriptor is not null:
                var part = Decode<Part>(command.Payload);
                if (part.TransferId != transferId || part.Offset < 0 || part.Data.Length is < 1 or > ChunkBytes ||
                    part.Offset > descriptor.Size - part.Data.Length)
                    throw new InvalidDataException("WINDOWS_TRANSFER_BINDING");
                if (part.Offset < spool.Length)
                {
                    if (part.Offset + part.Data.Length > spool.Length ||
                        !spool.GetBuffer().AsSpan(part.Offset, part.Data.Length).SequenceEqual(part.Data))
                        throw new InvalidDataException("WINDOWS_TRANSFER_CONFLICT");
                }
                else
                {
                    if (part.Offset != spool.Length) throw new InvalidDataException("WINDOWS_TRANSFER_OFFSET");
                    spool.Write(part.Data);
                }
                return Pack("RECEIVING", new {offset = spool.Length});
            case "run" when attempt == Guid.Empty && command.Attempt != Guid.Empty && spool is not null && descriptor is not null:
                var start = Decode<Start>(command.Payload);
                if (start.TransferId != transferId || start.Input.Project != descriptor || spool.Length != descriptor.Size)
                    throw new InvalidDataException("WINDOWS_TRANSFER_BINDING");
                byte[] package = spool.ToArray();
                if (Convert.ToHexStringLower(SHA256.HashData(package)) != descriptor.Sha256)
                    throw new InvalidDataException("WINDOWS_TRANSFER_DIGEST");
                attempt = command.Attempt; // refuse another run even if a supervisor reply is lost
                streamed = false;
                spool.Dispose();
                spool = null;
                var accepted = await Exchange("run", start.Input, package, token);
                return new Response(accepted.State, "");
            case "result" when attempt != Guid.Empty && command.Attempt == attempt && command.Payload.Length == 0:
                var snapshot = await Exchange("result", null, null, token);
                if(streamed && snapshot.PackageResult is { } metadata)
                    return Pack(snapshot.State,new {snapshot.ExecutionPhase,metadata.Compile,metadata.Run,
                        metadata.Stdout,metadata.Stderr,metadata.Files});
                if (snapshot.State != "PRESENT" || snapshot.Result is null)
                    return Pack(snapshot.State, new {snapshot.Error, snapshot.ExecutionPhase});
                result = snapshot.Result;
                return Pack("PRESENT", new {snapshot.ExecutionPhase, result.Compile, result.Run, result.Stdout, result.Stderr,
                    files = result.Artifacts.Select(file => new {file.Path, file.Sha256, size = file.Bytes?.Length})});
            case "artifact" when attempt != Guid.Empty && command.Attempt == attempt && result is not null:
                var fetch = Decode<Fetch>(command.Payload);
                var file = result.Artifacts.SingleOrDefault(value => value.Path == fetch.Path);
                if (file?.Bytes is not { } bytes || fetch.Offset < 0 || fetch.Offset > bytes.Length ||
                    fetch.Offset % ChunkBytes != 0)
                    throw new InvalidDataException("WINDOWS_ARTIFACT_OFFSET");
                int count = Math.Min(ChunkBytes, bytes.Length - fetch.Offset);
                return Pack("PRESENT", new {offset = fetch.Offset, data = bytes.AsMemory(fetch.Offset, count)});
            case "cancel" when attempt != Guid.Empty && command.Attempt == attempt && command.Payload.Length == 0:
                data.Cancel(Guid.Empty);
                var cancelled = await Exchange("cancel", null, null, token);
                return new Response(cancelled.State, "");
            case "finalize" or "queryCleanup" when attempt != Guid.Empty && command.Attempt == attempt &&
                command.Payload.Length == 0:
                var cleanup = await Exchange(command.Op, null, null, token);
                if (cleanup.Receipt is not { } proof ||
                    (persistent ? proof.Removed || !proof.TaskContentsCleared || !proof.WorkVolumeRetained : !proof.Removed))
                    return cleanup.Error is null ? new Response(cleanup.State, "") : Pack(cleanup.State, new {cleanup.Error});
                result = null;
                cleaned = true;
                return Pack("PRESENT",cleanup.Receipt);
            default:
                throw new InvalidDataException("WINDOWS_TASK_VERB");
        }
    }

    private async Task<WindowsSupervisor.Reply> Exchange(string op, WindowsTaskRunner.Input? input,
        byte[]? package, CancellationToken token, Guid packageId=default, string? bindingDigest=null,
        WindowsPackageRoute.Permit? permit=null, Guid? overrideAttempt=null, WindowsPackageRoute.Project? container=null,
        Guid taskId=default,WindowsPackageStream.Validation? acceptance=null)
    {
        using var pipe = new NamedPipeClientStream(".", WindowsSupervisor.PipeName, PipeDirection.InOut,
            PipeOptions.Asynchronous, TokenImpersonationLevel.Identification);
        await pipe.ConnectAsync(3000, token);
        var target=overrideAttempt??attempt;
        await WindowsSupervisor.Write(pipe, new WindowsSupervisor.Request(generation,target,op,input,package,
            packageId,bindingDigest,permit,container,taskId,acceptance),token);
        var reply = await WindowsSupervisor.Read<WindowsSupervisor.Reply>(pipe, token);
        if (reply.Generation != generation || reply.Attempt != target)
            throw new InvalidDataException("WINDOWS_SUPERVISOR_REPLY");
        return reply;
    }

    private static T Decode<T>(string payload)
    {
        if (payload.Length > 128 * 1024)
            throw new InvalidDataException("WINDOWS_TASK_PAYLOAD");
        byte[] bytes = Convert.FromBase64String(payload);
        if (Convert.ToBase64String(bytes) != payload) throw new InvalidDataException("WINDOWS_TASK_PAYLOAD");
        return JsonSerializer.Deserialize<T>(bytes, Wire) ?? throw new InvalidDataException("WINDOWS_TASK_PAYLOAD");
    }

    private static Response Pack<T>(string state, T payload) =>
        new(state, Convert.ToBase64String(JsonSerializer.SerializeToUtf8Bytes(payload, Wire)));
}
