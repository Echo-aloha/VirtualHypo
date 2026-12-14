[CmdletBinding()]
param([Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Destination,[string]$Label='CIDATA')
$ErrorActionPreference='Stop'
if(-not ('VirtualHypoIsoWriter' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class VirtualHypoIsoWriter {
    public static void Write(object source,string path) {
        var input=(IStream)source;
        IntPtr count=Marshal.AllocHGlobal(4);
        try {
            using(var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write)) {
                byte[] buffer=new byte[65536];
                while(true) {input.Read(buffer,buffer.Length,count);int size=Marshal.ReadInt32(count);if(size==0)break;output.Write(buffer,0,size);}
            }
        } finally {Marshal.FreeHGlobal(count);}
    }
}
'@
}
$image=New-Object -ComObject IMAPI2FS.MsftFileSystemImage
$image.FileSystemsToCreate=3
$image.VolumeName=$Label
$image.Root.AddTree([IO.Path]::GetFullPath($Source),$false)
$result=$image.CreateResultImage()
[VirtualHypoIsoWriter]::Write($result.ImageStream,[IO.Path]::GetFullPath($Destination))
