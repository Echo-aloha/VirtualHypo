# Isolated parameter regression. Extract the two functions without loading either lifecycle.
$ErrorActionPreference='Stop'
function Require($ok,$reason){if(!$ok){throw $reason}}
function Get-FixtureVm([guid]$Id){
 $trace.queries++
 if($scenario -eq 'throw'){throw 'unavailable'}
 if($scenario -eq 'missing'){return}
 $obj=[pscustomobject]@{Id=$Id;State='Off'}
 if($scenario -eq 'wrong'){$obj.Id=[guid]::NewGuid()}
 if($scenario -eq 'many'){$obj}
 if($scenario -eq 'running' -and $trace.queries -eq 2){$obj.State='Running'}
 $obj
}
function FixtureGate($role,$op,$token,$binding){
 $script:LASTEXITCODE=0
 $trace.gate++
 if($trace.gate -eq 1){return "RECHECK:$($expected[0]):$($expected[1]):$boot"}
 Require ($binding -ceq $boot -and $trace.queries -eq 2) 'proof'
 if($scenario -eq 'refused'){return 'FENCED'}
 $trace.commits++
 'OK'
}
$boot='a'*32+'.'+'b'*32
$pin=@{controllerEpoch=5;controllerInstanceId=[guid]::NewGuid()}
$invocation='c'*32
foreach($side in 'linux','windows'){
 $linux=$side -ceq 'linux'
 $file=if($linux){'linux/image/A1C/Adapter/dev-adapter.ps1.in'}else{'windows/image/deploy/windows-run-automatic.ps1.in'}
 $s=Get-Content $file -Raw
 $i=$s.IndexOf("function $($side)Turn(",[StringComparison]::OrdinalIgnoreCase)
 $j=$s.IndexOf($(if($linux){'$logName='}else{'$case=Join-Path'}),$i)
 Require ($i -ge 0 -and $j -gt $i) 'section'
 $fn=$s.Substring($i,$j-$i).Replace('Get-VM ','Get-FixtureVm ').Replace('& "$env:ProgramFiles\VirtualHypoV3-Handoff\Gate.exe"','FixtureGate')
 Require ($fn -notmatch 'Get-VM|\.exe|Start-VM|Stop-VM') 'isolation'
 . ([scriptblock]::Create($fn))
 foreach($scenario in 'good','same','empty','wrong','many','missing','running','throw','other-local','refused'){
  $expected=@([guid]::NewGuid(),[guid]::NewGuid())
  $vmId=$expected[[int](!$linux)]
  if($scenario -eq 'same'){$expected=@($vmId,$vmId)}
  if($scenario -eq 'empty'){$expected[[int]$linux]=[guid]::Empty}
  if($scenario -eq 'other-local'){$vmId=[guid]::NewGuid()}
  $trace=@{gate=0;queries=0;commits=0}
  $ok=$false
  try{$ok=(& ($side+'Turn') boot) -ceq 'OK'}catch{$failure=$_.Exception.Message}
  Require ($ok -eq ($scenario -eq 'good') -and $trace.commits -eq [int]$ok -and
   $trace.gate -eq $(if($scenario -in 'good','refused'){2}else{1})) "$side $scenario $failure"
  "PASS $side $scenario queries=$($trace.queries) accepted=$($trace.commits)"
 }
}
