#requires -Version 7.5
# User-initiated, one-shot focus/launch. No caller-supplied target, command or arguments.
[CmdletBinding(PositionalBinding=$false)]
param()
$ErrorActionPreference = 'Stop'
$pwsh = 'C:\Program Files\PowerShell\7\pwsh.exe'
$panel = 'C:\Program Files\VirtualHypoV3-Owner\Panel.ps1'
$entry = 'C:\Program Files\VirtualHypoV3-Dev\A1\Controller\deploy\open-owner.ps1'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($PSCommandPath -ine $entry -or [Environment]::ProcessPath -ine $pwsh -or
    $identity.IsSystem -or [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'OWNER_LAUNCH_CONTEXT'
}
foreach ($file in $pwsh,$entry,$panel) {
    $item = Get-Item -LiteralPath $file -Force
    if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band 1024) -or ($item.Directory.Attributes -band 1024)) {
        throw 'OWNER_LAUNCH_TARGET'
    }
}
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
function Find-OwnerWindow {
    Get-Process -Name pwsh -ErrorAction SilentlyContinue |
        Where-Object { $_.SessionId -eq $session -and $_.MainWindowHandle -ne 0 -and
            $_.MainWindowTitle -ceq 'VirtualHypo · 本机控制面板' } | Select-Object -First 1
}
$guard = [Threading.Mutex]::new($false,'Local\VirtualHypo.OwnerPanel.Launch')
$taken = $false
try {
    try { $taken = $guard.WaitOne(0) } catch [Threading.AbandonedMutexException] { $taken = $true }
    if (!$taken) { 'BUSY'; return }
    $window = Find-OwnerWindow
    if ($window) {
        try {
            Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
            $element = [Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
            $pattern = $element.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
            if ($pattern.Current.WindowVisualState -eq 'Minimized') {
                $pattern.SetWindowVisualState([Windows.Automation.WindowVisualState]::Normal)
            }
            $element.SetFocus()
            'FOCUSED'
        } catch { 'EXISTS' }
        return
    }
    $start = [Diagnostics.ProcessStartInfo]::new($pwsh)
    $start.UseShellExecute = $true
    $start.Verb = 'runas'
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $start.WorkingDirectory = 'C:\Program Files\VirtualHypoV3-Owner'
    foreach ($v in '-NoLogo','-NoProfile','-STA','-WindowStyle','Hidden','-File',$panel) { $start.ArgumentList.Add($v) }
    try { $child = [Diagnostics.Process]::Start($start) }
    catch {
        if ($_.Exception.GetBaseException().NativeErrorCode -eq 1223) { 'CANCELLED'; return }
        throw
    }
    try {
        # Hold the launch guard only during startup. Never wait for the panel to close.
        for ($i=0; $i -lt 40; $i++) {
            if (Find-OwnerWindow) { 'OPENED'; return }
            if ($child.HasExited) { throw 'OWNER_PANEL_EXIT' }
            Start-Sleep -Milliseconds 200
        }
        'STARTING'
    } finally { $child.Dispose() }
} finally {
    if ($taken) { $guard.ReleaseMutex() }
    $guard.Dispose()
}
