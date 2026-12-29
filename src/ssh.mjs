import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { checked, fail, psArgs, psInit, psQuote, run, shQuote } from './process.mjs'

export function sshArgs(c, vm) {
  const known = path.join(c.home, 'known_hosts').replaceAll('\\', '/')
  return ['-F', 'none', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
    '-o', 'IdentityAgent=none', '-o', 'IdentityFile=none', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no', '-o', 'GlobalKnownHostsFile=none',
    '-o', `UserKnownHostsFile="${known}"`, '-o', 'ConnectTimeout=5',
    '-i', c.sshKey, '-p', String(vm.port), '-l', vm.user, vm.host]
}

// PowerShell 5.1's ConsoleStream can stall on a Win32-OpenSSH pipe after 6144 bytes.
// Use the inherited stdin handle directly, without taking ownership of it.
const winInput = `
Add-Type -Name Native -Namespace VH -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n);'
$stdinStream=[IO.FileStream]::new([VH.Native]::GetStdHandle(-10),[IO.FileAccess]::Read,$false)
`

export function remote(vm, script, readInput = false) {
  return vm.os === 'linux' ? `bash -c ${shQuote(script)}` :
    ['powershell.exe', ...psArgs(psInit + (readInput ? winInput : '') + script)].join(' ')
}

export async function ssh(c, vm, command, { userCommand = false, ...options } = {}) {
  const args = sshArgs(c, vm)
  if (command) args.push(command)
  const r = await run('ssh.exe', args, options)
  // A user command can itself emit an SSH diagnostic and exit 255.
  if (!userCommand && r.exitCode === 255 &&
      /host key verification failed|host identification has changed|no .*host key is known/i.test(r.stderr))
    fail('SSH_KEY', '请核对独立 known_hosts 中的主机指纹。' + r.stderr)
  return r
}

export async function ready(c, vm, wait = true) {
  const end = Date.now() + (wait ? 120000 : 8000)
  for (;;) {
    const r = await ssh(c, vm, remote(vm, 'exit 0'), { timeout: Math.min(8000, Math.max(1, end - Date.now())) })
    if (!r.timedOut && r.exitCode === 0) return true
    if (!wait || Date.now() + 1000 >= end || /Permission denied|Identity file .*not accessible/i.test(r.stderr))
      fail('SSH_UNAVAILABLE', r.stderr || 'SSH readiness timed out')
    await sleep(1000)
  }
}

export function bootstrap(vm, { command, env = {}, cwd }) {
  const linux = vm.os === 'linux'
  const q = linux ? shQuote : psQuote
  const vars = Object.entries(env).map(([k, v]) => linux ?
    `export ${k}=${q(v)} || exit 1` : `[Environment]::SetEnvironmentVariable(${q(k)},${q(v)})`)
  if (cwd) vars.push(linux ? `cd -- ${q(cwd)} || exit 1` : `Set-Location -LiteralPath ${q(cwd)}`)
  const input = Buffer.from([...vars, command].join('\n'))
  // Check EOF and length before allowing even the first line to run.
  const script = linux ? `set -e
f=$(mktemp)
trap 'rm -f -- "$f"' EXIT
cat >"$f"
[[ $(wc -c <"$f") -eq ${input.length} ]] || exit 125
bash "$f" </dev/null` : `
$m = New-Object IO.MemoryStream
$stdinStream.CopyTo($m)
if ($m.Length -ne ${input.length}) {exit 125}
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($m.ToArray())))
if ($null -ne $LASTEXITCODE) {exit $LASTEXITCODE}
`
  return { command: remote(vm, script, true), input }
}

export async function execute(c, vm, args) {
  const b = bootstrap(vm, args)
  const r = await ssh(c, vm, b.command, {
    userCommand: true, input: b.input, timeout: (args.timeout ?? 120) * 1000
  })
  // Closing the local SSH session can't prove the fate of remote descendants.
  if (r.timedOut || r.exitCode === null || r.exitCode === 255) r.remoteEnd = 'unknown'
  return r
}

export async function loggedIn(c, vm) {
  const probe = vm.os === 'linux' ? `set -e
[[ -r /run/utmp || -r /var/run/utmp ]]
who
if [[ -d /run/systemd/system ]]; then
  sessions=$(loginctl list-sessions --no-legend --no-pager)
  while read -r id rest; do
    [[ -n $id && $id != "$XDG_SESSION_ID" ]] || continue
    kind=$(loginctl show-session "$id" -p Type --value)
    case "$kind" in tty|x11|wayland|mir) echo busy;; esac
  done <<<"$sessions"
fi` : `
# WMI also returns anonymous system logons on the sign-in screen. Ask Windows
# for actual console and remote users, including disconnected sessions.
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { 'unknown'; exit }
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Sessions {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Session {
    public int EnvId, State, Id;
    public string Name, Host, User, Domain, Farm;
  }
  [DllImport("wtsapi32.dll")]
  static extern bool WTSEnumerateSessionsExW(IntPtr server, ref int level, int filter, out IntPtr list, out int count);
  [DllImport("wtsapi32.dll")]
  static extern bool WTSFreeMemoryExW(int type, IntPtr list, int count);
  public static bool Busy() {
    int level = 1, count;
    IntPtr list;
    if (!WTSEnumerateSessionsExW(IntPtr.Zero, ref level, 0, out list, out count)) return true;
    try {
      for (int i = 0; i < count; i++) {
        var ptr = IntPtr.Add(list, i * Marshal.SizeOf(typeof(Session)));
        var session = (Session)Marshal.PtrToStructure(ptr, typeof(Session));
        if (!String.IsNullOrEmpty(session.User)) return true;
      }
      return count == 0;
    } finally { WTSFreeMemoryExW(2, list, count); } // WTSTypeSessionInfoLevel1
  }
}
'@
if ([Sessions]::Busy()) { 'busy' }
`
  const r = await ssh(c, vm, remote(vm, probe), { timeout: 10000 })
  return Boolean(checked(r).trim() || r.stderr)
}
