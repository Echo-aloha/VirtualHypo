param([Parameter(Mandatory)][string]$Results)
$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\..\docs\maintenance\V307-OwnerChecks.ps1"
$r=Get-Content -LiteralPath $Results -Raw|ConvertFrom-Json -AsHashtable -DateKind String
$x=$r|Where-Object scenario -ceq 'approved'
$live=$x.before
$live.identity='OS_PIPE'
$e=@{stamp='100.12345';epoch=81;instanceId=$x.instanceId;revision=2;release=$x.domain.release;storeId=$x.domain.storeId;
    permitId=$x.domain.permitId;boot=$x.boot;agent=$x.agent}
$g=@('install','linux','boot','1','busy',"81.$($e.instanceId)",'81',$e.stamp,'file')
$q=@{slots=0;pending=0;unfinished=0;sessionRows=0;controllerEpoch=81;controllerInstanceId=$e.instanceId}
$policy=@{version=1;enabled=$false;revision=('a'*32)}
$tag=Get-VhOwnerHoldText $policy $x.domain.vmId $e.release 81
if($tag -cne "VH3_OWNER_OPEN $($x.domain.vmId) $($e.release) 81 $($policy.revision)"){throw 'BINDING'}
Assert-VhOwnerSession $live $e $g $q
$denied=0
function Reject($test) {
 try{& $test}catch{$script:denied++;return}
 throw 'incorrectly allowed'
}
foreach($bad in $r|Where-Object scenario -cne 'approved'){
 $bad.before.identity='OS_PIPE'
 Reject {Assert-VhOwnerSession $bad.before $e $g $q}
}
foreach($key in 'controllerPhase','identity','ownerMaintenance','instanceId','currentBlock','queue','epoch','grantState','occupied','acceptsDevelopmentJobs'){
 $copy=$live.Clone();$copy[$key]=$null
 Reject {Assert-VhOwnerSession $copy $e $g $q}
}
foreach($key in 'blocked','guestBoot','guestAgent'){
 $copy=$live.Clone();$copy.transport=$live.transport.Clone();$copy.transport[$key]='HANDOFF_RECONCILE'
 Reject {Assert-VhOwnerSession $copy $e $g $q}
}
$g[7]='other'
Reject {Assert-VhOwnerSession $live $e $g $q}
$policy.enabled=$true
Reject {Get-VhOwnerHoldText $policy $x.domain.vmId $e.release 81}
"PASS maintenance proof eligibility, $denied negative cases, no ticket or signer invoked"
