# Offline maintenance include. No entry point, credentials, signing or writes.
function Get-VhOwnerHoldText($Policy,[guid]$VmId,[string]$Release,[long]$NextEpoch) {
    if ($Policy.enabled -isnot [bool] -or $Policy.enabled -or $Policy.version -ne 1 -or
        $Policy.revision -cnotmatch '^[0-9a-f]{32}$' -or $VmId -eq [guid]::Empty -or
        $Release -notmatch '^[a-f0-9]{64}$' -or $NextEpoch -lt 1) { throw 'OWNER_BINDING' }
    "VH3_OWNER_OPEN $($VmId.ToString('D')) $($Release.ToLowerInvariant()) $NextEpoch $($Policy.revision)"
}

# $Expected comes from the verified domain and the protected launch record.
# $Gate is the previously authenticated busy record, including its process stamp.
function Assert-VhOwnerSession($Live,$Expected,$Gate,$Counts) {
    $t=$Live.transport
    $v=$t.guestStorage
    if ($Live.identity -cne 'OS_PIPE' -or $Live.scope -cne 'linux-dev' -or
        $Live.ownerMaintenance -ne $true -or $Live.controllerPhase -cne 'CONTROL_READY' -or
        $Live.observedPower -cne 'RUNNING' -or $Live.grantType -cne 'PERMANENT' -or
        $Live.grantRevision -ne $Expected.revision -or $Live.state -cne 'BLOCKED' -or
        $Live.currentBlock -cne 'ADMIN_PAUSED' -or $Live.grantState -cne 'PAUSED' -or
        $Live.acceptsDevelopmentJobs -ne $false -or $Live.dispatchable -ne $false -or
        $Live.occupied -ne $false -or $Live.queue -ne 0 -or $Live.idleExiting -ne $false -or
        $Live.domain.release -cne $Expected.release -or $Live.domain.permitId -cne $Expected.permitId -or
        $Live.domain.storeId -cne $Expected.storeId -or $Live.epoch -ne $Expected.epoch -or
        $Live.instanceId -cne $Expected.instanceId -or $Gate.Count -ne 9 -or
        $Gate[1] -cne 'linux' -or $Gate[4] -cne 'busy' -or
        $Gate[5] -cne "$($Live.epoch).$($Live.instanceId)" -or $Gate[6] -cne "$($Live.epoch)" -or
        $Gate[7] -cne $Expected.stamp -or $Gate[7] -cnotmatch '^[1-9]\d*\.[1-9]\d*$' -or
        $t.stage -cne 'RECOVERY' -or $t.waiting -ne $false -or $null -ne $t.blocked -or
        $t.guestBoot -cne $Expected.boot -or $t.guestAgent -cne $Expected.agent -or
        $v.sessionBoot -cne $t.guestBoot -or $v.warning -ne $false -or
        $v.sessionRows -ne 0 -or $v.incomplete -ne 0 -or $v.sealed -ne 0 -or $v.artifactBytes -ne 0 -or
        $Counts.slots -ne 0 -or $Counts.pending -ne 0 -or $Counts.unfinished -ne 0 -or
        $Counts.sessionRows -ne 0 -or $Counts.controllerEpoch -ne $Live.epoch -or
        $Counts.controllerInstanceId -cne $Live.instanceId) { throw 'OWNER_PREOPEN' }
    foreach($id in $Live.instanceId,$t.guestBoot,$t.guestAgent){
        if([guid]::ParseExact($id,'D') -eq [guid]::Empty){throw 'OWNER_IDENTITY'}
    }
}

# Read only. Rebuild both expected byte strings independently of the writer.
# Use the same closed receipt before power and immediately before SCM start.
function Assert-VhOwnerLaunch($Policy,$Closed,$Domain,$Ledger,$Gate,$HoldPath,$PausePath,$ReferenceAcl) {
    if ($Closed.phase -cne 'OWNER_HOLD' -or $Closed.held -eq $true -or $Policy.digest -cnotmatch '^[0-9A-F]{64}$' -or
        $Ledger.integrity -cne 'ok' -or $Ledger.pending -ne 0 -or $Ledger.reservations -ne 0 -or
        $Ledger.epoch -isnot [long] -or $Ledger.epoch -le 0 -or $Ledger.epoch -ne $Ledger.checkpointEpoch -or
        $Ledger.epoch -ne $Closed.startEpoch -or $Ledger.epoch -ge 9007199254740991 -or
        $Closed.ownerConfig -cne $Policy.digest -or $Closed.ownerRevision -cne $Policy.revision -or
        $Domain.release -cne $Closed.release -or $Domain.vmId -cne $Closed.linuxVm -or
        $Gate.linux -cne 'OFF' -or $Gate.windows -cne 'OFF' -or
        !$ReferenceAcl -or $ReferenceAcl.Length -lt 8) { throw 'OWNER_LAUNCH_STATE' }
    $expected=Get-VhOwnerHoldText $Policy $Closed.linuxVm $Closed.release ($Ledger.epoch+1)
    $utf8=[Text.UTF8Encoding]::new($false,$true)
    foreach($p in $HoldPath,$PausePath){
        $leaf=if($p -ceq $HoldPath){'dev.gui-hold'}else{'dev.pause'}
        $text=if($p -ceq $HoldPath){$expected}else{$expected+' paused'}
        $f=Get-Item -LiteralPath $p -Force -ErrorAction Stop
        if($f -isnot [IO.FileInfo] -or $f.Name -cne $leaf -or $f.LinkType -or ($f.Attributes -band 1024) -or
           $f.Length -ne $utf8.GetByteCount($text) -or (Get-Acl -LiteralPath $p).Sddl -cne $ReferenceAcl -or
           $utf8.GetString([IO.File]::ReadAllBytes($p)) -cne $text){throw 'OWNER_MARKER_BYTES'}
    }
    if ($HoldPath -ieq $PausePath -or (Split-Path $HoldPath) -ine (Split-Path $PausePath) -or
        (Test-Path -LiteralPath (Join-Path (Split-Path $PausePath) 'dev.open.json'))) { throw 'OWNER_MARKER_CONFLICT' }
}
