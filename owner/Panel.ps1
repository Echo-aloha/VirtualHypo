#requires -Version 7.5
#requires -RunAsAdministrator
[CmdletBinding(DefaultParameterSetName='Panel')]
param([Parameter(Mandatory,ParameterSetName='Setup')][string]$InitialRoot)
$ErrorActionPreference='Stop'
if ($PSScriptRoot -ine (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'VirtualHypoV3-Owner')) { throw '只允许从正式安装位置运行。' }
. "$PSScriptRoot\Control.ps1"
$dir=Get-VhOwnerDirectory
$script:site=Get-Content "$dir\site.json" -Raw|ConvertFrom-Json
if ($PSCmdlet.ParameterSetName -eq 'Setup') {
    Set-VhControl -Action Initialize -Root $InitialRoot
    return
}
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw '请用 pwsh -STA 启动。' }
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.Windows.Forms
$window=[Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText("$dir\Panel.xaml"))
$ui=@{}
foreach ($name in 'Master','MasterLabel','Badge','Dot','StatePill','TitleText','Hint','Confirm','CancelOff','ConfirmOff',
    'PathBox','Browse','CopyPath','Rules','Save','Refresh','Saved','SyncPill','Feedback','Editor','ListMode','TextMode',
    'Rows','ListScroll','Empty','ListView','NewRule','Placeholder','AddRule','CountText') {
    $ui[$name]=$window.FindName($name)
}
$labels=@{
    ENABLED=@('业务已启用','允许按需唤醒节点。开关状态不代表节点在线。')
    DISABLED=@('准入已关闭','已拒绝新业务，正在核实任务和会话状态。')
    CANCELLING=@('正在取消任务','已拒绝新业务，等待任务确认取消及进程退出。')
    DRAINING=@('正在清场与回收','等待清场回执、会话结算和节点自然停机。')
    STOPPED=@('已完全停止','已核实双节点关机、服务停止和任务结算。启用前请确认捕获范围。')
    RECOVERY_REQUIRED=@('需要可信恢复','准入保持关闭。请检查异常会话、维护保持和清场证据。')
    UNVERIFIED=@('停止状态未核实','准入保持关闭。证据不可用，请重新读取或进行可信恢复。')
    READ_ERROR=@('无法读取配置','当前开关和停机状态未确认，请检查受保护配置。')
}
$script:current=$null
$script:state='READ_ERROR'
$script:loading=$false
$script:conflict=$false
$script:readFailed=$false

function Set-VhFeedback([string]$Message,[bool]$ErrorState=$false) {
    $ui.Feedback.Text=$Message
    $ui.Feedback.Foreground=if($ErrorState){'#AC2A40'}else{'#365E65'}
}
function Set-VhBadge([string]$Text,[string]$Background,[string]$Foreground) {
    $ui.Saved.Text=$Text
    $ui.SyncPill.Background=$Background
    $ui.Saved.Foreground=$Foreground
}
function Test-VhDirty {
    return $null -ne $script:current -and ($ui.PathBox.Text -cne $script:current.root -or
        $ui.Rules.Text -cne ($script:current.exclude -join [Environment]::NewLine) -or $ui.NewRule.Text.Trim().Length -gt 0)
}
function Update-VhActions {
    $dirty=Test-VhDirty
    $usable=!$script:readFailed -and !$script:conflict
    $ui.Save.IsEnabled=$usable -and $dirty
    $ui.Master.IsEnabled=!$script:readFailed -and ($script:state -eq 'ENABLED' -or
        ($script:state -eq 'STOPPED' -and !$dirty -and $usable))
    $ui.CopyPath.IsEnabled=$ui.PathBox.Text.Length -gt 0
}
function Hide-VhConfirmation {
    $ui.Confirm.Visibility='Collapsed'
    $ui.Master.Visibility='Visible'
}
function Show-VhStatus([string]$State) {
    if(!$labels.ContainsKey($State)){ $State='UNVERIFIED' }
    if($State -ne $script:state){Hide-VhConfirmation}
    $script:state=$State
    $on=$State -eq 'ENABLED'
    $ui.TitleText.Text=$labels[$State][0]
    $ui.Hint.Text=$labels[$State][1]
    $ui.Badge.Text=if($on){'ON'}elseif($State -eq 'READ_ERROR'){'—'}else{'OFF'}
    $ui.Badge.Foreground=$ui.Dot.Fill=if($on){'#65F0CC'}else{'#FFD199'}
    $ui.StatePill.Background=if($on){'#14534F'}else{'#49463E'}
    $ui.MasterLabel.Text=if($on){'关闭并取消任务'}else{'启用业务'}
    $ui.Master.Background=if($on){'#CA3048'}else{'#05786D'}
    Update-VhActions
}
function Get-VhLines {
    foreach($line in ($ui.Rules.Text -split '\r?\n')){
        if($line.Trim()){ $line.Trim() }
    }
}
function Update-VhRows {
    $items=[string[]]@(Get-VhLines)
    $ui.CountText.Text="$($items.Count) 项"
    $ui.Empty.Visibility=if($items.Count){'Collapsed'}else{'Visible'}
    if($ui.ListMode.IsChecked){ $ui.Rows.ItemsSource=$items }
}
function Update-VhDraft {
    if($script:loading){return}
    Update-VhActions
    if($script:readFailed -or $script:conflict){return}
    if(Test-VhDirty){
        Set-VhBadge '未保存' '#FFF1D5' '#8E510B'
        Set-VhFeedback '有未保存的修改。保存后用于下一次捕获。'
    }else{
        Set-VhBadge '已同步' '#DCF6EC' '#04674F'
        Set-VhFeedback '配置与已读取的内容一致。'
    }
}
function Show-VhReadError {
    $script:readFailed=$true
    Hide-VhConfirmation
    Show-VhStatus 'READ_ERROR'
    Set-VhBadge '读取失败' '#FFE4E7' '#A6243B'
    Set-VhFeedback '请检查 control.json 的格式和访问权限，然后重新读取。' $true
}
function Read-VhForm {
    try { $p=Get-VhControl }
    catch { Show-VhReadError; return }
    $script:loading=$true
    try {
        $script:current=$p
        $script:readFailed=$script:conflict=$false
        Hide-VhConfirmation
        $ui.PathBox.Text=$p.root
        $ui.Rules.Text=$p.exclude -join [Environment]::NewLine
        $ui.NewRule.Clear()
        Update-VhRows
    } finally { $script:loading=$false }
    Show-VhStatus $(if($p.enabled){'ENABLED'}else{'DISABLED'})
    Update-VhDraft
    Set-VhFeedback '已读取当前配置。修改范围无需重启客户端。'
}
function Update-VhObservation {
    try { $latest=Get-VhControl }
    catch { Show-VhReadError; return }
    $changed=$latest.revision -cne $script:current.revision
    if($changed -or $script:readFailed){
        if(!(Test-VhDirty)){Read-VhForm;return}
        Hide-VhConfirmation
        $script:readFailed=$false
        $script:conflict=$changed
        if($changed){
            Set-VhBadge '配置已变更' '#FFF1D5' '#8E510B'
            Set-VhFeedback '外部配置有更新。草稿已保留，请核对后重新读取。' $true
        }else{Update-VhDraft}
    }
    if($latest.enabled){Show-VhStatus 'ENABLED'}
    else{
        try{Show-VhStatus (Get-VhStopState)}catch{Show-VhStatus 'UNVERIFIED'}
    }
}
function Add-VhRule {
    $value=$ui.NewRule.Text.Trim()
    if(!$value){return}
    $items=@(Get-VhLines)+@($value)
    $rules=(ConvertTo-VhArea $ui.PathBox.Text $items).exclude
    $ui.Rules.Text=$rules -join [Environment]::NewLine
    $ui.NewRule.Clear()
    $ui.ListScroll.ScrollToEnd()
}
function Confirm-VhEmptyScope {
    if($script:current.exclude.Count){return $true}
    $message="默认开发目录为 $($script:current.root)，尚未添加额外排除项。`n请先核对审计、发行、备份和交付资料。确认启用业务？"
    return [Windows.MessageBox]::Show($window,$message,'确认捕获范围','YesNo','Warning','No') -eq 'Yes'
}
function Request-VhDiscard {
    if(!(Test-VhDirty)){return $true}
    return [Windows.MessageBox]::Show($window,'放弃尚未保存的目录和排除项修改？','VirtualHypo',
        'YesNo','Question','No') -eq 'Yes'
}
function Invoke-VhMaster([string]$Action) {
    Hide-VhConfirmation
    try {
        $keepDraft=Test-VhDirty
        $p=Set-VhControl -Action $Action -Revision $script:current.revision
        # Disabling must not save or discard unrelated edits.
        if($keepDraft -and ($p.root -cne $script:current.root -or
            ($p.exclude -join "`n") -cne ($script:current.exclude -join "`n"))){
            Update-VhObservation
            return
        }
        $script:current=$p
        Show-VhStatus $(if($p.enabled){'ENABLED'}else{'DISABLED'})
        Update-VhDraft
    }catch{
        $reason=$_.Exception.Message
        Update-VhObservation
        Set-VhFeedback $reason $true
    }
}
$ui.PathBox.Add_TextChanged({Update-VhDraft})
$ui.Rules.Add_TextChanged({Update-VhRows;Update-VhDraft})
$ui.NewRule.Add_TextChanged({
    $ui.Placeholder.Visibility=if($ui.NewRule.Text.Length){'Collapsed'}else{'Visible'}
    $ui.AddRule.IsEnabled=$ui.NewRule.Text.Trim().Length -gt 0
    Update-VhDraft
})
$ui.AddRule.IsEnabled=$false
$ui.AddRule.Add_Click({
    try{Add-VhRule;$null=$ui.NewRule.Focus()}catch{Set-VhFeedback $_.Exception.Message $true}
})
$ui.NewRule.Add_KeyDown({
    if($_.Key -eq 'Return'){
        $_.Handled=$true
        try{Add-VhRule}catch{Set-VhFeedback $_.Exception.Message $true}
    }
})
$ui.Rows.AddHandler([Windows.Controls.Button]::ClickEvent,[Windows.RoutedEventHandler]{
    param($sender,$eventArgs)
    $button=$eventArgs.OriginalSource
    if($button -is [Windows.Controls.Button]){
        $ui.Rules.Text=(@(Get-VhLines) -cne $button.Tag) -join [Environment]::NewLine
    }
})
$ui.TextMode.Add_Checked({
    try{Add-VhRule}catch{
        $ui.ListMode.IsChecked=$true
        Set-VhFeedback $_.Exception.Message $true
        return
    }
    $ui.ListView.Visibility='Collapsed'
    $ui.Rules.Visibility='Visible'
    $null=$ui.Rules.Focus()
})
$ui.ListMode.Add_Checked({
    $ui.Rules.Visibility='Collapsed'
    $ui.ListView.Visibility='Visible'
    Update-VhRows
})
function Copy-VhPath([string]$Text) { [Windows.Clipboard]::SetText($Text) }
$ui.CopyPath.Add_Click({
    try {
        Copy-VhPath $ui.PathBox.Text
        Set-VhFeedback '路径已复制。'
    }catch{Set-VhFeedback '剪贴板暂不可用，请重试。' $true}
})
function Select-VhDirectory {
    $pick=[Windows.Forms.FolderBrowserDialog]::new()
    try {
        $pick.Description='选择默认开发目录'
        $pick.UseDescriptionForTitle=$true
        if($pick.ShowDialog() -eq [Windows.Forms.DialogResult]::OK){return $pick.SelectedPath}
    }finally{$pick.Dispose()}
}
$ui.Browse.Add_Click({
    try{
        $choice=Select-VhDirectory
        if($choice){$ui.PathBox.Text=$choice}
    }catch{Set-VhFeedback $_.Exception.Message $true}
})
$ui.Refresh.Add_Click({if(Request-VhDiscard){Read-VhForm}})
$window.Add_Closing({if(!(Request-VhDiscard)){$_.Cancel=$true}})
$ui.Master.Add_Click({
    if(!$ui.Master.IsEnabled){return}
    if($script:state -eq 'ENABLED'){
        $ui.Master.Visibility='Hidden'
        $ui.Confirm.Visibility='Visible'
        $null=$ui.CancelOff.Focus()
    }elseif($script:state -eq 'STOPPED' -and (Confirm-VhEmptyScope)){
        Invoke-VhMaster 'Enable'
    }
})
$ui.CancelOff.Add_Click({Hide-VhConfirmation;$null=$ui.Master.Focus()})
$window.Add_PreviewKeyDown({
    if($_.Key -eq 'Escape' -and $ui.Confirm.Visibility -eq 'Visible'){
        Hide-VhConfirmation
        $null=$ui.Master.Focus()
        $_.Handled=$true
    }
})
$ui.ConfirmOff.Add_Click({
    if($ui.Confirm.Visibility -eq 'Visible' -and $script:state -eq 'ENABLED'){Invoke-VhMaster 'Disable'}
})
$ui.Save.Add_Click({
    if(!$ui.Save.IsEnabled){return}
    try{
        Add-VhRule
        $saved=Set-VhControl -Action Save -Revision $script:current.revision -Root $ui.PathBox.Text -Exclude @((Get-VhLines))
        Read-VhForm
        if(!$script:readFailed -and $script:current.revision -ceq $saved.revision){
            Set-VhBadge '保存成功' '#DCF6EC' '#04674F'
            Set-VhFeedback '配置已回读，下一次捕获使用新范围。'
        }
    }catch{
        $reason=$_.Exception.Message
        Update-VhObservation
        if(!$script:readFailed -and !$script:conflict){Set-VhBadge '保存失败' '#FFE4E7' '#A6243B'}
        Set-VhFeedback $reason $true
    }
})
$timer=[Windows.Threading.DispatcherTimer]::new()
$timer.Interval=[TimeSpan]::FromSeconds(2)
$timer.Add_Tick({Update-VhObservation})
Read-VhForm
$timer.Start()
try { $null=$window.ShowDialog() } finally { $timer.Stop() }
