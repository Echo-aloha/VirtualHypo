#requires -Version 7.0
#requires -RunAsAdministrator
# Use a private TEMP directory. This test never executes the lifecycle script bodies.
$ErrorActionPreference='Stop'
$deploy=Join-Path $PSScriptRoot '..\..\windows\image\deploy'
foreach($script in 'windows-runtime-state','windows-runtime-reset'){
    $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile("$deploy\$script.ps1.in",[ref]$null,[ref]$errors)
    if($errors){throw $errors[0]}
    foreach($fn in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){
        if($fn.Name -in 'Require','Read-Plain','Write-WindowsRuntimeJson','RuntimeFileId','Assert-ResetWriters',
            'Get-ResetFingerprint','Test-ResetFileDacl','Protect-ResetFile','Save-WindowsBusinessArchive','Test-ArchivedPackageEvidence'){
            . ([scriptblock]::Create($fn.Extent.Text))
        }
    }
}

$pair='(A;;FA;;;SY)(A;;FA;;;BA)'
foreach($sddl in "D:P$pair","D:PAI$pair"){
    Require (Test-ResetFileDacl ([Security.AccessControl.RawSecurityDescriptor]::new($sddl))) $sddl
}
$bad=[ordered]@{
    missingDacl='O:SY'
    unprotected="D:$pair"
    unprotectedAI="D:AI$pair"
    inheritRequested="D:PAR$pair"
    extra="D:P$pair(A;;FR;;;WD)"
    missing='D:P(A;;FA;;;SY)'
    wrongSid='D:P(A;;FA;;;SY)(A;;FA;;;WD)'
    mask='D:P(A;;FA;;;SY)(A;;FR;;;BA)'
    inherited='D:PAI(A;ID;FA;;;SY)(A;;FA;;;BA)'
    propagating='D:P(A;OI;FA;;;SY)(A;;FA;;;BA)'
    duplicate='D:P(A;;FA;;;SY)(A;;FA;;;SY)'
    deny='D:P(D;;FA;;;SY)(A;;FA;;;BA)'
    objectAce='D:P(OA;;FA;00000000-0000-0000-0000-000000000001;;SY)(A;;FA;;;BA)'
}
foreach($entry in $bad.GetEnumerator()){
    $sd=[Security.AccessControl.RawSecurityDescriptor]::new($entry.Value)
    Require (!(Test-ResetFileDacl $sd)) $entry.Key
}
$callback=[Security.AccessControl.RawSecurityDescriptor]::new("D:P$pair")
$callback.DiscretionaryAcl[0]=[Security.AccessControl.CommonAce]::new('None','AccessAllowed',2032127,
    [Security.Principal.SecurityIdentifier]::new('S-1-5-18'),$true,$null)
Require (!(Test-ResetFileDacl $callback)) 'callback'
"DESCRIPTORS PASS standard, AI, rejected $($bad.Count+1) invalid descriptors"

$parent=[IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
$base=[IO.Directory]::CreateTempSubdirectory('vh-reset-acl-').FullName
try {
    $null=Read-Plain $base
    $node=Join-Path $base 'windows'
    $caseDir=Join-Path $base 'case'
    foreach($d in "$node\state","$node\config","$node\security",$caseDir){
        $null=[IO.Directory]::CreateDirectory($d)
    }
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $sid=$identity.Value
    $acl=Get-Acl -LiteralPath "$node\state"
    $acl.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;$sid)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)",'Access')
    Set-Acl -LiteralPath "$node\state" -AclObject $acl
    $files='state\authority.sqlite','state\authority.sqlite-journal','security\business.json',
        'state\jobs.sqlite','state\project-v2.sqlite','config\service.json'
    foreach($f in $files){[IO.File]::WriteAllText("$node\$f","fixture $f")}
    $journal="$node\state\authority.sqlite-journal"
    # The fixture user stands in for a trusted non-SYSTEM, non-BA Controller owner.
    $acl=Get-Acl -LiteralPath $journal
    $acl.SetOwner($identity)
    Set-Acl -LiteralPath $journal -AclObject $acl
    Assert-ResetWriters $journal $sid
    try{Assert-ResetWriters $journal 'S-1-0-0';throw 'UNTRUSTED_OWNER'}
    catch{if($_.Exception.Message -cne 'WINDOWS_RUNTIME_ARCHIVE_ACL'){throw}}

    $rt=@{Phase='ISOLATED';VmId=[guid]::NewGuid();EnvironmentId='1'*32;SessionId='2'*32;
        FileId='0x0000000000000001';VhdId=[guid]::NewGuid().ToString();ReleaseSha256='A'*64}
    $fence=@{environmentId=$rt.EnvironmentId;sessionId=$rt.SessionId;admission='CLOSED';generation=7}
    function Invoke-FixtureArchive { Save-WindowsBusinessArchive $node $caseDir $rt $fence $sid }
    $plan="$caseDir\archive-intent.json"
    $seal="$caseDir\archive-complete.json"
    $first="$caseDir\business\authority.sqlite"
    function Confirm-PartialArchive {
        Require ((Test-Path -LiteralPath $first) -and !(Test-Path -LiteralPath $seal) -and
            !(Test-Path -LiteralPath "$node\$($files[0])")) 'PARTIAL_SET'
        foreach($f in $files[1..5]){Require (Test-Path -LiteralPath "$node\$f") 'LOST_SOURCE'}
    }
    function Confirm-Conflict {
        try{Invoke-FixtureArchive;throw 'CONFLICT_ACCEPTED'}
        catch{if($_.Exception.Message -cne 'WINDOWS_RUNTIME_RESET_BUSINESS_CONFLICT'){throw}}
        Confirm-PartialArchive
    }
    # Inject only the stop. Perform the actual ACL write and readback before throwing.
    $realProtect=${function:Protect-ResetFile}
    try{
        & {
            function Protect-ResetFile($Path){
                & $realProtect $Path
                throw 'FIRST_PROTECTED'
            }
            Invoke-FixtureArchive
        }
        throw 'INTERRUPT_MISSED'
    }catch{if($_.Exception.Message -cne 'FIRST_PROTECTED'){throw}}
    Confirm-PartialArchive
    $saved=Get-Acl -LiteralPath $first
    $actual=$saved.GetSecurityDescriptorSddlForm('Access')
    Require ($saved.AreAccessRulesProtected -and $actual -cin "D:P$pair","D:PAI$pair") 'NATIVE_READBACK'
    "NATIVE PASS Set-Acl / Get-Acl $actual"
    $original=[IO.File]::ReadAllBytes($plan)
    [IO.File]::AppendAllText($plan,' ')
    Confirm-Conflict
    [IO.File]::WriteAllBytes($plan,$original)
    $before=[IO.File]::ReadAllBytes($first)
    [IO.File]::AppendAllText($first,'!')
    Confirm-Conflict
    [IO.File]::WriteAllBytes($first,$before)
    [IO.File]::Move($journal,"$base\original")
    [IO.File]::Copy("$base\original",$journal)
    Confirm-Conflict
    [IO.File]::Move($journal,"$base\replacement")
    [IO.File]::Move("$base\original",$journal)
    $fence.generation++
    Confirm-Conflict
    $fence.generation--
    'INTERRUPT PASS 1/6, rejected intent, moved-file digest, journal FileId and generation conflicts'
    Invoke-FixtureArchive
    $pin=Get-ResetFingerprint $seal
    Invoke-FixtureArchive
    $receipt=Get-Content -LiteralPath $seal -Raw|ConvertFrom-Json
    Require ((Get-ResetFingerprint $seal) -ceq $pin -and $receipt.Count -eq 6 -and
        $receipt.IntentSha256 -ceq (Get-ResetFingerprint $plan)) 'SEAL'
    $entries=(Get-Content -LiteralPath $plan -Raw|ConvertFrom-Json).Files
    Require ($entries.Count -eq 6 -and @(Get-ChildItem "$caseDir\business" -Force).Count -eq 6) 'COUNT'
    foreach($e in $entries){
        $path="$caseDir\business\$($e.Name)"
        $saved=Get-Acl -LiteralPath $path
        $sd=[Security.AccessControl.RawSecurityDescriptor]::new($saved.GetSecurityDescriptorBinaryForm(),0)
        Require ((Test-ResetFileDacl $sd) -and (RuntimeFileId $path) -ceq $e.FileId -and
            (Get-ResetFingerprint $path) -ceq $e.Sha256) 'ARCHIVE_MISMATCH'
        if($e.Name -ceq 'authority.sqlite-journal'){Require ($sd.Owner.Value -ceq $sid) 'OWNER_CHANGED'}
    }
    'RESUME PASS 6/6, owner, ACL, FileId, digest and repeated seal verification'
}finally{
    if([IO.Directory]::GetParent($base).FullName -ine $parent -or
        (Split-Path -Leaf $base) -cnotmatch '^vh-reset-acl-[a-zA-Z0-9.]+$'){throw 'TEST_ROOT'}
    $null=Read-Plain $base
    Remove-Item -LiteralPath $base -Recurse -Force
}
