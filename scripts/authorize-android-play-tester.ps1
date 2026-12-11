#requires -Version 5.1
<#
Authorize one verified Inkbound account for a single controlled Google Play
purchase without enabling purchases for the public. The signed Android bundle
and production track are untouched. Uses existing local Firebase/gcloud login.
#>
[CmdletBinding()]
param([string]$TesterEmail = '')

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'Use the Windows development checkout with its existing Firebase credentials.'
}
if (!$TesterEmail) {
    $TesterEmail = Read-Host 'Verified Inkbound test account email (same Google account as Play license tester)'
}
$TesterEmail = $TesterEmail.Trim().ToLowerInvariant()
if ($TesterEmail -notmatch '^[^\s@]+@[^\s@]+\.[^\s@]+$') {
    throw 'Enter one valid test account email. The public gate has not been changed.'
}

$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location -LiteralPath $root
try {
    foreach ($tool in @('git.exe', 'firebase.cmd', 'gcloud.cmd')) {
        Get-Command $tool -ErrorAction Stop | Out-Null
    }
    $branch = (& git.exe branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0 -or $branch -ne 'release/android-native-billing-2026-12-11') {
        throw 'Wrong release checkout. No cloud changes made.'
    }
    & git.exe merge-base --is-ancestor '595998eabd84b1c03fb1c44d4da50d4cc7e95309' HEAD
    if ($LASTEXITCODE -ne 0) {
        throw 'Pull the verified tester-gate revision first. No cloud changes made.'
    }
    $cloudProject = (& gcloud.cmd config get-value project 2>$null).Trim()
    if ($LASTEXITCODE -ne 0 -or $cloudProject -ne 'inkbound-app') {
        throw 'The active Google Cloud project is not inkbound-app. No cloud changes made.'
    }

    $envPath = Join-Path $root 'functions\.env.inkbound-app'
    if (!(Test-Path -LiteralPath $envPath -PathType Leaf)) {
        throw 'The existing Firebase Functions environment file is missing. No cloud changes made.'
    }
    $body = [System.IO.File]::ReadAllText($envPath)
    $gatePattern = '(?m)^[ \t]*(?:export[ \t]+)?INKBOUND_PLAY_CHECKOUT_ENABLED[ \t]*=[^\r\n]*'
    $gate = [regex]::Matches($body, $gatePattern)
    if ($gate.Count -ne 1 -or $gate[0].Value -notmatch '^\s*(?:export\s+)?INKBOUND_PLAY_CHECKOUT_ENABLED\s*=\s*false\s*$') {
        throw 'The public Google Play checkout gate must be explicitly false. No cloud changes made.'
    }
    $testPattern = '(?m)^[ \t]*(?:export[ \t]+)?INKBOUND_PLAY_CHECKOUT_TEST_EMAIL[ \t]*=[^\r\n]*'
    $matches = [regex]::Matches($body, $testPattern)
    if ($matches.Count -gt 1) {
        throw 'Duplicate Play testing configuration. No cloud changes made.'
    }
    if ($matches.Count -eq 1) {
        $body = [regex]::Replace($body, $testPattern, 'INKBOUND_PLAY_CHECKOUT_TEST_EMAIL=' + $TesterEmail)
    } else {
        if ($body.Length -gt 0 -and !$body.EndsWith("`n")) { $body += "`r`n" }
        $body += 'INKBOUND_PLAY_CHECKOUT_TEST_EMAIL=' + $TesterEmail + "`r`n"
    }
    [System.IO.File]::WriteAllText($envPath, $body, [System.Text.UTF8Encoding]::new($false))

    Write-Host 'Deploying the two tester-only checkout entrypoints. Public purchase gate remains false.'
    & firebase.cmd deploy --project inkbound-app --non-interactive --only 'functions:getGooglePlayCheckoutStatus,functions:beginGooglePlayCheckout'
    if ($LASTEXITCODE -ne 0) { throw 'The targeted deployment failed. Public checkout has not been opened.' }

    foreach ($fn in @('getGooglePlayCheckoutStatus', 'beginGooglePlayCheckout')) {
        $livePublicGate = & gcloud.cmd functions describe $fn --gen2 --project inkbound-app --region us-central1 '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_ENABLED)'
        if ($LASTEXITCODE -ne 0 -or "$livePublicGate".Trim().ToLowerInvariant() -ne 'false') {
            throw "Public checkout was not verified closed on $fn. Stop and review the release."
        }
        $liveTester = & gcloud.cmd functions describe $fn --gen2 --project inkbound-app --region us-central1 '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_TEST_EMAIL)'
        if ($LASTEXITCODE -ne 0 -or "$liveTester".Trim().ToLowerInvariant() -ne $TesterEmail) {
            throw "Tester-only setting was not verified on $fn. Stop and review the release."
        }
    }
    Write-Host 'Verified: both billing entrypoints allow one verified test account; public checkout is CLOSED.'
    Write-Host 'No Android bundle, Play production release, Stripe secret, or reader record was changed by this script.'
}
finally {
    Pop-Location
}
