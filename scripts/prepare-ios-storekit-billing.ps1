#requires -Version 5.1
<#
  Inkbound+ Apple StoreKit backend. Default Check mode does LOCAL checks only.
  Deploy mode requires the owner's Apple In-App Purchase .p8 key stored OUTSIDE
  the repository. It never opens public Apple checkout, uploads an iOS build,
  or deploys the Android, Stripe, hosting, or library services.

  Apple key: App Store Connect > Users and Access > Integrations >
  In-App Purchase. Use the IAP Key ID and Issuer ID, not an App Store
  Connect general-purpose API key. Do not paste the key into ChatGPT or Git.
#>
[CmdletBinding()]
param(
  [ValidateSet('Check','Deploy')][string]$Mode = 'Check',
  [string]$KeyPath = '',
  [string]$KeyId = '',
  [string]$IssuerId = '',
  [string]$TesterEmail = ''
)
$ErrorActionPreference = 'Stop'
function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command failed with $LASTEXITCODE. Stopped." }
}
if ($env:OS -ne 'Windows_NT') { throw 'Use the existing Windows development machine.' }
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location -LiteralPath $root
$tempFile = ''
$envFile = Join-Path $root 'functions\.env.inkbound-app'
$originalEnv = $null
$modifiedEnv = $false
try {
  foreach ($tool in @('git.exe','node.exe','npm.cmd')) {
    Get-Command $tool -ErrorAction Stop | Out-Null
  }
  $branchName = (& git.exe branch --show-current).Trim()
  if ($LASTEXITCODE -ne 0 -or $branchName -ne 'feature/ios-storekit-premium-2026-12-11') {
    throw 'Use the dedicated iOS StoreKit feature branch, then git pull --ff-only.'
  }
  $dirty = (& git.exe status --porcelain --untracked-files=no | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or $dirty) { throw 'Commit or reconcile tracked local changes first.' }

  Write-Host 'Checking Apple billing and native bridge source (no network purchases)...'
  Invoke-Checked 'npm.cmd' @('ci')
  Invoke-Checked 'npm.cmd' @('--prefix','functions','ci')
  Invoke-Checked 'npm.cmd' @('run','lint')
  Invoke-Checked 'npm.cmd' @('run','test:ios:apple-billing-policy')
  Invoke-Checked 'npm.cmd' @('run','test:ios:storekit-checkout')
  Invoke-Checked 'npm.cmd' @('run','test:ios:storekit-foundation')
  Invoke-Checked 'npm.cmd' @('run','functions:build')
  Invoke-Checked 'node.exe' @('functions/test-apple-signature-boundary.mjs')
  if ($Mode -eq 'Check') {
    Write-Host 'Apple billing source checks passed. No Firebase, Stripe, Apple or reader records changed.'
    return
  }

  foreach ($tool in @('firebase.cmd','gcloud.cmd')) {
    Get-Command $tool -ErrorAction Stop | Out-Null
  }
  $project = (& gcloud.cmd config get-value project 2>$null | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or $project -ne 'inkbound-app') {
    throw 'Active Google Cloud project is not inkbound-app. No changes made.'
  }
  if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
    throw 'Missing existing Functions dotenv. Refusing to replace live Android/Stripe config.'
  }
  $originalEnv = [System.IO.File]::ReadAllText($envFile)
  if ($originalEnv -notmatch '(?m)^[ \t]*INKBOUND_PLAY_CHECKOUT_ENABLED=') {
    throw 'Active Play checkout gate configuration missing; refusing to overwrite environment.'
  }

  if (!$KeyPath) { $KeyPath = Read-Host 'Path to locally saved Apple IAP .p8 key (DO NOT paste the key)' }
  if (!$KeyId) { $KeyId = Read-Host 'Apple IAP Key ID (10 characters)' }
  if (!$IssuerId) { $IssuerId = Read-Host 'Apple IAP Issuer ID (UUID)' }
  if (!$TesterEmail) { $TesterEmail = Read-Host 'Verified Inkbound Firebase test account email' }
  $KeyId = $KeyId.Trim().ToUpperInvariant()
  $IssuerId = $IssuerId.Trim()
  $TesterEmail = $TesterEmail.Trim().ToLowerInvariant()
  if ($KeyId -cnotmatch '^[A-Z0-9]{10}$' -or
      $IssuerId -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
      $TesterEmail -notmatch '^[^\s@]+@[^\s@]+\.[^\s@]+$') {
    throw 'Invalid Key ID, Issuer ID or test email. No cloud changes made.'
  }
  $keyFile = [System.IO.Path]::GetFullPath($KeyPath.Trim('"'))
  if (!(Test-Path -LiteralPath $keyFile -PathType Leaf) -or
      [System.IO.Path]::GetExtension($keyFile).ToLowerInvariant() -ne '.p8' -or
      $keyFile.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'IAP .p8 key must exist OUTSIDE this Git repository.'
  }
  $keyContent = [System.IO.File]::ReadAllText($keyFile)
  if (!$keyContent.Contains('-----BEGIN PRIVATE KEY-----') -or
      !$keyContent.Contains('-----END PRIVATE KEY-----')) {
    throw 'The Apple IAP .p8 file does not contain a valid PEM key.'
  }
  $body = $originalEnv
  $items = @(
    @('INKBOUND_APP_STORE_CHECKOUT_ENABLED', 'false'),
    @('INKBOUND_APP_STORE_CHECKOUT_TEST_EMAIL', $TesterEmail)
  )
  foreach ($pair in $items) {
    $name = $pair[0]
    $value = $pair[1]
    $pattern = '(?m)^[ \t]*(?:export[ \t]+)?' + [regex]::Escape($name) + '[ \t]*=[^\r\n]*'
    $found = [regex]::Matches($body, $pattern)
    if ($found.Count -gt 1) { throw "Duplicate $name configuration; stopped." }
    if ($name -eq 'INKBOUND_APP_STORE_CHECKOUT_ENABLED' -and $found.Count -gt 0 -and
        ($found[0].Value -split '=',2)[1].Trim().ToLowerInvariant() -ne 'false') {
      throw 'Apple public checkout must already be CLOSED before staging.'
    }
    if ($found.Count -eq 1) {
      $body = [regex]::Replace($body, $pattern, $name + '=' + $value)
    } else {
      if ($body.Length -gt 0 -and !$body.EndsWith([Environment]::NewLine)) {
        $body += [Environment]::NewLine
      }
      $body += $name + '=' + $value + [Environment]::NewLine
    }
  }

  $secretJson = @{ keyId = $KeyId; issuerId = $IssuerId; signingKey = $keyContent } | ConvertTo-Json -Compress -Depth 3
  $tempFile = Join-Path ([System.IO.Path]::GetTempPath()) ('inkbound-apple-key-' + [guid]::NewGuid().ToString('N') + '.json')
  [System.IO.File]::WriteAllText($tempFile, $secretJson, [System.Text.UTF8Encoding]::new($false))
  $secretJson = $null
  $keyContent = $null
  Invoke-Checked 'firebase.cmd' @('functions:secrets:set','INKBOUND_APP_STORE_CONFIG','--data-file',$tempFile,'--project','inkbound-app','--non-interactive')

  [System.IO.File]::WriteAllText($envFile, $body, [System.Text.UTF8Encoding]::new($false))
  $modifiedEnv = $true
  # Stage ONLY new Apple Functions for sandbox. Preserve the existing
  # live getMyEntitlement reader used by web, Android and Stripe/Play; stage
  # its Apple periodic-refresh change separately after controlled validation.
  $only = 'functions:getAppStoreCheckoutStatus,functions:beginAppStoreCheckout,functions:verifyAppStoreSubscription,functions:appStoreSubscriptionNotification'
  Write-Host 'Deploying the isolated Apple backend with public Apple checkout CLOSED...'
  Invoke-Checked 'firebase.cmd' @('deploy','--only',$only,'--project','inkbound-app','--non-interactive')
  foreach ($fn in @('getAppStoreCheckoutStatus','beginAppStoreCheckout')) {
    $value = (& gcloud.cmd functions describe $fn '--gen2' '--project=inkbound-app' '--region=us-central1' '--format=value(serviceConfig.environmentVariables.INKBOUND_APP_STORE_CHECKOUT_ENABLED)' | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $value.ToLowerInvariant() -ne 'false') {
      throw "Unable to verify CLOSED public Apple checkout on $fn."
    }
    $tester = (& gcloud.cmd functions describe $fn '--gen2' '--project=inkbound-app' '--region=us-central1' '--format=value(serviceConfig.environmentVariables.INKBOUND_APP_STORE_CHECKOUT_TEST_EMAIL)' | Out-String).Trim().ToLowerInvariant()
    if ($LASTEXITCODE -ne 0 -or $tester -ne $TesterEmail) {
      throw "Unable to verify the exact Apple test-account gate on $fn."
    }
  }
  $url = (& gcloud.cmd functions describe appStoreSubscriptionNotification '--gen2' '--project=inkbound-app' '--region=us-central1' '--format=value(serviceConfig.uri)' | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or !$url.StartsWith('https://')) {
    throw 'Apple V2 notification endpoint is not confirmed. Do not configure App Store Connect yet.'
  }
  Write-Host 'VERIFIED: public App Store checkout CLOSED, only the verified Firebase tester may start a purchase.'
  Write-Host ('Use this URL for Apple App Store Server Notifications V2 (production and sandbox): ' + $url)
  Write-Host 'No Android, Stripe, website, getMyEntitlement, iOS binary or reader record was changed by this deployment.'
}
catch {
  if ($modifiedEnv -and $null -ne $originalEnv) {
    [System.IO.File]::WriteAllText($envFile, $originalEnv, [System.Text.UTF8Encoding]::new($false))
    throw ('Apple deployment was incomplete. Local dotenv restored, but live Firebase state requires verification before retry. ' + $_.Exception.Message)
  }
  throw
}
finally {
  if ($tempFile -and (Test-Path -LiteralPath $tempFile)) {
    Remove-Item -LiteralPath $tempFile -Force -ErrorAction SilentlyContinue
  }
  Pop-Location
}
