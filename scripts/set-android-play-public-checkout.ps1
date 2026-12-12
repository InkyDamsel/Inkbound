#requires -Version 5.1
<#
Public Google Play checkout gate for the already verified Inkbound billing backend.
Opens or closes only the two Android checkout entrypoints. Leaves Stripe,
entitlements, verified purchases, RTDN, Android bundles and Play Console alone.

Run -Mode Open after explicit owner approval and a successful controlled Play
purchase -> canonical Premium -> cancellation/expiration on Android and web.
Run -Mode Close to stop new public purchases while retaining verified restore.
#>
[CmdletBinding()]
param(
    [ValidateSet('Open', 'Close')]
    [string]$Mode = 'Open'
)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'Use the existing Windows development checkout and Firebase login.'
}

$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location -LiteralPath $root
try {
    foreach ($tool in @('git.exe', 'firebase.cmd', 'gcloud.cmd')) {
        Get-Command $tool -ErrorAction Stop | Out-Null
    }
    $branch = (& git.exe branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0 -or $branch -ne 'release/android-native-billing-2026-12-11') {
        throw 'Wrong release branch. No Firebase changes made.'
    }
    & git.exe merge-base --is-ancestor 'e04be9bda2f1fa3f32be40b231789348f73fab82' HEAD
    if ($LASTEXITCODE -ne 0) {
        throw 'The reviewed full-width Premium buttons are not in this checkout. Pull the release branch first.'
    }
    $project = (& gcloud.cmd config get-value project 2>$null)
    if ($LASTEXITCODE -ne 0 -or "$project".Trim() -ne 'inkbound-app') {
        throw 'Current Google Cloud project must be inkbound-app. No changes made.'
    }

    $envPath = Join-Path $root 'functions\.env.inkbound-app'
    if (!(Test-Path -LiteralPath $envPath -PathType Leaf)) {
        throw 'Existing Firebase Functions environment file is missing. No changes made.'
    }
    $oldBody = [System.IO.File]::ReadAllText($envPath)
    $gatePattern = '(?m)^[ \t]*(?:export[ \t]+)?INKBOUND_PLAY_CHECKOUT_ENABLED[ \t]*=[^\r\n]*'
    $gateMatches = [regex]::Matches($oldBody, $gatePattern)
    if ($gateMatches.Count -ne 1) {
        throw 'Expected exactly one explicit public Play checkout gate. No changes made.'
    }
    $localGate = ($gateMatches[0].Value -split '=', 2)[1].Trim().ToLowerInvariant()
    if ($localGate -ne 'true' -and $localGate -ne 'false') {
        throw 'Unrecognized Play checkout gate value. No changes made.'
    }

    $testerPattern = '(?m)^[ \t]*(?:export[ \t]+)?INKBOUND_PLAY_CHECKOUT_TEST_EMAIL[ \t]*=[^\r\n]*'
    $testerMatches = [regex]::Matches($oldBody, $testerPattern)
    if ($testerMatches.Count -ne 1 -or !$testerMatches[0].Value.Contains('@')) {
        throw 'Existing license tester configuration must remain intact. No changes made.'
    }

    $functions = @('getGooglePlayCheckoutStatus', 'beginGooglePlayCheckout')
    $before = @{}
    foreach ($fn in $functions) {
        $value = & gcloud.cmd functions describe $fn --gen2 --project inkbound-app --region us-central1 '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_ENABLED)'
        if ($LASTEXITCODE -ne 0 -or @('true', 'false') -notcontains "$value".Trim().ToLowerInvariant()) {
            throw "Could not verify the live gate on $fn. No changes made."
        }
        $before[$fn] = "$value".Trim().ToLowerInvariant()
        $liveTester = & gcloud.cmd functions describe $fn --gen2 --project inkbound-app --region us-central1 '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_TEST_EMAIL)'
        $testerEmail = ($testerMatches[0].Value -split '=', 2)[1].Trim().ToLowerInvariant()
        if ($LASTEXITCODE -ne 0 -or "$liveTester".Trim().ToLowerInvariant() -ne $testerEmail) {
            throw "Existing tester gate does not match on $fn. No changes made."
        }
    }

    $target = if ($Mode -eq 'Open') { 'true' } else { 'false' }
    if ($target -eq 'true') {
        if ($localGate -ne 'false' -or ($before.Values | Where-Object { $_ -ne 'false' }).Count -gt 0) {
            throw 'Public gate must be verified closed in both functions before opening. No changes made.'
        }
    }
    if ($localGate -eq $target -and ($before.Values | Where-Object { $_ -ne $target }).Count -eq 0) {
        Write-Host "Verified: public Android Google Play checkout is already $target on both entrypoints."
        return
    }

    $newBody = [regex]::Replace($oldBody, $gatePattern, 'INKBOUND_PLAY_CHECKOUT_ENABLED=' + $target)
    [System.IO.File]::WriteAllText($envPath, $newBody, [System.Text.UTF8Encoding]::new($false))
    $targetFns = 'functions:getGooglePlayCheckoutStatus,functions:beginGooglePlayCheckout'
    try {
        & firebase.cmd deploy --project inkbound-app --non-interactive --only $targetFns
        if ($LASTEXITCODE -ne 0) {
            throw 'The targeted Firebase deployment failed.'
        }
        foreach ($fn in $functions) {
            $live = & gcloud.cmd functions describe $fn --gen2 --project inkbound-app --region us-central1 '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_ENABLED)'
            if ($LASTEXITCODE -ne 0 -or "$live".Trim().ToLowerInvariant() -ne $target) {
                throw "Could not verify $target for $fn in live Firebase."
            }
        }
    }
    catch {
        $failure = $_.Exception.Message
        if ($Mode -eq 'Open') {
            # If a partial update may have made one entrypoint public, restore
            # the original closed gate on both; never claim rollback blindly.
            [System.IO.File]::WriteAllText($envPath, $oldBody, [System.Text.UTF8Encoding]::new($false))
            & firebase.cmd deploy --project inkbound-app --non-interactive --only $targetFns
            $rollbackOk = $LASTEXITCODE -eq 0
            foreach ($fn in $functions) {
                $live = & gcloud.cmd functions describe $fn --gen2 --project inkbound-app --region us-central1 '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_ENABLED)'
                if ($LASTEXITCODE -ne 0 -or "$live".Trim().ToLowerInvariant() -ne 'false') {
                    $rollbackOk = $false
                }
            }
            if (!$rollbackOk) {
                throw "CRITICAL: public gate state could not be verified closed after failed activation. Review both functions immediately. Original error: $failure"
            }
            throw "Activation failed, and both public checkout gates were verified restored to CLOSED. Original error: $failure"
        }
        throw "Emergency closure not verified. Review both function settings immediately. Original error: $failure"
    }

    Write-Host "VERIFIED: both Android Google Play public checkout entrypoints are $target."
    Write-Host 'Only the two checkout callables were redeployed. License tester, Stripe, RTDN, reader entitlements and signed AAB were preserved.'
    if ($target -eq 'true') {
        Write-Host 'Public checkout is now OPEN. To stop NEW purchases later, use: .\scripts\set-android-play-public-checkout.ps1 -Mode Close'
    } else {
        Write-Host 'Public checkout is now CLOSED (the existing authorized tester remains permitted).'
    }
}
finally {
    Pop-Location
}
