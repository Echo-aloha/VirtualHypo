param([switch]$Reopen)
$ErrorActionPreference='Stop'
if(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ordinary only'}
Set-Location $PSScriptRoot
if($PSScriptRoot -notlike '*\V303-Control\ui-*'){throw 'lab only'}
. "$PSScriptRoot\Control.ps1"
try { $null=Get-VhOwnerDirectory; throw 'unexpected location accepted' }
catch { if($_.Exception.Message -notlike '*安装目录*'){throw} }
# Test doubles confined to this process. Never call SCM, Hyper-V, or any installed role.
function Get-VhOwnerDirectory { $PSScriptRoot }
function Get-VhStopState { return $script:stage }
function Reject([scriptblock]$fn){
  $caught=$false
  try{ $null=& $fn }catch{ $caught=$true }
  if(!$caught){throw 'expected rejection'}
}
$area=Join-Path $PSScriptRoot 'Development'
if($Reopen){
  $p=Get-VhControl
  if ($p.enabled -ne $false -or $p.root -cne $area -or $p.exclude.Count -ne 2) {throw 'persist'}
  $script:stage='UNVERIFIED'
  Reject { Set-VhControl -Action Enable -Revision $p.revision }
  $script:stage='STOPPED'
  if(!(Set-VhControl -Action Enable -Revision $p.revision).enabled){throw 're-enable'}
  'fresh process: persisted OFF, unknown refused, recovery + explicit enable passed'
  exit
}
$null=New-Item -ItemType Directory $area
'{}'|Set-Content site.json -Encoding utf8NoBOM
$first=Set-VhControl -Action Initialize -Root $area
if($first.enabled){throw 'unsafe default'}
Reject { Set-VhControl -Action Initialize -Root $area }
foreach ($bad in '../escape','/absolute','C:\abs','wild*','bad.','a//b'){
  Reject { ConvertTo-VhArea $area @($bad) }
}
Reject { ConvertTo-VhArea ([io.path]::GetPathRoot($area)) @() }
$script:stage='RECOVERY_REQUIRED'
Reject { Set-VhControl -Action Enable -Revision $first.revision }
$script:stage='STOPPED'
$enabled=Set-VhControl -Action Enable -Revision $first.revision
if(!$enabled.enabled){throw 'enable'}
Reject { Set-VhControl -Action Save -Root $area -Revision $first.revision }
# A noninteractive WPF window with the original view and event bindings.
$dir=Get-VhOwnerDirectory
. "$PSScriptRoot\Events.ps1"
if(!$ui.Master.IsEnabled -or $ui.Badge.Text -ne 'ON'){throw 'enabled UI'}
$ui.Rules.Text="data/private`nmedia/keys`nDATA/Private"
function Click-PanelButton($button){
    $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
}
Click-PanelButton $ui.Save
if((Get-VhControl).exclude.Count -ne 2){throw ('save '+$ui.Feedback.Text)}
$grid=$window.Content
$window.Content=$null
$box=[Windows.Controls.Border]::new()
$box.Resources=$window.Resources
$box.Child=$grid
$box.Background=$window.Background
$box.SetValue([Windows.Documents.TextElement]::FontFamilyProperty,$window.FontFamily)
$box.SetValue([Windows.Documents.TextElement]::FontSizeProperty,$window.FontSize)
$box.SetValue([Windows.Documents.TextElement]::ForegroundProperty,$window.Foreground)
$box.Measure([Windows.Size]::new(710,660))
$box.Arrange([Windows.Rect]::new(0,0,710,660))
$box.UpdateLayout()
$image=[Windows.Media.Imaging.RenderTargetBitmap]::new(710,660,96,96,[Windows.Media.PixelFormats]::Pbgra32)
$image.Render($box)
$png=[Windows.Media.Imaging.PngBitmapEncoder]::new()
$png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($image))
$stream=[IO.File]::Create("$PSScriptRoot\preview.png")
try{$png.Save($stream)}finally{$stream.Dispose()}
Click-PanelButton $ui.Master
if(!(Get-VhControl).enabled -or $ui.Confirm.Visibility -ne 'Visible'){throw 'confirmation missing'}
Click-PanelButton $ui.CancelOff
if(!(Get-VhControl).enabled -or $ui.Confirm.Visibility -ne 'Collapsed'){throw 'confirmation cancel'}
Click-PanelButton $ui.Master
Click-PanelButton $ui.ConfirmOff
if((Get-VhControl).enabled -or $ui.Master.IsEnabled){throw ('disable '+$ui.Feedback.Text)}
foreach($state in 'CANCELLING','DRAINING','RECOVERY_REQUIRED','UNVERIFIED'){
  Show-VhStatus $state
  if($ui.Master.IsEnabled){throw $state}
}
Show-VhStatus 'STOPPED'
if(!$ui.Master.IsEnabled){throw 'stopped UI'}
'PASS: WPF, owner boundary, save/reload, stale revision, disable, four blocked states'
