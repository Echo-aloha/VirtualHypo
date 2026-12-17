# Extract the terminal Adapter conditions. No host services, VM, IPC or Gate calls.
$ErrorActionPreference='Stop'
$s=Get-Content linux/image/A1C/Adapter/dev-adapter.ps1.in -Raw
$i=$s.IndexOf('  while(!$pending.Wait(1000)){')
$j=$s.IndexOf('  $pending.GetAwaiter().GetResult()',$i)
if($i -lt 0 -or $j -lt $i){throw 'section'}
$check=$s.Substring($i,$j-$i).Replace('exit 0','return').Replace('Test-Path','Test-Fixture').Replace('[Diagnostics.Stopwatch]::StartNew()','@{ElapsedMilliseconds=8000}')
if($check -match '\.exe|Get-VM|Start-|Set-|Remove-|::Open'){throw 'unisolated'}
$step=[scriptblock]::Create($check)
function Need($ok,$why){if(!$ok){throw $why}}
function FixedRegistration { @{State=$service;ExitCode=$exitCode} }
function InventoryD { @{State=$vm} }
function Record($x){$trace.result=$x}
function DemandGrant {}
function Test-Fixture($name){$name -ceq $flag}
function NowMs { $trace.n+=1000;$trace.n }
function LinuxTurn($action){$trace.calls++;Need ($action -ceq 'off') 'unexpected';if($mode -ceq 'stop'){'OK'}else{'FENCED'}}
$root='lab';$active='active';$powerPending='pending'
foreach($case in 'stop-marker','running','vm-on','unclean','active','pending','request','early','busy','sealed-stop'){
 $pending=[pscustomobject]@{IsCompleted=($case -eq 'request');Ticks=0;Until=$(if($case -eq 'early'){8}else{12})}
 $pending|Add-Member ScriptMethod Wait {param($ms) $this.Ticks++;$this.Ticks -gt $this.Until}
 $trace=@{calls=0;n=0};$pin=@{controllerEpoch=852}
 $service=if($case -eq 'running'){'Running'}else{'Stopped'}
 $exitCode=[int]($case -eq 'unclean')
 $vm=if($case -eq 'vm-on'){'Running'}else{'Off'}
 $flag=if($case -eq 'stop-marker'){'lab\stop'}else{$case}
 $mode=if($case -eq 'busy'){'busy'}else{'stop'}
 try{& $step}catch{if($case -ne 'busy' -or $_.Exception.Message -ne 'HANDOFF_RETIRE'){throw};$trace.result='FENCED'}
 if($case -eq 'sealed-stop'){Need ($trace.calls -eq 1 -and $trace.result -like 'IDLE_EXIT*') 'off'}
 elseif($case -eq 'busy'){Need ($trace.result -eq 'FENCED') 'busy'}
 else{Need (!$trace.calls) 'unexpected off'}
 "PASS $case offCalls=$($trace.calls) $($trace.result)"
}
