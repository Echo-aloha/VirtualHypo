# Private copies only. Extract status and decision code, never load a real lifecycle.
$ErrorActionPreference='Stop'
$lab=Join-Path ([IO.Path]::GetTempPath()) ('rc2-'+[guid]::NewGuid().ToString('N'))
$null=New-Item $lab -ItemType Directory
$test=Join-Path $PSScriptRoot 'rc2-status.mjs'
function Need($ok,$why){if(!$ok){throw $why}}
function Require($ok,$why){Need $ok $why}
function Observe-Lab([string]$mode){
    $v=& node --no-warnings $test $lab $mode
    Need ($LASTEXITCODE -eq 0) "status failure $mode"
    $v
}
Observe-Lab init
$report=Join-Path $lab 'last.json'
$automatic=Join-Path $lab 'win/security/automatic'
$security=Split-Path $automatic
$guard=Join-Path $automatic 'active.json'
$expected=Join-Path $lab 'fake-disk'
$runtimeLock=$runtimePolicy=$true
$vmId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
$oldAuth=@{generation=7;sessionId='1'*32;retired=$true}
$preflight=$oldAuth.Clone()
$receipt=$null
$controller='controller';$adapter='adapter'
$disk=Join-Path $automatic 'runtime.json'
$runtime=Get-Content $disk -Raw|ConvertFrom-Json
$observedPower='Off'
$inventory=$runtime.PSObject.Copy()
function Read-WindowsRuntimeState { $inventory }
function Read-WindowsRuntimeJson($path){Get-Content $path -Raw|ConvertFrom-Json -AsHashtable}
function Write-WindowsRuntimeJson($path,$value){$value|ConvertTo-Json|Set-Content -LiteralPath $path}
function Ledger($op){if($op -eq 'auto-preflight'){$oldAuth}else{$active}}
function Get-LabVM { [pscustomobject]@{State=$observedPower} }
function Get-LabDrive { @{Path=$expected} }
function Get-LabService { @{Status='Stopped'} }
function Get-LabDisk { @{DiskIdentifier=$runtime.VhdId} }
function Get-WindowsRuntimeFileId { $runtime.FileId }
function FixedRegistration { @{State='Stopped';ExitCode=0} }
function InventoryD { @{State=$observedPower} }
function Get-Section([string]$s,[string]$a,[string]$b){
    $i=$s.IndexOf($a);$j=$s.IndexOf($b,$i+1)
    Need ($i -ge 0 -and $j -gt $i) "missing section $a"
    $s.Substring($i,$j-$i)
}
function Lab-Code($s){
    $s=$s.Replace('Get-VMHardDiskDrive','Get-LabDrive').Replace('Get-VM ','Get-LabVM ').Replace('Get-Service ','Get-LabService ').Replace('Get-VHD ','Get-LabDisk ')
    $s=$s.Replace('& "$env:ProgramFiles\VirtualHypoV3-Handoff\Gate.exe"','Invoke-LabGate')
    Need ($s -notmatch 'ProgramFiles|Gate\.exe|Get-VM|Start-VM|Stop-VM|Start-Component|Start-Service|Set-Acl|Remove-Item|\.\\windows-g3') 'unisolated call'
    [scriptblock]::Create($s)
}
$auto=Get-Content windows/image/deploy/windows-run-automatic.ps1.in -Raw
$linux=Get-Content linux/image/A1C/Adapter/dev-adapter.ps1.in -Raw
$g1=Get-Content windows/image/deploy/windows-g1.ps1.in -Raw
. (Lab-Code (Get-Section $auto 'function WindowsTurn' '$case=Join-Path'))
. (Lab-Code (Get-Section $linux 'function LinuxTurn' '$logName='))
. (Lab-Code (Get-Section $auto 'function Publish(' 'function Ledger('))
$owner=Get-Content owner/Control.ps1 -Raw
$ownerCopy='function Get-VhOwnerDirectory { $PSScriptRoot }'+[Environment]::NewLine+(Get-Section $owner 'function Get-VhControl' 'function Test-VhComponentsIdle')
$stopCode=$owner.Substring($owner.IndexOf('function Test-VhComponentsIdle'))
$stopCode=$stopCode.Replace('Get-Service ','Get-LabServices ').Replace('Get-ScheduledTask ','Get-LabTasks ').Replace('Get-VM ','Get-LabVM ')
$stopCode=$stopCode -replace '(?m)^        \$node=Join-Path .*node\.exe''\r?$','        $node=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source'
Need ($stopCode -notmatch 'ProgramFiles|Get-Service |Get-ScheduledTask |Get-VM ') 'owner isolation'
function Get-LabServices {1..4|ForEach-Object {[pscustomobject]@{Status='Stopped'}}}
function Get-LabTasks {1..2|ForEach-Object {[pscustomobject]@{State='Ready'}}}
$ownerCopy+=$stopCode
Copy-Item -LiteralPath owner/Status.mjs -Destination (Join-Path $lab 'Status.mjs')
$script:site=@{windowsVm=$vmId;linuxVm=[guid]::NewGuid();windowsTask='w';linuxTask='l'
    windowsData=(Join-Path $lab 'win');linuxData=(Join-Path $lab 'lin');windowsStatus=$report}
$copy=Join-Path $lab 'control.ps1'
[IO.File]::WriteAllText($copy,$ownerCopy)
. $copy
[IO.File]::WriteAllText((Join-Path $lab 'site.json'),($script:site|ConvertTo-Json))
$cfg=Set-VhControl Initialize '' $lab @()
$cfg=Set-VhControl Enable $cfg.revision $lab @()
Need $cfg.enabled 'initial enable'
$script:events=@()
$script:attempts=0
$script:failures=0
$script:fault='CONTENDED'
function Invoke-LabGate($role,$op,$key,$binding,$client){
    $script:events+=$op
    $script:attempts++
    $global:LASTEXITCODE=0
    if($script:attempts -le $script:failures){
        if($script:fault -eq 'LOST'){$script:writes++;$global:LASTEXITCODE=1;return}
        if($script:fault -eq 'FENCED'){$global:LASTEXITCODE=2}
        return $script:fault
    }
    'OK'
}
function Reset-Lab($count,$result='CONTENDED'){
    $script:attempts=$script:writes=0;$script:events=@();$script:failures=$count;$script:fault=$result
}
$pin=@{controllerEpoch=5;controllerInstanceId=[guid]::NewGuid()}
$pending=@{IsCompleted=$false};$powerPending=Join-Path $lab 'no-power'
$active=Join-Path $lab 'no-active'
$invocation='c'*32
foreach($op in 'boot','power','off'){
    Reset-Lab 1
    Need ((LinuxTurn $op) -eq 'OK' -and $attempts -eq 2) "Linux $op"
}
$active=@{phase='READY';recoverable=$true;action='RELEASE';generation=7}
$receipt=@{SessionId=$oldAuth.sessionId}
foreach($op in 'boot','reserve','cancel','closing','off'){
    Reset-Lab 1
    Need ((WindowsTurn $op) -eq 'OK' -and $attempts -eq 2) "Windows $op"
}
'PASS both lifecycle helpers retry explicit contention'
$receipt=$null
$script:maintenanceMode=$false
$defer=Lab-Code (Get-Section $auto '    if($deferred){' '    $timing.g1CallMs')
$timeOut=Lab-Code (Get-Section $auto '    $turnEnd=' '    $turnReserved=').Replace('AddSeconds(145)','AddSeconds(-1)')
function Test-VhBusinessEnabled { (Get-VhControl).enabled }
function Confirm-Condition($ok,$message){Need $ok $message}
$power=Lab-Code (Get-Section $g1 '        $turnId=Split-Path' '    if ($runtime -and -not $PreparedStorageStart) {').Replace('AddSeconds(145)','AddSeconds(-1)').Insert(0,'if($true){')
function Run-Power([ref]$HandoffDeferred){. $power}
$reuse=$true;$PreparedStorageStart=$false
# WPF OFF observed during the capacity wait must not replace the old receipt.
$priorReport=Get-Content $report -Raw|ConvertFrom-Json -DateKind String
$original=(Get-FileHash $report).Hash
$cfg=Set-VhControl Disable $cfg.revision $lab @()
Reset-Lab 1 CAPACITY
& $timeOut
Need ((Get-FileHash $report).Hash -ceq $original) 'owner off changed status'
$cfg=Set-VhControl Enable $cfg.revision $lab @()
'PASS OFF during reservation wait, unchanged retirement, enable'
foreach($step in 'before','before','defer','defer'){
    $priorReport=Get-Content $report -Raw|ConvertFrom-Json -DateKind String
    $invocation=[guid]::NewGuid().ToString('N');$started=[DateTimeOffset]::UtcNow
    $ownsGuard=$deferred=$false
    if($step -eq 'before'){
        Reset-Lab 1 CAPACITY
        & $timeOut
    }else{
        $EvidenceRoot=Join-Path $lab $invocation
        $ownsGuard=$true
        Write-WindowsRuntimeJson $guard @{Invocation=$invocation}
        Publish 'BOOTING'
        Reset-Lab 1 CAPACITY
        Run-Power ([ref]$deferred)
        Need $deferred 'no defer'
        Reset-Lab 1
        & $defer
        Need ($attempts -eq 2) 'cancel before publish'
        Need ((Get-VhStopState) -ne 'STOPPED') 'active guard bypass'
        [IO.File]::Delete($guard)
    }
    $v=Get-Content $report -Raw|ConvertFrom-Json
    Need ($v.Phase -eq 'CAPACITY_WAIT' -and $v.Retirement.Invocation -eq ('4'*32) -and !$v.Retirement.Retirement) 'missing or chained prior'
    $cfg=Set-VhControl Disable $cfg.revision $lab @()
    $observedPower='Running'
    Need ((Get-VhStopState) -ne 'STOPPED') 'running guest bypass'
    $observedPower='Off'
    Need (!$cfg.enabled -and (Get-VhStopState) -eq 'STOPPED') "not stopped $step"
    $cfg=Set-VhControl Enable $cfg.revision $lab @()
    Need $cfg.enabled "cannot enable $step"
    "PASS capacity $step -> OFF -> STOPPED -> enabled"
}
Observe-Lab negative
$priorReport=Get-Content $report -Raw|ConvertFrom-Json -DateKind String
$original=(Get-FileHash $report).Hash
$ownsGuard=$false
foreach($mismatch in 'generation','state','disk','power'){
    $inventory=$runtime.PSObject.Copy()
    $oldAuth=$preflight.Clone()
    $observedPower='Off'
    switch($mismatch){
        generation {$oldAuth.generation++}
        state {$oldAuth.retired=$false}
        disk {$inventory.FileId='wrong'}
        power {$observedPower='Running'}
    }
    $refused=$false
    try{Publish-CapacityWait $false}catch{$refused=$_.Exception.Message -ceq 'WINDOWS_HANDOFF_CAPACITY_UNVERIFIED'}
    Need ($refused -and (Get-FileHash $report).Hash -ceq $original) "publication mismatch $mismatch"
}
$inventory=$runtime.PSObject.Copy();$oldAuth=$preflight.Clone();$observedPower='Off'
'PASS refusal before publication for changed authority, disk or VM'
'PASS owner control flow and SQLite negatives'

# Only synthetic actions. A successful admission increments the G3 spy once.
$receipt=@{SessionId=$oldAuth.sessionId}
$active=@{phase='READY';recoverable=$true;action='RELEASE';generation=7}
$turnReserved=$ownsGuard=$true
$done=$recoveryStarted=$false
$startupStage='G3_ADMISSION'
function Continue-Runtime { $script:recoveries++ }
function Stop-MaintenanceRuntime { $script:recoveries++ }
$script:recoveries=0
$admit=Get-Section $auto '    $startupStage=''G3_ADMISSION''' '    $settledMs='
$catch=Get-Section $auto '    if($done){throw}' '    if($maintenanceMode -and $ownsGuard'
$catch+=Get-Section $auto '    if(-not $maintenanceMode -and $ownsGuard' '    if($ownsGuard -and -not $runtimePolicy)'
$transition=Lab-Code ('try {'+$admit+'; $script:g3++ }catch{'+$catch+'}')
$finish=Lab-Code (Get-Section $auto '            if($turnSettled){' '            Remove-Item -LiteralPath $guard')
$turnSettled=$true
$script:g3=0
function New-LabGuard { Write-WindowsRuntimeJson $guard @{Invocation=$invocation;PersistentRuntime=$true} }
New-LabGuard
Reset-Lab 2
& $transition
Need ($g3 -eq 1 -and $recoveries -eq 0 -and $attempts -eq 3) 'temporary contention escalated'
Reset-Lab 1
& $finish
Need ($attempts -eq 2 -and $recoveries -eq 0) 'off retry'
'PASS transient closing enters G3 exactly once; final off retries'
foreach($faultMode in 'CONTENDED','FENCED','LOST'){
    foreach($block in $transition,$finish){
        New-LabGuard
        Reset-Lab 10 $faultMode
        $errorCode=''
        try{& $block}catch{$errorCode=$_.Exception.Message}
        $marker=Read-WindowsRuntimeJson $guard
        Need ($marker.HandoffFailure -ceq $errorCode -and $errorCode -cmatch '^WINDOWS_HANDOFF_' -and
            (Read-WindowsRuntimeJson $report).Phase -ceq 'BLOCKED') "failure evidence $errorCode"
        Need ($g3 -eq 1 -and !$recoveries -and 'block' -notin $events) 'unexpected recovery'
        if($faultMode -eq 'CONTENDED'){Need ($attempts -le 6 -and $attempts -gt 1) 'retry budget'}
        else {Need ($attempts -eq 1) 'uncertain write replay'}
        if($faultMode -eq 'LOST'){Need ($writes -eq 1) 'lost response'}
        $early=Lab-Code (Get-Section $auto '        if((Test-Path $guard) -and (Read-WindowsRuntimeJson $guard).HandoffFailure)' '        $runtimePolicy=Read-WindowsRuntimePolicy')
        $refused=$false
        try{& $early}catch{$refused=$_.Exception.Message -ceq 'WINDOWS_HANDOFF_PREVIOUS_UNRESOLVED'}
        Need $refused 'continued an unresolved handoff'
        "PASS $errorCode attempts=$attempts writes=$writes recovery=$recoveries"
    }
}
$script:active.recoverable=$false
New-LabGuard
Reset-Lab 1
try{& $transition}catch{Need ($_.Exception.Message -eq 'WINDOWS_HANDOFF_CLOSING_CHANGED') 'bad revalidation'}
Need ($attempts -eq 1 -and !$recoveries -and $g3 -eq 1) 'changed ledger retry'
Reset-Lab 2
$retryPower=Lab-Code (Get-Section $g1 '        $turnId=Split-Path' '    if ($runtime -and -not $PreparedStorageStart) {').Insert(0,'if($true){')
& $retryPower
Need ($attempts -eq 3 -and !$recoveries) 'power contention'
Reset-Lab 8
$stopped=$false
try{& $retryPower}catch{$stopped=$_.Exception.Message -ceq 'WINDOWS_HANDOFF_CONTENDED_POWER'}
Need ($stopped -and $attempts -eq 5) 'power deadline'
'PASS changed settlement prevents retry, G1 contention budget enforced'
