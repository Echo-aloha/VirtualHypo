# Synthetic files only, with the real owner's byte comparison.
$ErrorActionPreference='Stop'
. "$PSScriptRoot\..\..\docs\maintenance\V307-OwnerChecks.ps1"
$lab=Join-Path ([IO.Path]::GetTempPath()) ('vh-owner-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $lab
$h=Join-Path $lab 'dev.gui-hold'
$p=Join-Path $lab 'dev.pause'
$policy=@{version=1;enabled=$false;revision='a'*32;digest='B'*64}
$closed=@{phase='OWNER_HOLD';startEpoch=853L;ownerConfig=$policy.digest;ownerRevision=$policy.revision;release='c'*64;linuxVm=[guid]::NewGuid().ToString('D')}
$domain=@{release=$closed.release;vmId=$closed.linuxVm}
$ledger=@{integrity='ok';pending=0;reservations=0;epoch=853L;checkpointEpoch=853L}
$gate=@{linux='OFF';windows='OFF'}
$tag=Get-VhOwnerHoldText $policy $domain.vmId $domain.release 854
[IO.File]::WriteAllText($h,$tag)
[IO.File]::WriteAllText($p,$tag+' paused')
$acl=(Get-Acl -LiteralPath $p).Sddl
function Test-Launch { Assert-VhOwnerLaunch $policy $closed $domain $ledger $gate $h $p $acl }
Test-Launch
'PASS normal off, exact pair, epoch + 1'
foreach($test in 'bom','newline','utf16','revision','wrong-tag','wrong-pause','epoch','ledger','vm','release','busy','reserved','enabled','acl','open'){
    $policy=$policy.Clone();$domain=$domain.Clone();$ledger=$ledger.Clone();$gate=$gate.Clone()
    $saved=@($policy.Clone(),$domain.Clone(),$ledger.Clone(),$gate.Clone(),$acl)
    switch($test){
        'bom' {[IO.File]::WriteAllText($h,$tag,[Text.Encoding]::UTF8)}
        'newline' {[IO.File]::WriteAllText($p,$tag+' paused'+[Environment]::NewLine)}
        'utf16' {[IO.File]::WriteAllText($h,$tag,[Text.Encoding]::Unicode)}
        'revision' {$policy.revision='f'*32}
        'wrong-tag' {[IO.File]::WriteAllText($h,$tag.Replace('854 ','855 '))}
        'wrong-pause' {[IO.File]::WriteAllText($p,$tag+' PAUSED')}
        'epoch' {$ledger.checkpointEpoch++}
        'ledger' {$ledger.pending=1}
        'vm' {$domain.vmId=[guid]::NewGuid().ToString()}
        'release' {$domain.release='b'*64}
        'busy' {$gate.linux='BUSY'}
        'reserved' {$ledger.reservations=1}
        'enabled' {$policy.enabled=$true}
        'acl' {$acl='S-1-5-18'}
        'open' {[IO.File]::WriteAllText((Join-Path $lab 'dev.open.json'),'fixture')}
    }
    $refused=$false
    try{Test-Launch}catch{$refused=$true}
    if(!$refused){throw "unexpected launch $test"}
    "PASS refused $test before service start"
    $policy,$domain,$ledger,$gate,$acl=$saved
    [IO.File]::WriteAllText($h,$tag)
    [IO.File]::WriteAllText($p,$tag+' paused')
}
