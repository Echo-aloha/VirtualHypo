import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { powershell } from '../src/process.mjs'
import { fixture } from './fixture.mjs'

async function captureScripts(t) {
  const { home, cfg } = await fixture(t)
  // Capture the generated script from an unmodified module copy before running it with local stubs.
  await copyFile('src/hyperv.mjs', home + '/hyperv.mjs')
  await writeFile(home + '/process.mjs', `
    export { psQuote } from './src/process.mjs'
    export const powershell = JSON.stringify
  `)
  const { hyperv } = await import(pathToFileURL(home + '/hyperv.mjs'))
  return { hyperv, cfg }
}

test('PowerShell 5.1: production Saved start, state re-read and CIM BootId with local processes', async t => {
  const { hyperv, cfg } = await captureScripts(t)
  const script = await hyperv(cfg.vms.windows, 'start', { expected: 'Saved' })
  const result = JSON.parse(await powershell(String.raw`
$power = 'Saved'
$worker = $PID
$change = [datetime]::UtcNow
function Get-VM($Id) { [pscustomobject]@{ State=$power } }
function Start-VM($VM, $Confirm) {
  if ($VM.State -ne 'Saved' -or $Confirm) { throw 'Unexpected Start-VM call' }
  $script:power = 'Running'
}
function Get-CimInstance($ClassName, $Namespace, $Filter, $Property) {
  if ($ClassName -eq 'Msvm_ComputerSystem') {
    return @{ ProcessID=$worker; TimeOfLastStateChange=$change }
  }
  if ($ClassName -ne 'Win32_Process') { throw 'Unexpected CIM class' }
  if ($missing) { return @{ ProcessId=$worker; CreationDate=$null } }
  CimCmdlets\Get-CimInstance -ClassName Win32_Process -Filter $Filter -Property $Property
}
$start = . {
${script}
} | ConvertFrom-Json
function ExpectedId {
  $p = CimCmdlets\Get-CimInstance Win32_Process -Filter "ProcessId=$worker" -Property CreationDate
  "$worker/$($p.CreationDate.ToFileTimeUtc())/$($change.ToFileTimeUtc())"
}
$own = $start.boot -ceq (ExpectedId)
$service = Get-Process -Name services -ErrorAction SilentlyContinue | Select-Object -First 1
$difference = $false
if ($service -and !$service.StartTime) {
  $worker = $service.Id
  $probe = CimCmdlets\Get-CimInstance Win32_Process -Filter "ProcessId=$worker" -Property CreationDate
  if ($probe.CreationDate) {
    $difference = $true
    if ((BootId) -cne (ExpectedId)) { throw 'Service identity mismatch' }
  }
}
$worker = $PID
$missing = $true
if (BootId) { throw 'Missing creation date was accepted' }
$missing = $false
$change = $null
if (BootId) { throw 'Missing state time was accepted' }
$change = [datetime]::UtcNow
$worker = 0
if (BootId) { throw 'Invalid PID was accepted' }
@{
  version=$PSVersionTable.PSVersion.ToString()
  elevated=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  power=$start.power; own=$own; difference=$difference
} | ConvertTo-Json -Compress
`))
  assert.equal(result.power, 'Running')
  assert.equal(result.own, true)
  t.diagnostic(`PowerShell ${result.version}, elevated=${result.elevated}, services.exe StartTime unavailable and CIM BootId verified=${result.difference}`)
})

test('PowerShell 5.1: delete only a leaf still present in a successful VM snapshot listing', async t => {
  const { hyperv, cfg } = await captureScripts(t)
  const id = '11111111-1111-4111-8111-111111111111'
  const script = await hyperv(cfg.vms.linux, 'delete', { id, name: 'Test [1]' })
  const results = JSON.parse(await powershell(String.raw`
function Get-VM($Id) { [pscustomobject]@{ Id=$Id; State='Off' } }
function Get-VMSnapshot($Id, $VM, $ChildOf) {
  if ($ChildOf) { Write-Error 'ObjectNotFound: no matching child' }
  if ($Id -eq $original.Id) { return $original }
  if ($VM.Id -ne $original.VMId) { throw 'Wrong VM' }
  if ($case -eq 'missing') { return }
  $listed
  if ($case -eq 'child') { [pscustomobject]@{ Id=[guid]::NewGuid(); ParentSnapshotId=$original.Id } }
  if ($case -eq 'failure') { Write-Error 'Incomplete listing' }
}
function Remove-VMSnapshot($VMSnapshot, $Confirm) {
  $script:deleted += $VMSnapshot
}
$original = [pscustomobject]@{ Id=[guid]'${id}'; VMId=[guid]'${cfg.vms.linux.vmId}'; Name='Test [1]' }
$messages = @{}
foreach ($case in 'leaf','child','missing','renamed','replaced','otherVM','failure') {
  $listed = $original.PSObject.Copy()
  if ($case -eq 'renamed') { $listed.Name='test [1]' }
  if ($case -eq 'replaced') { $listed.Id=[guid]::NewGuid() }
  if ($case -eq 'otherVM') { $listed.VMId=[guid]::NewGuid() }
  $script:deleted = @()
  $message = ''
  try { $null = & {
${script}
  } } catch { $message=$_.Exception.Message }
  if ($case -eq 'leaf') {
    if ($message) { throw $message }
    if ($deleted.Count -ne 1 -or ![object]::ReferenceEquals($deleted[0], $listed)) { throw 'Wrong deletion' }
  } elseif ($deleted.Count) { throw "Unexpected deletion: $case" }
  $messages[$case] = $message
}
$messages | ConvertTo-Json -Compress
`))
  assert.deepEqual(results, {
    leaf: '', child: 'Not a leaf', missing: 'Snapshot changed', renamed: 'Snapshot changed',
    replaced: 'Snapshot changed', otherVM: 'Snapshot changed', failure: 'Incomplete listing'
  })
})
