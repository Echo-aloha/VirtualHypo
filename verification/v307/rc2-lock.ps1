# Reuse the disposable LAB copy and extracted functions, never installed paths.
param([Parameter(Mandatory)][string]$LabBinary)
. (Join-Path $PSScriptRoot 'power-lab.ps1') -LabBinary $LabBinary
$script:attempts=0
$script:contention=0
$script:active=Join-Path $dir 'none.active'
$script:powerPending=Join-Path $dir 'none.pending'
$script:pending=@{IsCompleted=$false}
$inventory='Off'
function FixedRegistration { @{State='Stopped';ExitCode=0} }
function InventoryD { @{State='Off'} }
$env:LAB_ACTOR='linux'
Need ((LinuxTurn closing) -eq 'OK') 'linux closing'
Need ((LinuxTurn stop) -eq 'OK') 'linux stop'
$env:LAB_ACTOR='system'
$before=(Get-FileHash -LiteralPath (Join-Path $dir 'linux.vh')).Hash
$clock=[Diagnostics.Stopwatch]::StartNew()
$lock=[IO.File]::Open((Join-Path $dir 'gate.vh'),'Open','ReadWrite','None')
try {
    $out=& $labExe linux off "$($pin.controllerEpoch).$($pin.controllerInstanceId)" $pin.controllerEpoch $PID
    Need ($out -ceq 'CONTENDED' -and $LASTEXITCODE -eq 0) 'expected contention'
    Need ((Get-FileHash -LiteralPath (Join-Path $dir 'linux.vh')).Hash -ceq $before) 'write before lock'
    "PASS actual exclusive handle -> CONTENDED, no write ($($clock.ElapsedMilliseconds) ms)"
} finally {$lock.Dispose()}
# Hold the same handle until the first real attempt returns CONTENDED.
$body=(Get-Command LinuxTurn -CommandType Function).ScriptBlock.ToString()
Need ($body.Contains('$labExe') -and !$body.Contains('ProgramFiles')) 'unexpected function'
$body=$body.Replace('if($retry){','if($retry){$script:contention++;$lock.Dispose();')
$invoke=[scriptblock]::Create($body)
$lock=[IO.File]::Open((Join-Path $dir 'gate.vh'),'Open','ReadWrite','None')
try {Need ((& $invoke off) -ceq 'OK' -and $contention -eq 1) 'real off retry'}
finally {$lock.Dispose()}
Need ((& $labExe linux view - - $PID) -ceq 'OFF') 'readback'
'PASS actual LAB off retry with stopped SCM + OFF substitutes and final OFF readback'
