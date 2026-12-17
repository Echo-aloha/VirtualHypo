# Host-only checks. No installed path, VM, Task Scheduler or real service query.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Binary)
$ErrorActionPreference='Stop'
$source=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$cases='linux/image/A1C/Adapter/dev-adapter.ps1.in','windows/image/deploy/windows-run-automatic.ps1.in',
 'windows/image/deploy/windows-g1.ps1.in','common/handoff/Provision.ps1',
 'windows/image/deploy/windows-open-session.ps1.in','windows/image/deploy/windows-harness.ps1.in'
foreach($file in $cases){
    $template=[IO.File]::ReadAllText((Join-Path $source $file))
    $synthetic=$template -replace '@@VH_DRIVE_\d+@@','D'
    $parse=$tokens=$null
    [void][System.Management.Automation.Language.Parser]::ParseInput($synthetic,[ref]$tokens,[ref]$parse)
    if($parse.Count){throw "$file $parse"}
    "PASS parse $file"
}
$fake='S-1-5-21-12345678-98765432-10101010-1001'
$acl=& (Join-Path $source 'common/handoff/Provision.ps1') -CheckOnly -Binary $Binary -Digest (Get-FileHash -LiteralPath $Binary).Hash -LinuxVmId ([guid]::NewGuid()) -WindowsVmId ([guid]::NewGuid()) -ClientSid $fake
$test=Join-Path ([IO.Path]::GetTempPath()) ('vh-clock-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -Path $test -ItemType Directory
$owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$writers=@{}
foreach($item in $acl){
    $name=$item.Name
    $file=Join-Path $test $name
    $null=New-Item -Path $file -ItemType File
    # Synthetic object keeps its current owner; test the access section only.
    $new=Get-Acl -LiteralPath $file
    $dacl='D:P(A;;FA;;;'+$owner+')'+$item.Acl.Split('D:P',[StringSplitOptions]::None)[1]
    $new.SetSecurityDescriptorSddlForm($dacl,[Security.AccessControl.AccessControlSections]::Access)
    Set-Acl -LiteralPath $file -AclObject $new
    $actual=Get-Acl -LiteralPath $file
    if(!$actual.AreAccessRulesProtected){throw 'Inherited ACL'}
    $rules=@($actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    $client=@($rules|Where-Object {$_.IdentityReference.Value -eq $fake})
    if($client.Count -ne 1 -or ([int]$client[0].FileSystemRights -band 0x0d0116)){throw 'client write access'}
    $writers[$name]=@($rules|Where-Object {$_.IdentityReference.Value -like 'S-1-5-80-*' -and ([int]$_.FileSystemRights -band 2)}|ForEach-Object {$_.IdentityReference.Value})
    "PASS synthetic DACL $name service writers $($writers[$name].Count)"
}
if($writers.gate.Count -ne 2 -or $writers.linux.Count -ne 1 -or $writers.windows.Count -ne 1 -or
    $writers.linux[0] -eq $writers.windows[0] -or $writers.linux[0] -notin $writers.gate -or
    $writers.windows[0] -notin $writers.gate -or $writers.directory.Count -or $writers.executable.Count){throw 'scope'}
'PASS ACL masks and cross-role separation; no real service impersonation'
