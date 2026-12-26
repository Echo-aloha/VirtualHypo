import { powershell, psQuote } from './process.mjs'

// Identify the worker instance, not just the persistent VM ID or the worker PID.
const boot = `
function BootId {
  try {
    $c = Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_ComputerSystem -Filter "Name='$id'"
    [uint32]$workerId = $c.ProcessID
    if (!$workerId -or $c.TimeOfLastStateChange -isnot [datetime]) { return }
    $p = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$workerId" -Property ProcessId,CreationDate
    if ($p.ProcessId -ne $workerId -or $p.CreationDate -isnot [datetime]) { return }
    $created = $p.CreationDate.ToFileTimeUtc()
    $changed = $c.TimeOfLastStateChange.ToFileTimeUtc()
    $now = [datetime]::UtcNow.ToFileTimeUtc()
    if ($created -gt 0 -and $created -le $now -and $changed -gt 0 -and $changed -le $now) {
      return "$workerId/$created/$changed"
    }
  } catch {}
}
`

export async function hyperv(vm, action, { id, name, expected } = {}) {
  const commands = {
    status: '',
    start: `if ($v.State -notin 'Off','Saved') {throw 'Expected Off or Saved'}
${expected ? `if ($v.State -ne ${psQuote(expected)}) {throw 'Power state changed'}` : ''}
Start-VM -VM $v -Confirm:$false | Out-Null`,
    stop: `if ($v.State -ne 'Running') {throw 'Expected Running'}
${expected ? `if ((BootId) -cne ${psQuote(expected)}) {throw 'Ownership changed'}` : ''}
Stop-VM -VM $v -Confirm:$false`,
    list: `$items = @(Get-VMSnapshot -VM $v | ForEach-Object {
  @{id="$($_.Id)"; name=$_.Name; parentId="$($_.ParentSnapshotId)"}
})
ConvertTo-Json -InputObject $items -Compress
exit`,
    create: `Checkpoint-VM -VM $v -SnapshotName ${psQuote(name ?? '')} -Confirm:$false`,
    restore: `if ($v.State -ne 'Off') {throw 'Expected Off'}
Restore-VMSnapshot -VMSnapshot $s -Confirm:$false`,
    delete: `$items = @(Get-VMSnapshot -VM $v -ErrorAction Stop)
$target = @($items | Where-Object {
  $_.Id -eq $s.Id -and $_.VMId -eq $id -and $_.Name -ceq $s.Name
})
if ($target.Count -ne 1) {throw 'Snapshot changed'}
if ($items | Where-Object { $_.ParentSnapshotId -eq $s.Id }) {throw 'Not a leaf'}
Remove-VMSnapshot -VMSnapshot $target[0] -Confirm:$false`
  }
  const output = await powershell(`
$id = [guid]${psQuote(vm.vmId)}
$v = Get-VM -Id $id
${boot}
${id ? `$s = Get-VMSnapshot -Id ([guid]${psQuote(id)})
if ($s.VMId -ne $id -or $s.Name -cne ${psQuote(name)}) {throw 'Snapshot changed'}` : ''}
${commands[action]}
${action === 'status' ? '' : '$v = Get-VM -Id $id'}
$b = if ($v.State -eq 'Running') { BootId }
@{power="$($v.State)"; boot=$b} | ConvertTo-Json -Compress
`)
  return JSON.parse(output)
}
