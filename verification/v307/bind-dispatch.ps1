# Isolated decisions only. No installed or complete lifecycle scripts are invoked.
param([string]$InputFile,[string]$OutputFile,[switch]$Baseline)
$ErrorActionPreference='Stop'
function Require($ok,$why){if(!$ok){throw $why}}
function Section($s,$from,$to){
    $i=$s.IndexOf($from);$j=$s.IndexOf($to,$i+1)
    Require ($i -ge 0 -and $j -gt $i) "selection $from"
    $s.Substring($i,$j-$i)
}
$src=Get-Content windows/image/deploy/windows-run-automatic.ps1.in -Raw
$resetSource=Get-Content windows/image/deploy/windows-runtime-reset.ps1.in -Raw
$dispatch=Section $src '    if($done){throw}' '    if($maintenanceMode -and $ownsGuard'
$dispatch+=Section $src '    if(-not $maintenanceMode -and $ownsGuard' '    if($ownsGuard -and -not $runtimePolicy)'
$early=Section $src '        if((Test-Path $guard) -and (Read-WindowsRuntimeJson $guard).HandoffFailure)' '        $runtimePolicy=Read-WindowsRuntimePolicy'
$first=Section $src '        $active=Ledger ''auto-observe'' $receipt.SessionId' '        if($active.phase -ceq ''READY''){break}'
$late=Section $src '        $active=Ledger ''auto-observe'' $receipt.SessionId' '            Require ($active.action -cne ''RESET'')'
$late=$late.Substring($late.LastIndexOf('        $active=Ledger '))+'}'
$recover=Section $src 'function Continue-Runtime(' '        try { [IO.File]::Delete($guard)'
$recover=$recover.Replace('$script:recoveryStarted=$true','$script:recoveryStarted=$true;$stats.continue++')
$recover=$recover.Replace('& (Join-Path $deploy ''windows-runtime-reset.ps1'')','Invoke-ResetSpy')
$recover=$recover.Replace('& (Join-Path $deploy ''windows-g3.ps1'')','Invoke-G3Spy')
$recover=$recover.Replace('Get-VM -Id','Get-SyntheticVM -Id').Replace('Get-Service -Name','Get-SyntheticService -Name')
$recover=$recover.Replace('(Get-FileHash -LiteralPath (Join-Path $deploy ''windows-release.json'')).Hash',"'fixture'")
$recover=$recover.Replace('Test-Path -LiteralPath $guard','$true')
$recover=$recover.Replace('Test-Path -LiteralPath $attemptFile','$false')+' } finally {} }'
$protect=Section $src 'function Protect-HandoffFailure(' 'function Publish-Progress('
$protect=$protect.Replace('$saved[''HandoffFailure'']=$reason','$stats.protect++;$saved[''HandoffFailure'']=$reason')
$early=$early.Replace('Test-Path $guard','$true')
$protect=$protect.Replace('(Get-FileHash -LiteralPath (Join-Path $deploy ''windows-release.json'')).Hash',"'fixture'").Replace('Get-VHD -Path','Get-LabDisk -Path').Replace('Get-VMHardDiskDrive','Get-LabDrive').Replace('Get-VM -Id','Get-SyntheticVM -Id')
function Lab($code){
    Require ($code -notmatch 'Get-VM\b|Get-Service\b|\.exe|& \(Join-Path|Remove-Item|Set-Acl|Start-VM|Stop-VM|\.ps1|::Delete|::Move') 'non-synthetic call'
    [scriptblock]::Create($code)
}
. (Lab $recover)
. (Lab $protect)
$tryGate=Lab ('try { '+$first+' } catch { '+$dispatch+' }')
$tryLate=Lab ('try { '+$late+' } catch { '+$dispatch+' }')
$oldGuard=Lab $early
function Assert-WindowsRuntimeLock {Require $runtimeLock 'lock'}
function Test-Path {throw 'unexpected file lookup'}
function Read-WindowsRuntimeJson($file){if($file -like '*g1.json'){return $caseData.proof};$guardData}
function Get-WindowsRuntimeDiskPath { 'fixture-child' }
function Get-LabDrive { @{Path='fixture-child';ControllerType='SCSI';ControllerNumber=0;ControllerLocation=0} }
function Get-LabDisk { if($caseData.scenario -eq 'disk-readback'){return @{}};@{Attached=$false;VhdType='Differencing';DiskIdentifier=$caseData.proof.ChildDiskId;ParentPath='fixture-parent'} }
function Get-WindowsRuntimeFileId { $caseData.proof.ChildFileId }
function Stop-Component { $stats.stops++ }
function Get-SyntheticVM { @{State='Off'} }
function Wait-WindowsRuntimePower($dir,$state,$session,$mode){
    Require ($mode -eq 'MAINTENANCE_STOP' -and $session -eq $state.SessionId) 'power mode'
    $stats.shutdown++
    if($caseData.scenario -eq 'stop-failed'){throw 'WINDOWS_MAINTENANCE_STOP_UNCONFIRMED'}
}
function Write-WindowsRuntimeJson($file,$body){if($file -eq $guard){$script:guardData=$body}}
function Read-WindowsRuntimeState { $caseData.disk }
function Ledger($op,$id){
    if($op -ceq 'auto-observe'){return $caseData.observed}
    if($op -ceq 'runtime-handoff'){return $caseData.handoff}
    throw "unexpected ledger op $op"
}
function WindowsTurn($op){
    $stats.extraGateCalls++
    if($op -eq 'block'){
        if($stats.initialGate -in 'conflicting','corrupt' -or $stats.case -eq 'wrong-origin'){return 'FENCED'}
        $stats.gate='blocked'
    }else{$stats.gate=$op}
    'OK'
}
function Publish($phase,$data){$stats.public=$phase;$stats.reason=$data.Reason;if($data.Power){$stats.power=$data.Power}}
function Invoke-G3Spy { $stats.g3++ }
function Invoke-ResetSpy {
    param($HeldRuntimeLock,$Reason)
    Require $HeldRuntimeLock 'reset lock'
    $stats.reset++
    # Assume prior reset checks passed except for mismatched disk identity.
    if($caseData.scenario -in 'disk','disk-readback'){return}
    $runtime=@{Phase='RESETTING';EnvironmentId=$caseData.disk.EnvironmentId}
    $timing=@{}
    & $preserve
}
function Set-WindowsRuntimePhase($item,$phase){Require ($phase -ceq 'ISOLATED') 'phase';$item.Phase=$phase;$item}
function Write-WindowsRuntimeState {}
function Save-WindowsBusinessArchive {Require ($runtime.Phase -ceq 'ISOLATED') 'isolation';$stats.archive++}
function Authority($op){Require ($op -ceq 'runtime-isolate') 'isolate';$stats.isolate++}
$fragment=Section $resetSource 'if($runtime.Phase -ceq ''RESETTING''){' 'Require ($ledger.generation'
$preserve=Lab ($fragment -replace '(?m)^    \$controllerSid=.*', '$$controllerSid="mock"')
if($src.Contains('# If this task was interrupted')){
    $fragment=Section $src '        # If this task was interrupted' '    $vm=Get-VM -Id $vmId'
    $fragment=$fragment.Replace('Test-Path -LiteralPath $guard','$true').Replace('(Get-FileHash -LiteralPath (Join-Path $deploy ''windows-release.json'')).Hash',"'fixture'")
    $resume=Lab ('if($true){'+$fragment)
}else{$resume={Continue-Runtime 'WINDOWS_RUNTIME_RESET_CONTINUE'}}
$fragment=Section $src '        $active=Ledger ''auto-observe'' $receipt.SessionId' '            $now=[DateTimeOffset]::UtcNow'
$fragment=$fragment.Substring($fragment.LastIndexOf('        $active=Ledger '))
$closing=Section $src '    $startupStage=''G3_ADMISSION''' '    $settledMs='
$release=Lab ('do{'+$fragment+'};throw "unexpected non-release"}while($false)'+[Environment]::NewLine+$closing+'Invoke-G3Spy')
$controller='mock1';$adapter='mock2';$security='fake';$automatic='fixture';$guard='active';$runtimeLock=$true;$runtimePolicy=@{DomainSha256='test'}
$budget=@{Pin='pin'};$ownsGuard=$turnReserved=$true
$done=$maintenanceMode=$false
$rows=foreach($caseData in (Get-Content $InputFile -Raw|ConvertFrom-Json -AsHashtable)){
    $script:recoveryStarted=$false
    $runtime=$caseData.disk
    $vmId=$caseData.proof.VmId
    $invocation=$caseData.token;$receipt=$caseData.proof
    $ownsGuard=$caseData.scenario -ne 'lost-restart'
    $turnReserved=$ownsGuard
    $guardData=@{Invocation=$invocation;PersistentRuntime=$true}
    if($caseData.scenario -eq 'wrong-origin'){$guardData.Invocation=$invocation='b'*32}
    if(!$ownsGuard){$invocation='c'*32}
    $startupStage='CLOSED_ADMISSION_WAIT'
    $stats=[ordered]@{case=$caseData.scenario;bind=$caseData.calls;writes=$caseData.writes;session=$caseData.session;
        admission=$caseData.admission;accepted=$caseData.accepted;action=$caseData.action;recoverable=$caseData.observed.recoverable
        retired=$caseData.handoff.retired;extraGateCalls=0;postRetirement=$caseData.postRetirement;initialGate=$caseData.record;gate=$caseData.record;g3=0;protect=0;continue=0;reset=0;archive=0;isolate=0
        reason='';public='';restart='';evidence=$false;stops=0;shutdown=0;power='UNCONFIRMED'}
    if($caseData.scenario -in 'clean-job','contended'){
        Require ($caseData.observed.action -eq 'RELEASE' -and $caseData.observed.recoverable) 'empty release'
        & $release
        Require ($stats.g3 -eq 1 -and $stats.gate -ceq 'closing' -and $stats.postRetirement -ceq 'RETIRED') 'G3'
        $stats.public='G3_SPY'
    } elseif($caseData.ready){$stats.public='READY'} else {
        try{
            if($caseData.scenario -eq 'lost-restart'){& $resume}
            elseif($caseData.releaseError){
                & (Lab ("try { throw 'Windows authority command failed: auto-release.' } catch { "+$dispatch+' }'))
            }
            elseif($caseData.scenario -eq 'lost-late'){& $tryLate}
            elseif($caseData.scenario -in 'guest','wrong-boot'){
                & (Lab ("try { throw 'WINDOWS_ADMISSION_DEADLINE' } catch { "+$dispatch+' }'))
            }else{& $tryGate}
        }catch{
            if($_.Exception.Message -cnotmatch '^WINDOWS_HANDOFF_'){throw}
        }
        if($guardData.HandoffFailure){
            try{& $oldGuard}catch{$stats.restart=$_.Exception.Message}
            $stats.evidence=$stats.restart -ceq 'WINDOWS_HANDOFF_PREVIOUS_UNRESOLVED' -and
                $guardData.HandoffFailure -ceq $stats.reason -and $caseData.observed.bindFailure.generation -eq 1 -and
                $caseData.handoff.bindFailure.sessionId -ceq $receipt.SessionId -and
                $caseData.handoff.bindFailure.bootId -ceq $receipt.Guest.BootId -and
                $caseData.handoff.bindFailure.invocation -ceq $caseData.token
        }
    }
    if($Baseline -and $stats.case -in 'lost','exit','timeout','malformed','fenced','lost-late'){
        Require ($stats.accepted -eq 0 -and $stats.continue -eq 1 -and $stats.reset -eq 1 -and !$stats.protect) 'RC.2 route'
    }
    if(!$Baseline){
        $protected=@('lost','exit','timeout','malformed','fenced','bad-token','bad-generation','corrupt','lost-late','lost-restart','stop-failed','release-race','wrong-origin','release-first')
        if($stats.case -in $protected){
            Require ($stats.bind -eq 1 -and $stats.protect -eq 1 -and $stats.evidence -and
                $stats.session -ceq 'INVALIDATED' -and $stats.admission -ceq 'CLOSED' -and $stats.accepted -eq 0 -and
                $stats.public -ceq 'BLOCKED' -and $stats.g3 -eq 0 -and !$stats.continue -and $stats.gate -ceq $stats.initialGate -and $stats.reset -eq 0 -and
                $stats.isolate -eq 0 -and $stats.archive -eq 0 -and $stats.stops -eq 2 -and $stats.shutdown -eq 1) ($stats|ConvertTo-Json)
            $expected=if($stats.case -eq 'wrong-origin'){'HANDOFF_FENCED'}else{$caseData.controllerError}
            Require ($stats.reason -ceq ('WINDOWS_'+$expected+'_BIND')) 'missing reason'
            if($stats.case -eq 'stop-failed'){Require ($stats.power -eq 'UNCONFIRMED') 'unconfirmed stop'}
            else{Require ($stats.power -eq 'Off') 'power stop'}
        }elseif($stats.case -in 'accepted','execution','pending','unknown-cleanup','upload','disk','guest','wrong-boot','stale-row','disk-readback','reset-first'){
            Require ($stats.reset -eq 1 -and !$stats.protect) "independent recovery $($stats.case)"
        }
    }
    [pscustomobject]$stats
}
$rows|ConvertTo-Json -Depth 6|Set-Content $OutputFile
$rows|Format-Table case,bind,writes,accepted,protect,continue,reset,isolate,public
