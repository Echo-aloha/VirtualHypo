# Offline release template. Stages only NEW files under the fixed, already
# isolated program directory. It never changes an existing record or service.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Binary,[Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$Digest,
      [Parameter(Mandatory)][guid]$LinuxVmId,[Parameter(Mandatory)][guid]$WindowsVmId,
      [Parameter(Mandatory)][ValidatePattern('^S-1-5-21-(?:[0-9]+-){3}[0-9]+$')][string]$ClientSid,
      [switch]$CheckOnly)
$ErrorActionPreference='Stop'
function Get-HandoffSid([string]$Role){
    $sha=[Security.Cryptography.SHA1]::Create()
    try{$raw=$sha.ComputeHash([Text.Encoding]::Unicode.GetBytes("VirtualHypoV3-A2-$Role".ToUpperInvariant()))}
    finally{$sha.Dispose()}
    'S-1-5-80-'+((0..4 | ForEach-Object {[BitConverter]::ToUInt32($raw,$_ * 4)}) -join '-')
}
function Get-HandoffAcl([string]$Name){
    $sddl="O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;$ClientSid)"
    foreach($role in 'linux','windows'){
        $access=if($Name -eq 'gate' -or $Name -eq $role){'FRFW'}else{'FRFX'}
        $sddl+="(A;;$access;;;$(Get-HandoffSid $role))"
    }
    $acl=if($Name -eq 'directory'){[Security.AccessControl.DirectorySecurity]::new()}else{[Security.AccessControl.FileSecurity]::new()}
    $acl.SetSecurityDescriptorSddlForm($sddl)
    return $acl
}
if((Get-FileHash -LiteralPath $Binary).Hash -ne $Digest){throw 'GATE_DIGEST'}
$names='directory','executable','gate','linux','windows'
if($CheckOnly){
    foreach($name in $names){[pscustomobject]@{Name=$name;Acl=(Get-HandoffAcl $name).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All)}}
    return
}
$root=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'VirtualHypoV3-Handoff'
if(Test-Path -LiteralPath $root){throw 'GATE_ALREADY_EXISTS'}
$null=New-Item -ItemType Directory -Path $root
Set-Acl -LiteralPath $root -AclObject (Get-HandoffAcl directory)
$exe=Join-Path $root 'Gate.exe'
[IO.File]::Copy($Binary,$exe,$false)
Set-Acl -LiteralPath $exe -AclObject (Get-HandoffAcl executable)
if((Get-FileHash -LiteralPath $exe).Hash -ne $Digest){throw 'GATE_READBACK'}
foreach($name in 'gate','linux','windows'){
    $file=Join-Path $root "$name.vh"
    [IO.File]::Open($file,'CreateNew','Write','None').Dispose()
    Set-Acl -LiteralPath $file -AclObject (Get-HandoffAcl $name)
}
if((& $exe linux init $LinuxVmId $WindowsVmId $PID) -cne 'OK' -or $LASTEXITCODE){throw 'HANDOFF_INIT'}
