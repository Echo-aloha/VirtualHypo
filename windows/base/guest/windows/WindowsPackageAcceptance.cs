#nullable enable
using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text.Json;

namespace VirtualHypo.Windows;

internal static class WindowsPackageAcceptance
{
    internal const string InputPath="acceptance.bin", ResultPath="acceptance-result.bin";
    internal sealed record Request(WindowsPackageStream.Validation Acceptance,Guid PackageId);

    private static string Hash(byte[] data)=>Convert.ToHexStringLower(SHA256.HashData(data));
    internal static readonly WindowsProject.Descriptor Input=DescribeInput();
    private static WindowsProject.Descriptor DescribeInput()
    {
        byte[] content=new byte[1024*1024];
        Array.Fill(content,(byte)0x56);
        var header=JsonSerializer.SerializeToUtf8Bytes(new[]{new {path=InputPath,sha256=Hash(content),size=content.Length}});
        Span<byte> prefix=stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(prefix,header.Length);
        using var digest=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        digest.AppendData(prefix);
        digest.AppendData(header);
        digest.AppendData(content);
        return new WindowsProject.Descriptor(4+header.Length+content.Length,1,
            Convert.ToHexStringLower(digest.GetHashAndReset()));
    }
    internal static WindowsTaskRunner.Result Result()
    {
        byte[] content=new byte[1024*1024];
        Array.Fill(content,(byte)0x34);
        var stage=new WindowsTaskRunner.Stage("NOT_RUN",null,0);
        var output=new WindowsTaskRunner.Output("",0,false);
        return new WindowsTaskRunner.Result(stage,stage,output,output,[new(ResultPath,content,Hash(content))]);
    }
}
