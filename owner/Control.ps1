# Shared by the installed owner panel and the one-time setup.
function Get-VhOwnerDirectory {
    $expected=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'VirtualHypoV3-Owner'
    if ($PSScriptRoot -ine $expected) { throw '请从受保护的安装目录启动控制面板。' }
    $user=[Security.Principal.WindowsIdentity]::GetCurrent()
    $principal=[Security.Principal.WindowsPrincipal]::new($user)
    if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '需要所有者提升权限。' }
    $pin=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'VirtualHypoV3-A2-R1\windows\config\client.sid'
    if ([IO.File]::ReadAllText($pin).Trim() -cne $user.User.Value) { throw '当前用户不是已登记的所有者。' }
    $item=Get-Item -LiteralPath $expected -Force
    if ($item.Attributes -band 1024) { throw '控制目录不允许重定向。' }
    $acl=Get-Acl -LiteralPath $expected
    $trusted='S-1-5-18','S-1-5-32-544'
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw '控制目录所有权异常。' }
    foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($ace.AccessControlType -eq 'Allow' -and $ace.IdentityReference.Value -notin $trusted -and
            ([int]$ace.FileSystemRights -band 0xD0156)) { throw '控制目录存在非受信写入权限。' }
    }
    return $expected
}
function Get-VhControl {
    $file=Join-Path $PSScriptRoot 'control.json'
    $item=Get-Item -LiteralPath $file -Force -ErrorAction Stop
    if ($item.LinkType -or ($item.Attributes -band 1024) -or $item.Length -gt 16384) { throw '控制文件异常。' }
    $p=[IO.File]::ReadAllText($file) | ConvertFrom-Json -AsHashtable -DateKind String -ErrorAction Stop
    if ($p.version -ne 1 -or $p.revision -cnotmatch '^[0-9a-f]{32}$' -or
        $p.enabled -isnot [bool] -or $p.exclude -isnot [array] -or $p.root -isnot [string]) { throw '控制配置无效。' }
    return $p
}
function ConvertTo-VhArea([string]$Root,[string[]]$Exclude) {
    if ($Root -notmatch '^[A-Za-z]:[\\/]' -or $Root.Substring(3) -match ':' -or
        $Root.Split([char[]]'\/') -match '[. ]$') { throw '请选择本地绝对目录。' }
    $path=[IO.Path]::GetFullPath($Root).TrimEnd('\')
    if ($path.Length -le 2 -or ([IO.DriveInfo]::new($path.Substring(0,3))).DriveType -ne 'Fixed') {
        throw '不可使用整盘、网络或可移动卷。'
    }
    for ($d=[IO.DirectoryInfo]::new($path);$d;$d=$d.Parent) {
        if (!$d.Exists -or ($d.Attributes -band 1024) -or $d.Name -match '^\.|^(private-evidence|credentials?|secrets?|tokens?|auth|passwords?)(\.|$)') {
            throw '目录不存在、属于敏感路径或包含重解析点。'
        }
    }
    foreach ($special in 'ProgramFiles','ProgramFilesX86','CommonApplicationData','Windows') {
        $protected=[Environment]::GetFolderPath($special)
        if ($protected -and ($path -ieq $protected -or $path.StartsWith($protected+'\',[StringComparison]::OrdinalIgnoreCase))) {
            throw '不能授权系统或受保护安装目录。'
        }
    }
    $rules=[Collections.Generic.List[string]]::new()
    foreach ($line in $Exclude) {
        $name=$line.Trim().Replace('\','/')
        if (!$name) { continue }
        if ($name.Length -gt 512 -or $name -match '[<>:"|?*\x00-\x1f]' -or
            @($name.Split('/') | Where-Object { !$_ -or $_ -match '[. ]$' }).Count) {
            throw '排除项应为开发目录下的相对路径，每行一个，不支持通配符。'
        }
        if ($name -notin $rules) { $rules.Add($name) }
    }
    if ($rules.Count -gt 64) { throw '最多支持 64 个排除项。' }
    return @{root=$path;exclude=$rules.ToArray()}
}
function Set-VhControl {
    param([ValidateSet('Initialize','Disable','Enable','Save')][string]$Action,
          [string]$Revision,[string]$Root,[string[]]$Exclude)
    $dir=Get-VhOwnerDirectory
    $file=Join-Path $dir 'control.json'
    # Serialize only the atomic owner edit, using the existing site descriptor.
    # A second panel must not reapply an obsolete enabled snapshot.
    $edit=[IO.File]::Open((Join-Path $dir 'site.json'),'Open','ReadWrite','Read')
    try {
        if ($Action -eq 'Initialize') {
            if ([IO.File]::Exists($file)) { throw '已初始化。' }
            $area=ConvertTo-VhArea $Root $Exclude
            $p=[ordered]@{version=1;enabled=$false;root=$area.root;exclude=$area.exclude}
        } else {
            $p=Get-VhControl
            if ($Action -ne 'Disable' -and $Revision -cne $p.revision) { throw '配置已更新，请重新读取。' }
            switch ($Action) {
                Disable { $p.enabled=$false }
                Enable {
                    if ($p.enabled -or (Get-VhStopState) -cne 'STOPPED') { throw '尚未确认安全停止，请检查清场与恢复状态。' }
                    $null=ConvertTo-VhArea $p.root $p.exclude
                    $p.enabled=$true
                }
                Save {
                    $area=ConvertTo-VhArea $Root $Exclude
                    $p.root=$area.root
                    $p.exclude=$area.exclude
                }
            }
        }
        $p['revision']=[guid]::NewGuid().ToString('N')
        $bytes=[Text.Encoding]::UTF8.GetBytes(($p|ConvertTo-Json -Depth 4 -Compress))
        if ($bytes.Length -gt 16384) { throw '配置超出 16 KiB。' }
        $temp=Join-Path $dir ($p.revision+'.partial')
        $writer=[IO.File]::Open($temp,'CreateNew','Write','None')
        try { $writer.Write($bytes);$writer.Flush($true) } finally { $writer.Dispose() }
        try {
            if ($Action -eq 'Initialize') { [IO.File]::Move($temp,$file) }
            else { [IO.File]::Replace($temp,$file,[System.Management.Automation.Language.NullString]::Value) }
        } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
        $actual=Get-VhControl
        if ($actual.revision -cne $p.revision -or $actual.enabled -ne $p.enabled) { throw '保存后回读不一致。' }
        return $actual
    } finally { $edit.Dispose() }
}

function Test-VhComponentsIdle {
    $services=@(Get-Service -Name 'VirtualHypoV3-A2-Linux','VirtualHypoV3-A2-Windows','VirtualHypoV3-Windows03-Controller','VirtualHypoV3-Windows03-Adapter' -ErrorAction Stop)
    if ($services.Count -ne 4) { throw '缺少服务。' }
    if (@($services|Where-Object Status -ne 'Stopped').Count) { return $false }
    $tasks=@(Get-ScheduledTask -TaskPath '\' -TaskName $script:site.windowsTask,$script:site.linuxTask -ErrorAction Stop)
    if ($tasks.Count -ne 2) { throw '缺少生命周期任务。' }
    if (@($tasks|Where-Object State -notin 'Ready','Disabled').Count) { return $false }
    return $true
}
function Get-VhStopState {
    try {
        $idle=Test-VhComponentsIdle
        $node=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'VirtualHypoV3-Windows03\Controller\build\node.exe'
        $psi=[Diagnostics.ProcessStartInfo]::new($node)
        $psi.UseShellExecute=$false
        $psi.CreateNoWindow=$true
        $psi.WorkingDirectory=$PSScriptRoot
        $psi.Environment.Clear()
        $psi.Environment['SystemRoot']=[Environment]::GetFolderPath('Windows')
        $psi.RedirectStandardOutput=$true
        foreach ($arg in '--no-warnings',(Join-Path $PSScriptRoot 'Status.mjs'),$(if($idle){'offline'}else{'progress'})) {
            $psi.ArgumentList.Add($arg)
        }
        $reader=[Diagnostics.Process]::Start($psi)
        try {
            if (!$reader.WaitForExit(4000) -or $reader.ExitCode -ne 0) { return 'UNVERIFIED' }
            $result=$reader.StandardOutput.ReadToEnd().Trim()
        } finally { $reader.Dispose() }
        if ($result -notin 'CANCELLING','DRAINING','STOPPED','RECOVERY_REQUIRED') { return 'UNVERIFIED' }
        if ($result -eq 'STOPPED') {
            if (!$idle) { return 'UNVERIFIED' }
            $nodes=@(foreach ($id in $script:site.windowsVm,$script:site.linuxVm) { Get-VM -Id ([guid]$id) -ErrorAction Stop })
            if ($nodes.Count -ne 2 -or @($nodes|Where-Object State -ne 'Off').Count -or !(Test-VhComponentsIdle)) {
                return 'RECOVERY_REQUIRED'
            }
        }
        return $result
    } catch { return 'UNVERIFIED' }
}
