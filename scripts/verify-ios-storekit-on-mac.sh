#!/usr/bin/env bash
# Safely verify the iOS StoreKit branch on the owner's Mac.
# Builds a simulator app only; does not sign, publish, upload, or purchase.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This test requires the Mac and Xcode. No files changed." >&2
  exit 1
fi
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

branch="$(git branch --show-current)"
if [[ "$branch" != "feature/ios-storekit-premium-2026-12-11" ]]; then
  echo "Switch to feature/ios-storekit-premium-2026-12-11 before testing." >&2
  exit 1
fi
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "Reconcile existing tracked changes before the native build." >&2
  exit 1
fi
command -v xcodebuild >/dev/null
command -v node >/dev/null
command -v npm >/dev/null
echo "=== Apple StoreKit native verification (no deployment, charges or publishing) ==="
npm ci
npm run lint
npm run test:ios:apple-billing-policy
npm run test:ios:storekit-checkout
npm run test:ios:storekit-foundation
npm run ios:sync

log_file="$(mktemp -t inkbound-storekit-xcode.XXXXXX)"
trap 'rm -f "$log_file"' EXIT
if ! xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Debug \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO \
  build > "$log_file" 2>&1; then
  echo "Xcode build FAILED. Last 70 lines of native diagnostics:" >&2
  tail -70 "$log_file" >&2
  exit 1
fi
echo "VERIFIED: native iOS Simulator build passed with StoreKit bridge and closed public Firebase checkout."
echo "No IPA, App Store version, Stripe, Android, Firebase or reader data changed."
