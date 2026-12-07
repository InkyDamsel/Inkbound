import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const normalizeLineEndings = (value) => value.replace(/\r\n/g, '\n');
const read = (path) => normalizeLineEndings(fs.readFileSync(path, 'utf8'));
const detectiveFiles = [
  'src/features/series/seriesDetective.ts',
  'src/features/series/seriesDetectiveEvidence.ts',
  'src/features/series/seriesDetectiveGoogleApi.ts',
  'src/features/series/seriesDetectiveHardcoverApi.ts',
  'src/features/series/seriesDetectiveHardcoverCandidates.ts',
  'src/features/series/seriesDetectiveOpenLibraryApi.ts',
  'src/features/series/seriesDetectiveOpenLibraryCandidates.ts',
  'src/features/series/seriesDetectivePenguinRandomHouseApi.ts',
  'src/features/series/seriesDetectiveMerge.ts',
  'src/features/series/seriesDetectiveDiscovery.ts',
  'src/features/series/seriesDetectiveRequestScope.ts',
  'src/features/series/seriesDetectiveClaims.ts',
  'src/features/series/seriesDetectiveCandidateRegistry.ts',
  'src/features/series/seriesDetectiveToLibrary.ts',
];
for (const file of detectiveFiles) {
  assert.ok(fs.existsSync(file), `Missing Series Detective module: ${file}`);
  assert.doesNotMatch(read(file), /(?:features\/book-search|\.\.\/book-search|book-search\/)/,
    `Series Detective must not depend on protected Search internals: ${file}`);
}
const index = read('functions/src/index.ts');
for (const name of ['searchSeriesDetectiveHardcover', 'searchSeriesDetectiveGoogleBooks', 'searchSeriesDetectivePenguinRandomHouse']) {
  assert.match(index, new RegExp('\\b' + name + '\\b'), `Missing Series Detective callable export: ${name}`);
}
// Guest catalog discovery must not depend on account authentication.
// Keep production App Check, input validation, request budgets and private
// cloud-library authorization separate from this public metadata transport.
const detectiveCatalog = read('functions/src/seriesDetectiveCatalog.ts');
assert.match(detectiveCatalog, /const ENFORCE_APP_CHECK = process\.env\.FUNCTIONS_EMULATOR !== 'true';/);
for (const [name, secret, clientPath] of [
  ['searchSeriesDetectiveHardcover', 'HARDCOVER_SERIES_DETECTIVE_API_TOKEN', 'src/features/series/seriesDetectiveHardcoverApi.ts'],
  ['searchSeriesDetectiveGoogleBooks', 'GOOGLE_BOOKS_API_KEY', 'src/features/series/seriesDetectiveGoogleApi.ts'],
  ['searchSeriesDetectivePenguinRandomHouse', 'PENGUIN_RANDOM_HOUSE_API_KEY', 'src/features/series/seriesDetectivePenguinRandomHouseApi.ts'],
]) {
  const start = detectiveCatalog.indexOf('export const ' + name + ' = onCall(');
  assert.ok(start >= 0, 'Missing guest catalog handler: ' + name);
  const end = detectiveCatalog.indexOf('\n  },\n);', start);
  assert.ok(end > start, 'Cannot locate complete guest catalog handler: ' + name);
  const handler = detectiveCatalog.slice(start, end);
  assert.ok(handler.includes('secrets: [' + secret + ']'), 'Server secret binding changed: ' + name);
  assert.match(handler, /enforceAppCheck: ENFORCE_APP_CHECK/);
  assert.match(handler, /timeoutSeconds: DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS/);
  assert.match(handler, /if \(!query \|\| query\.length > 300\) throw new HttpsError\('invalid-argument'/);
  assert.match(handler, /createDetectiveServerScope\(/);
  assert.doesNotMatch(handler, /request\.auth|unauthenticated|Sign in to use Series Detective/);
  const client = read(clientPath);
  assert.ok(client.includes("'" + name + "'"), 'Client no longer uses dedicated callable: ' + name);
  assert.doesNotMatch(client, /\b(?:currentUser|signInAnonymously|signInWithEmailAndPassword|signInWithPopup)\b/);
}
console.log('Series Detective guest-access and App Check boundary guards passed.');

// The Search repair at a30003a91d73be67c084efb84f98fd05cd1393d9
// was explicitly approved and integrated into the widget branch. The original
// scanner-baseline comparison mistakenly rejects these legitimate Search
// changes. Pin the approved protected objects instead of reconstructing the
// entire AddBookModal from an obsolete scanner snapshot.
//
// Re-pinned to the tested search-release baseline b856f18650816f973a9e42113ab19c24d3bd2ea4.
// All six client objects were compared against the baseline before updating. The protected Hardcover Search backend is also pinned.
// Tree/blob hashes work in shallow CI checkouts and on Windows. Any later
// protected Search/scanner edit must be reviewed and deliberately re-baselined.
const approvedProtectedObjects = {
  'src/components/AddBookModal.tsx': '504dd33f016371a9f09230049006a792814f47f3',
  'src/features/book-search': 'b970049fbc8fa03695b5888a3c431099948041c6',
  'src/platform/runtimeBarcodeScanner.ts': 'c0f26bddbffccde10bff523b2b5fdb34190a059d',
  'scripts/scanner-cover-regressions.ts': '2b81d5dc041dbd1b651124cdcf6856d24db03e63',
  'scripts/scanner-verification-regressions.ts': '20ff7601d15d57b54f78e69ed268cb8acc753b4d',
  'scripts/protected-search-contracts.ts': 'e62ff6e9d2f17bd7c6e659b111043ba59d911f78',
  'functions/src/bookSearch.ts': '48a20a7c9a5c18ab72393076311ce4b9d6084490',
};

try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { stdio: 'pipe' });
} catch {
  throw new Error('Git is required to verify protected Search/scanner objects; isolation check cannot be skipped.');
}

for (const [path, expected] of Object.entries(approvedProtectedObjects)) {
  const actual = execFileSync('git', ['rev-parse', 'HEAD:' + path], { encoding: 'utf8' }).trim();
  assert.equal(actual, expected,
    'Protected Search/scanner code differs from the approved baseline: ' + path);
}
const protectedPaths = Object.keys(approvedProtectedObjects);
const dirty = execFileSync('git',
  ['status', '--porcelain', '--untracked-files=all', '--', ...protectedPaths],
  { encoding: 'utf8' }).trim();
assert.equal(dirty, '',
  'Uncommitted changes affect protected Search/scanner paths: ' + dirty);

console.log('Series Detective integration isolation guards passed.');
