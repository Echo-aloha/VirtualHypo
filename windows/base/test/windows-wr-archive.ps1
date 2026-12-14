param([Parameter(Mandatory)][string]$Base)
$ErrorActionPreference='Stop'
if(([IO.Directory]::GetParent($Base).FullName -ine [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())) -or
    (Split-Path -Leaf $Base) -cnotmatch '^wr-[a-zA-Z0-9]{6}$'){throw 'TEST_ROOT'}
foreach($script in 'windows-runtime-state','windows-runtime-reset','windows-run-automatic'){
    $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot "..\deploy\$script.ps1"),[ref]$null,[ref]$errors)
    if($errors){throw $errors[0]}
    foreach($fn in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$true)){
        if($fn.Name -in 'Require','Read-Plain','Test-ArchivedPackageEvidence','Write-WindowsRuntimeJson',
            'RuntimeFileId','Assert-ResetWriters','Get-ResetFingerprint','Save-WindowsBusinessArchive','Get-WindowsRecoveryPhase'){
            . ([scriptblock]::Create($fn.Extent.Text))
        }
    }
}
# Simulate interruption at the ACL boundary. Do not grant any privileged ACL in a guest test.
function Protect-ResetFile($Path){
    if($script:interrupt -and (Split-Path -Leaf $Path) -like $script:interrupt){$script:interrupt=$null;throw 'INTERRUPT'}
}
$rt=Get-Content -Raw -LiteralPath (Join-Path $Base 'rt.json')|ConvertFrom-Json
$fence=@{environmentId=$rt.EnvironmentId;admission='CLOSED';sessionId=$rt.SessionId;generation=83}
$node=Join-Path $Base 'windows'
$caseDir=Join-Path $Base 'case'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$stateDir=Join-Path $node 'state'
# Only tighten the synthetic fixture. Never apply a service ACL to a host path.
$acl=Get-Acl -LiteralPath $stateDir
$acl.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;$sid)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)",'Access')
Set-Acl -LiteralPath $stateDir -AclObject $acl
function Archive {Save-WindowsBusinessArchive $node $caseDir $rt $fence $sid}
function Denied($code){
    try{Archive;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne $code){throw}}
}
if((Get-WindowsRecoveryPhase 'WINDOWS_RUNTIME_ARCHIVE_BUSY' $true 2) -cne 'RECOVERY_PENDING' -or
   (Get-WindowsRecoveryPhase 'WINDOWS_RUNTIME_ARCHIVE_BUSY' $true 3) -cne 'BLOCKED' -or
   (Get-WindowsRecoveryPhase 'WINDOWS_RUNTIME_ARCHIVE_BUSY' $false 1) -cne 'BLOCKED'){throw 'BOUNDS'}
$bad=Join-Path $node 'state\unexpected'
[IO.File]::WriteAllText($bad,'unexpected')
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_STORAGE'
[IO.File]::Move($bad,(Join-Path $Base 'unexpected'))
$journal=Join-Path $node 'state\authority.sqlite-journal'
$audit=(Get-ChildItem -LiteralPath $stateDir -Filter '*.jsonl').FullName
$original=[IO.File]::ReadAllBytes($audit)
[IO.File]::WriteAllText($audit,'{}')
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_STORAGE'
[IO.File]::WriteAllBytes($audit,$original)
$aliasPath=Join-Path $node 'state\alias'
$null=New-Item -ItemType Junction -Path $aliasPath -Target $caseDir
try{Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_CONFLICT'}finally{[IO.Directory]::Delete($aliasPath)}
$orphan=Join-Path $node 'state\project-v2.sqlite-journal'
[IO.File]::WriteAllText($orphan,'orphan')
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_STORAGE'
[IO.File]::Move($orphan,(Join-Path $Base 'orphan'))
$lock=[IO.File]::Open($journal,'Open','Read','None')
try{
    try{Archive;throw 'LOCK_ACCEPTED'}catch [IO.IOException]{if(($_.Exception.HResult -band 65535) -ne 32){throw}}
}finally{$lock.Dispose()}
if(Test-Path -LiteralPath (Join-Path $caseDir 'archive-intent.json')){throw 'EARLY_INTENT'}
try{Assert-ResetWriters $audit 'S-1-0-0';throw 'UNTRUSTED_OWNER'}catch{if($_.Exception.Message -ne 'WINDOWS_RUNTIME_ARCHIVE_ACL'){throw}}
$script:interrupt='authority.sqlite'
Denied 'INTERRUPT'
if(!(Test-Path -LiteralPath (Join-Path $caseDir 'business\authority.sqlite')) -or !(Test-Path -LiteralPath $journal)){throw 'PARTIAL_SET'}
$fence.generation++
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_CONFLICT'
$fence.generation--
$rt.SessionId='b'*32
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_CONFLICT'
$rt.SessionId=$fence.sessionId
$copy=Join-Path $Base 'original-journal'
[IO.File]::Move($journal,$copy)
[IO.File]::Copy($copy,$journal)
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_CONFLICT'
[IO.File]::Move($journal,(Join-Path $Base 'replaced'))
[IO.File]::Move($copy,$journal)
[IO.File]::AppendAllText($audit,'{}')
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_STORAGE'
[IO.File]::WriteAllBytes($audit,$original)
$script:interrupt='package-acceptance-*'
Denied 'INTERRUPT'
if(Test-Path -LiteralPath $audit){throw 'AUDIT_NOT_MOVED'}
Archive
Archive
$duplicate=Join-Path $node 'state\jobs.sqlite'
[IO.File]::WriteAllText($duplicate,'duplicate')
Denied 'WINDOWS_RUNTIME_RESET_BUSINESS_CONFLICT'
[IO.File]::Move($duplicate,(Join-Path $Base 'duplicate'))
Archive
'ARCHIVE_RESUME_PASS'
