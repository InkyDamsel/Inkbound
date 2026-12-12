#requires -Version 5.1
<#
Build Android 30.0.17 with audited reading totals, compact dashboard and full-width purchase buttons, using the
owner's existing Windows Android signing configuration. This script does NOT
deploy Firebase, change checkout gates, publish Play or touch live records.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'This signed Android release build requires the existing Windows setup.'
}

$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location -LiteralPath $root
try {
    foreach ($tool in @('git.exe', 'node.exe', 'npm.cmd')) {
        Get-Command $tool -ErrorAction Stop | Out-Null
    }
    $branch = (& git.exe branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0 -or $branch -ne 'release/android-native-billing-2026-12-11') {
        throw 'Wrong release branch. No build started.'
    }
    & git.exe merge-base --is-ancestor 'd0ed00e99954497b8ee83a66ebed007a8e0f0360' HEAD
    if ($LASTEXITCODE -ne 0) {
        throw 'The verified reading-accuracy and Premium UI fixes are absent. Pull the current release branch first.'
    }

    $metadata = Get-Content -LiteralPath 'android-release.json' -Raw | ConvertFrom-Json
    if ($metadata.versionCode -ne 3017 -or $metadata.versionName -ne '30.0.17') {
        throw 'Expected Android 30.0.17 (3017). No build started.'
    }

    foreach ($file in @(
        'package-lock.json',
        'android\gradlew.bat',
        'android\keystore.properties',
        'android\app\google-services.json'
    )) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Missing local Android release file: $file. No build started."
        }
    }

    function Invoke-Checked {
        param([string]$Command, [string[]]$Arguments)
        & $Command @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "$Command $($Arguments -join ' ') failed with exit code $LASTEXITCODE. Release build stopped."
        }
    }

    Write-Host 'Validating reading statistics, finish-date reconciliation and protected billing...'
    Invoke-Checked -Command 'npm.cmd' -Arguments @('ci')
    Invoke-Checked -Command 'npm.cmd' -Arguments @('run', 'test:billing-release')
    Invoke-Checked -Command 'npm.cmd' -Arguments @('run', 'test:critical:reporting')
    Invoke-Checked -Command 'npm.cmd' -Arguments @('run', 'test:critical:reading')
    Invoke-Checked -Command 'node.exe' -Arguments @('--import', 'tsx', 'scripts/android-google-signin-regressions.ts')
    Invoke-Checked -Command 'npm.cmd' -Arguments @('run', 'lint')
    Invoke-Checked -Command 'npm.cmd' -Arguments @('run', 'android:release:sync')
    Invoke-Checked -Command 'npm.cmd' -Arguments @('run', 'verify:android-native')

    Write-Host 'Building the signed 30.0.17 Android App Bundle...'
    Push-Location -LiteralPath (Join-Path $root 'android')
    try {
        Invoke-Checked -Command '.\gradlew.bat' -Arguments @('bundleRelease', '--no-daemon')
    }
    finally {
        Pop-Location
    }

    $aab = Join-Path $root 'android\app\build\outputs\bundle\release\app-release.aab'
    if (!(Test-Path -LiteralPath $aab -PathType Leaf) -or (Get-Item -LiteralPath $aab).Length -le 0) {
        throw 'The signed Android App Bundle is missing or empty.'
    }
    $hash = (Get-FileHash -LiteralPath $aab -Algorithm SHA256).Hash
    Write-Host 'SIGNED BUNDLE READY - Not yet uploaded to Google Play.'
    Write-Host "Version: $($metadata.versionName) ($($metadata.versionCode))"
    Write-Host "AAB: $aab"
    Write-Host "SHA256: $hash"
    Write-Host 'No Firebase, billing gate, Stripe secret, Play Console or reader record was changed.'
}
finally {
    Pop-Location
}
