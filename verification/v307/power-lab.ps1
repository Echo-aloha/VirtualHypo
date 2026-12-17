# Only extracted helper functions, simulated inventory and isolated LAB binary.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$LabBinary)
$ErrorActionPreference='Stop'
$dir=Join-Path ([IO.Path]::GetTempPath()) ('vh-power-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory $dir
$labExe=Join-Path $dir 'Lab.exe'
Copy-Item -LiteralPath $LabBinary -Destination $labExe
foreach($name in 'gate','linux','windows'){$null=New-Item -ItemType File (Join-Path $dir "$name.vh")}
$env:LAB_ACTOR='system'
$env:LAB_BOOT='1'*32
$env:LAB_DISK=300GB
$env:LAB_COMMIT=18GB
$env:LAB_FREE=18GB
$lin=[guid]::NewGuid()
$win=[guid]::NewGuid()
$pin=@{controllerEpoch=41;controllerInstanceId=[guid]::NewGuid()}
$invocation=[guid]::NewGuid().ToString('N')
$inventory='Off'
$memory=0
function Need($ok,$why){if(!$ok){throw $why}}
function Get-SyntheticMachine([guid[]]$Id){
    foreach($i in $Id){
        Need ($i -eq $lin -or $i -eq $win) 'Unexpected ID'
        [pscustomobject]@{Id=$i;State=$inventory;MemoryAssigned=$memory;DynamicMemoryEnabled=$false}
    }
}
function Read-LabFunction([string]$file,[string]$name){
    $tokens=$errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $file),[ref]$tokens,[ref]$errors)
    $node=$ast.Find({param($x) $x -is [Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -ceq $name},$true)
    $code=$node.Extent.Text.Replace('"$env:ProgramFiles\VirtualHypoV3-Handoff\Gate.exe"','$labExe').Replace('Get-VM -Id','Get-SyntheticMachine -Id')
    Need ($code -and $code.Contains('$labExe') -and $code -notmatch 'Get-VM|ProgramFiles|Start-VM|Stop-VM') 'Lab isolation'
    [scriptblock]::Create($code)
}
. (Read-LabFunction 'linux/image/A1C/Adapter/dev-adapter.ps1.in' LinuxTurn)
. (Read-LabFunction 'windows/image/deploy/windows-run-automatic.ps1.in' WindowsTurn)
Need ((& $labExe linux init $lin $win $PID) -ceq 'OK') 'create'
$env:LAB_BOOT='2'*32
Need ((LinuxTurn boot) -ceq 'OK') 'reboot'
Need ((WindowsTurn reserve) -ceq 'OK') 'reserve'
$env:LAB_ACTOR='windows'
Need ((& $labExe windows bind $invocation '7.fake' $PID) -ceq 'OK') 'bind'
Need ((& $labExe windows idle $invocation '7.fake' $PID) -ceq 'OK') 'idle'
$env:LAB_ACTOR='linux'
Need ((LinuxTurn reserve) -ceq 'OK') 'linux reserve'
$env:LAB_ACTOR='system'
Need ((LinuxTurn power) -ceq 'WAIT') 'offline peer contradicts idle'
$inventory='Running'
$memory=4GB
Need ((LinuxTurn power) -ceq 'WAIT') 'allocation mismatch'
$memory=8GB
Need ((LinuxTurn power) -ceq 'OK') 'validated allocation'
Need ((WindowsTurn closing) -ceq 'OK') 'closing'
Need ((LinuxTurn power) -ceq 'WAIT') 'drain'
Need ((WindowsTurn off) -ceq 'OK') 'g3'
$env:LAB_FREE=9GB
Need ((LinuxTurn power) -ceq 'OK') 'no extra single node floor'
'PASS extracted PowerShell calls: clean reboot, authorized reservation, idle peer, allocation mismatch, closing, G3 and single fallback'
