#requires -Version 5.1
<#
Build the signed Android billing candidate, then deploy only its billing backend
with new Play purchases closed. Uses the owner's existing local signing files
and signed-in Firebase/gcloud sessions. Does not upload an app, activate store
plans, open checkout, change Stripe secrets, or reset the working tree.
ResumeDeployment reuses a completed bundle only after its reported SHA256 matches.
#>

[CmdletBinding()]
param(
    [switch]$ResumeDeployment,
    [ValidatePattern('^[0-9A-Fa-f]{64}

$ErrorActionPreference = 'Stop'

if ($ResumeDeployment -and !$ExpectedBundleSha256) {
    throw 'ResumeDeployment requires ExpectedBundleSha256 from the completed build.'
}

function Invoke-BillingCommand {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [string[]]$Arguments = @()
    )

    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Command failed with exit code $LASTEXITCODE. Billing preparation stopped."
    }
}

if ($env:OS -ne 'Windows_NT') {
    throw 'This preparation script requires the Windows checkout with its existing Android signing configuration.'
}

$billingRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location -LiteralPath $billingRoot
try {
    foreach ($billingTool in @('git.exe', 'node.exe', 'npm.cmd', 'firebase.cmd', 'gcloud.cmd')) {
        Get-Command $billingTool -ErrorAction Stop | Out-Null
    }
    foreach ($billingRequiredFile in @(
        'firebase.json',
        'package-lock.json',
        'functions\package-lock.json'
    )) {
        if (!(Test-Path -LiteralPath $billingRequiredFile -PathType Leaf)) {
            throw "Required local file is missing: $billingRequiredFile. No cloud changes have been made."
        }
    }

    Write-Host 'Checking that the release includes the authentication and billing fixes...'
    foreach ($billingRequiredCommit in @('194ff394', 'be89e141')) {
        & git.exe merge-base --is-ancestor $billingRequiredCommit HEAD
        if ($LASTEXITCODE -ne 0) {
            throw "The current release does not include required commit $billingRequiredCommit. No cloud changes have been made."
        }
    }

    if (!$ResumeDeployment) {
        foreach ($billingNativeFile in @(
            'android\gradlew.bat',
            'android\keystore.properties',
            'android\app\google-services.json'
        )) {
            if (!(Test-Path -LiteralPath $billingNativeFile -PathType Leaf)) {
                throw "Required local file is missing: $billingNativeFile. No cloud changes have been made."
            }
        }

        Write-Host 'Installing the locked app and Functions dependencies...'
        Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('ci')
        Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('--prefix', 'functions', 'ci')

        Write-Host 'Checking billing recovery, authentication, and TypeScript...'
        Invoke-BillingCommand -Command 'node.exe' -Arguments @('--import', 'tsx', 'scripts/billing-release-regressions.ts')
        Invoke-BillingCommand -Command 'node.exe' -Arguments @('--import', 'tsx', 'scripts/android-google-signin-regressions.ts')
        Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'lint')
        Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'functions:build')

        Write-Host 'Preparing Android assets and verifying the local release configuration...'
        Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'android:release:sync')
        Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'verify:android-native')

        Write-Host 'Building the signed Android App Bundle...'
        Push-Location -LiteralPath (Join-Path $billingRoot 'android')
        try {
            # Let Gradle reuse verified up-to-date outputs on a repeat preparation.
            Invoke-BillingCommand -Command '.\gradlew.bat' -Arguments @('bundleRelease', '--no-daemon')
        }
        finally {
            Pop-Location
        }
    }

    $billingBundlePath = Join-Path $billingRoot 'android\app\build\outputs\bundle\release\app-release.aab'
    if (!(Test-Path -LiteralPath $billingBundlePath -PathType Leaf)) {
        throw 'The prepared app-release.aab is missing. No cloud changes have been made.'
    }
    $billingBundle = Get-Item -LiteralPath $billingBundlePath
    if ($billingBundle.Length -le 0) {
        throw 'The Android bundle is empty. No cloud changes have been made.'
    }
    $billingBundleHash = (Get-FileHash -LiteralPath $billingBundlePath -Algorithm SHA256).Hash
    if ($ExpectedBundleSha256 -and $billingBundleHash -ne $ExpectedBundleSha256) {
        throw 'The AAB does not match the completed build hash. Deployment stopped before cloud changes.'
    }
    if ($ResumeDeployment) {
        Write-Host "Existing bundle hash verified: $billingBundlePath"
        Write-Host 'Resuming the billing deployment from the completed Android build...'
    } else {
        Write-Host "Signed bundle prepared: $billingBundlePath"
    }
    Write-Host "Bundle SHA256: $billingBundleHash"

    # Require a completed native build (this run or the matching prior bundle)
    # before cloud mutation. Firebase predeploy still compiles the backend.
    # Change only the new nonsecret gate; preserve all other dotenv settings.
    $billingProject = 'inkbound-app'
    $billingRegion = 'us-central1'
    $billingTopic = 'projects/inkbound-app/topics/inkbound-play-billing'
    $billingEnvPath = Join-Path $billingRoot 'functions\.env.inkbound-app'
    $billingEnvText = if (Test-Path -LiteralPath $billingEnvPath) {
        [System.IO.File]::ReadAllText($billingEnvPath)
    } else {
        ''
    }
    $billingKeyPattern = '(?m)^[ \t]*(?:export[ \t]+)?INKBOUND_PLAY_CHECKOUT_ENABLED[ \t]*=[^\r\n]*'
    $billingKeyMatches = [regex]::Matches($billingEnvText, $billingKeyPattern)
    if ($billingKeyMatches.Count -gt 1) {
        throw 'Duplicate Play checkout parameters found; cloud deployment stopped.'
    }
    if ($billingKeyMatches.Count -eq 1) {
        $billingEnvText = [regex]::Replace(
            $billingEnvText,
            $billingKeyPattern,
            'INKBOUND_PLAY_CHECKOUT_ENABLED=false'
        )
    } else {
        if ($billingEnvText.Length -gt 0 -and !$billingEnvText.EndsWith("`n")) {
            $billingEnvText += "`r`n"
        }
        $billingEnvText += "INKBOUND_PLAY_CHECKOUT_ENABLED=false`r`n"
    }
    [System.IO.File]::WriteAllText(
        $billingEnvPath,
        $billingEnvText,
        [System.Text.UTF8Encoding]::new($false)
    )

    Write-Host 'Preparing the Google Play notification topic...'
    Invoke-BillingCommand -Command 'gcloud.cmd' -Arguments @(
        'services', 'enable', 'pubsub.googleapis.com', 'eventarc.googleapis.com',
        '--project', $billingProject, '--quiet'
    )

    $billingTopics = @(
        & gcloud.cmd pubsub topics list `
            --project $billingProject `
            "--filter=name=$billingTopic" `
            '--format=value(name)'
    )
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not check the billing topic. Deployment stopped.'
    }
    if ($billingTopics -notcontains $billingTopic) {
        Invoke-BillingCommand -Command 'gcloud.cmd' -Arguments @(
            'pubsub', 'topics', 'create', $billingTopic,
            '--project', $billingProject, '--quiet'
        )
    }
    Invoke-BillingCommand -Command 'gcloud.cmd' -Arguments @(
        'pubsub', 'topics', 'add-iam-policy-binding', $billingTopic,
        '--project', $billingProject,
        '--member=serviceAccount:google-play-developer-notifications@system.gserviceaccount.com',
        '--role=roles/pubsub.publisher', '--format=none', '--quiet'
    )

    Write-Host 'Deploying the seven billing functions with Google Play checkout closed...'
    $billingTargets = @(
        'verifyGooglePlaySubscription',
        'beginGooglePlayCheckout',
        'cancelGooglePlayCheckout',
        'getGooglePlayCheckoutStatus',
        'googlePlaySubscriptionNotification',
        'getMyEntitlement',
        'createStripeCheckoutSession'
    ) | ForEach-Object { "functions:$_" }
    Invoke-BillingCommand -Command 'firebase.cmd' -Arguments @(
        'deploy', '--project', $billingProject,
        '--only', ($billingTargets -join ','), '--non-interactive'
    )

    Write-Host 'Verifying the deployed checkout gates and notification trigger...'
    foreach ($billingFunction in @('beginGooglePlayCheckout', 'getGooglePlayCheckoutStatus')) {
        $billingGate = & gcloud.cmd functions describe $billingFunction `
            --gen2 --region $billingRegion --project $billingProject `
            '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_ENABLED)'
        if ($LASTEXITCODE -ne 0 -or "$billingGate".Trim().ToLowerInvariant() -ne 'false') {
            throw "Closed checkout gate was not confirmed on $billingFunction."
        }
    }
    $billingTriggerTopic = & gcloud.cmd functions describe googlePlaySubscriptionNotification `
        --gen2 --region $billingRegion --project $billingProject `
        '--format=value(eventTrigger.pubsubTopic)'
    if ($LASTEXITCODE -ne 0 -or "$billingTriggerTopic".Trim() -ne $billingTopic) {
        throw 'The notification trigger topic was not confirmed.'
    }

    Write-Host 'Preparation complete: Android bundle ready; billing backend deployed with checkout closed.'
    Write-Host "AAB: $billingBundlePath"
    Write-Host "SHA256: $billingBundleHash"
    Write-Host "Play Console RTDN topic: $billingTopic"
}
finally {
    Pop-Location
}
)]
    [string]$ExpectedBundleSha256
)

$ErrorActionPreference = 'Stop'

function Invoke-BillingCommand {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [string[]]$Arguments = @()
    )

    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Command failed with exit code $LASTEXITCODE. Billing preparation stopped."
    }
}

if ($env:OS -ne 'Windows_NT') {
    throw 'This preparation script requires the Windows checkout with its existing Android signing configuration.'
}

$billingRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location -LiteralPath $billingRoot
try {
    foreach ($billingTool in @('git.exe', 'node.exe', 'npm.cmd', 'firebase.cmd', 'gcloud.cmd')) {
        Get-Command $billingTool -ErrorAction Stop | Out-Null
    }
    foreach ($billingRequiredFile in @(
        'firebase.json',
        'package-lock.json',
        'functions\package-lock.json',
        'android\gradlew.bat',
        'android\keystore.properties',
        'android\app\google-services.json'
    )) {
        if (!(Test-Path -LiteralPath $billingRequiredFile -PathType Leaf)) {
            throw "Required local file is missing: $billingRequiredFile. No cloud changes have been made."
        }
    }

    Write-Host 'Checking that the release includes the authentication and billing fixes...'
    foreach ($billingRequiredCommit in @('194ff394', 'be89e141')) {
        & git.exe merge-base --is-ancestor $billingRequiredCommit HEAD
        if ($LASTEXITCODE -ne 0) {
            throw "The current release does not include required commit $billingRequiredCommit. No cloud changes have been made."
        }
    }

    Write-Host 'Installing the locked app and Functions dependencies...'
    Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('ci')
    Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('--prefix', 'functions', 'ci')

    Write-Host 'Checking billing recovery, authentication, and TypeScript...'
    Invoke-BillingCommand -Command 'node.exe' -Arguments @('--import', 'tsx', 'scripts/billing-release-regressions.ts')
    Invoke-BillingCommand -Command 'node.exe' -Arguments @('--import', 'tsx', 'scripts/android-google-signin-regressions.ts')
    Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'lint')
    Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'functions:build')

    Write-Host 'Preparing Android assets and verifying the local release configuration...'
    Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'android:release:sync')
    Invoke-BillingCommand -Command 'npm.cmd' -Arguments @('run', 'verify:android-native')

    Write-Host 'Building the signed Android App Bundle...'
    Push-Location -LiteralPath (Join-Path $billingRoot 'android')
    try {
        # Let Gradle reuse verified up-to-date outputs on a repeat preparation.
        Invoke-BillingCommand -Command '.\gradlew.bat' -Arguments @('bundleRelease', '--no-daemon')
    }
    finally {
        Pop-Location
    }

    $billingBundlePath = Join-Path $billingRoot 'android\app\build\outputs\bundle\release\app-release.aab'
    if (!(Test-Path -LiteralPath $billingBundlePath -PathType Leaf)) {
        throw 'Gradle did not produce app-release.aab. No cloud changes have been made.'
    }
    $billingBundle = Get-Item -LiteralPath $billingBundlePath
    if ($billingBundle.Length -le 0) {
        throw 'The Android bundle is empty. No cloud changes have been made.'
    }
    $billingBundleHash = (Get-FileHash -LiteralPath $billingBundlePath -Algorithm SHA256).Hash
    Write-Host "Signed bundle prepared: $billingBundlePath"
    Write-Host "Bundle SHA256: $billingBundleHash"

    # All local checks and the native build must succeed before cloud mutation.
    # Change only the new nonsecret gate; preserve all other dotenv settings.
    $billingProject = 'inkbound-app'
    $billingRegion = 'us-central1'
    $billingTopic = 'projects/inkbound-app/topics/inkbound-play-billing'
    $billingEnvPath = Join-Path $billingRoot 'functions\.env.inkbound-app'
    $billingEnvText = if (Test-Path -LiteralPath $billingEnvPath) {
        [System.IO.File]::ReadAllText($billingEnvPath)
    } else {
        ''
    }
    $billingKeyPattern = '(?m)^[ \t]*(?:export[ \t]+)?INKBOUND_PLAY_CHECKOUT_ENABLED[ \t]*=[^\r\n]*'
    $billingKeyMatches = [regex]::Matches($billingEnvText, $billingKeyPattern)
    if ($billingKeyMatches.Count -gt 1) {
        throw 'Duplicate Play checkout parameters found; cloud deployment stopped.'
    }
    if ($billingKeyMatches.Count -eq 1) {
        $billingEnvText = [regex]::Replace(
            $billingEnvText,
            $billingKeyPattern,
            'INKBOUND_PLAY_CHECKOUT_ENABLED=false'
        )
    } else {
        if ($billingEnvText.Length -gt 0 -and !$billingEnvText.EndsWith("`n")) {
            $billingEnvText += "`r`n"
        }
        $billingEnvText += "INKBOUND_PLAY_CHECKOUT_ENABLED=false`r`n"
    }
    [System.IO.File]::WriteAllText(
        $billingEnvPath,
        $billingEnvText,
        [System.Text.UTF8Encoding]::new($false)
    )

    Write-Host 'Preparing the Google Play notification topic...'
    Invoke-BillingCommand -Command 'gcloud.cmd' -Arguments @(
        'services', 'enable', 'pubsub.googleapis.com', 'eventarc.googleapis.com',
        '--project', $billingProject, '--quiet'
    )

    $billingTopics = @(
        & gcloud.cmd pubsub topics list `
            --project $billingProject `
            "--filter=name=$billingTopic" `
            '--format=value(name)'
    )
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not check the billing topic. Deployment stopped.'
    }
    if ($billingTopics -notcontains $billingTopic) {
        Invoke-BillingCommand -Command 'gcloud.cmd' -Arguments @(
            'pubsub', 'topics', 'create', $billingTopic,
            '--project', $billingProject, '--quiet'
        )
    }
    Invoke-BillingCommand -Command 'gcloud.cmd' -Arguments @(
        'pubsub', 'topics', 'add-iam-policy-binding', $billingTopic,
        '--project', $billingProject,
        '--member=serviceAccount:google-play-developer-notifications@system.gserviceaccount.com',
        '--role=roles/pubsub.publisher', '--format=none', '--quiet'
    )

    Write-Host 'Deploying the seven billing functions with Google Play checkout closed...'
    $billingTargets = @(
        'verifyGooglePlaySubscription',
        'beginGooglePlayCheckout',
        'cancelGooglePlayCheckout',
        'getGooglePlayCheckoutStatus',
        'googlePlaySubscriptionNotification',
        'getMyEntitlement',
        'createStripeCheckoutSession'
    ) | ForEach-Object { "functions:$_" }
    Invoke-BillingCommand -Command 'firebase.cmd' -Arguments @(
        'deploy', '--project', $billingProject,
        '--only', ($billingTargets -join ','), '--non-interactive'
    )

    Write-Host 'Verifying the deployed checkout gates and notification trigger...'
    foreach ($billingFunction in @('beginGooglePlayCheckout', 'getGooglePlayCheckoutStatus')) {
        $billingGate = & gcloud.cmd functions describe $billingFunction `
            --gen2 --region $billingRegion --project $billingProject `
            '--format=value(serviceConfig.environmentVariables.INKBOUND_PLAY_CHECKOUT_ENABLED)'
        if ($LASTEXITCODE -ne 0 -or "$billingGate".Trim().ToLowerInvariant() -ne 'false') {
            throw "Closed checkout gate was not confirmed on $billingFunction."
        }
    }
    $billingTriggerTopic = & gcloud.cmd functions describe googlePlaySubscriptionNotification `
        --gen2 --region $billingRegion --project $billingProject `
        '--format=value(eventTrigger.pubsubTopic)'
    if ($LASTEXITCODE -ne 0 -or "$billingTriggerTopic".Trim() -ne $billingTopic) {
        throw 'The notification trigger topic was not confirmed.'
    }

    Write-Host 'Preparation complete: signed Android bundle built; billing backend deployed with checkout closed.'
    Write-Host "AAB: $billingBundlePath"
    Write-Host "SHA256: $billingBundleHash"
    Write-Host "Play Console RTDN topic: $billingTopic"
}
finally {
    Pop-Location
}
