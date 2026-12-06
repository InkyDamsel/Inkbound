import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import type { UserBookRecord } from '../src/types';
import type { SeriesDetectiveCandidate } from '../src/features/series/seriesDetective';
import type { SeriesOverrides } from '../src/features/series/seriesOverrides';
import { createDetectiveCandidateRegistry } from '../src/features/series/seriesDetectiveCandidateRegistry';
import { canPersistDetectiveMembership, membershipClaim, verifiedDetectiveWritePosition } from '../src/features/series/seriesDetectiveClaims';
import { resolveDetectiveOwnership } from '../src/features/series/seriesDetectiveDiscovery';
import { planDetectiveSeriesUpdates } from '../src/features/series/seriesDetectiveMutations';
import { createBookFromSearchEdition } from '../src/features/book-search/mapping/bookSearchMapper';

// Execute the actual App-owned handlers, not a second implementation of them.
// The harness supplies framework state, an isolated registry, the event target,
// and the final storage commit. Evidence checks, ownership, planning and mapping
// stay real; no provider, browser renderer or persistent storage is invoked.
const appText = fs.readFileSync('src/App.tsx', 'utf8');
const appFile = ts.createSourceFile('App.tsx', appText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const effects: ts.ArrowFunction[] = [];
const findEffect = (node: ts.Node): void => {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
    && ['useEffect', 'useLayoutEffect'].includes(node.expression.text)
    && node.arguments[0] && ts.isArrowFunction(node.arguments[0])
    && node.arguments[0].getText(appFile).includes("'inkbound:series-detective-connect'")) {
    effects.push(node.arguments[0]);
  }
  ts.forEachChild(node, findEffect);
};
findEffect(appFile);
assert.equal(effects.length, 1, 'Exactly one App effect must own the Detective mutation listeners.');
const effectCode = ts.transpileModule(`const detectiveEffect = ${effects[0].getText(appFile)};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

const fixtureCandidate = (number = 1): SeriesDetectiveCandidate => {
  const title = number === 1 ? 'The Amber Gate' : 'The Silver Orchard';
  const edition: SeriesDetectiveCandidate['edition'] = {
    source: 'hardcover', externalEditionId: `boundary-edition-${number}`,
    title, authors: ['Rowan Vale'], genres: [], publicationYear: 0,
    format: 'hardcover', specialFeatures: [], pageCount: 240,
  };
  return {
    work: { key: `hardcover:boundary-work-${number}`, title, authors: ['Rowan Vale'],
      genres: [], editions: [edition] },
    edition, seriesName: 'Boundary Fixture Saga', position: number, verification: 'verified',
    membershipClaims: [
      ...membershipClaim('hardcover', edition.externalEditionId, 'Boundary Fixture Saga', number, 'hc-boundary-series'),
      ...membershipClaim('penguin-random-house', `prh-boundary-${number}`, 'Boundary Fixture Saga', number, 'prh-boundary-series'),
    ],
  };
};

const libraryBook = (candidate = fixtureCandidate()): UserBookRecord => {
  const book = createBookFromSearchEdition({ work: candidate.work, edition: candidate.edition, status: 'tbr' });
  return { ...book, work: { ...book.work, seriesName: undefined, seriesOrder: undefined } };
};

const createHarness = (options: { books?: UserBookRecord[]; available?: boolean; ready?: boolean } = {}) => {
  const registry = createDetectiveCandidateRegistry();
  const target = new EventTarget();
  const activeEvents = new Set<string>();
  const booksRef = { current: options.books ?? [] };
  const detectiveAccountRef = { current: { ownerUid: 'boundary-owner' as string | null, isAuthReady: options.ready ?? true } };
  const state = { overrides: {} as SeriesOverrides, failCommit: false, attempts: 0, commits: 0,
    query: '', addOpen: false, toasts: [] as string[] };
  const dependencies = {
    window: {
      addEventListener: (name: string, listener: EventListener) => { activeEvents.add(name); target.addEventListener(name, listener); },
      removeEventListener: (name: string, listener: EventListener) => { activeEvents.delete(name); target.removeEventListener(name, listener); },
    },
    ownerUid: 'boundary-owner', isAuthReady: options.ready ?? true, detectiveAccountRef,
    isSeriesDetectiveAvailable: () => options.available ?? true,
    clearDetectiveCandidateReferences: () => registry.clear(),
    resolveDetectiveAddReferences: registry.resolveAdds,
    resolveDetectiveUpdateReferences: registry.resolveUpdates,
    booksRef, readSeriesOverrides: () => state.overrides,
    canPersistDetectiveMembership, verifiedDetectiveWritePosition, resolveDetectiveOwnership,
    planDetectiveSeriesUpdates, createBookFromSearchEdition,
    setDetectiveAddQuery: (value: string) => { state.query = value; },
    setIsAddBookOpen: (value: boolean) => { state.addOpen = value; },
    showToast: (message: string) => { state.toasts.push(message); },
    commitCanonicalBooks: (next: UserBookRecord[]) => {
      state.attempts++;
      if (state.failCommit) return booksRef.current;
      state.commits++;
      booksRef.current = next;
      return next;
    },
  };
  const cleanup = new Function(...Object.keys(dependencies), `${effectCode}\nreturn detectiveEffect();`)(...Object.values(dependencies));
  return {
    registry, booksRef, state, activeEvents, detectiveAccountRef,
    dispatch: (kind: 'save' | 'apply' | 'connect' | 'add', detail: unknown) => {
      const event = new Event(`inkbound:series-detective-${kind}`);
      Object.defineProperty(event, 'detail', { value: detail });
      target.dispatchEvent(event);
    },
    cleanup: () => { if (typeof cleanup === 'function') cleanup(); },
  };
};

// These fabricated candidates satisfy the old semantic checks. They still
// must not enter any automatic write path without a retained reference.
const fabricatedOwned = fixtureCandidate();
const fabricatedMissing = fixtureCandidate(2);
const owned = libraryBook(fabricatedOwned);
assert.equal(canPersistDetectiveMembership(fabricatedMissing), true);
assert.equal(resolveDetectiveOwnership(fabricatedMissing, [owned]).status, 'unmatched');
assert.equal(planDetectiveSeriesUpdates([owned], [{ bookId: owned.id, candidate: fabricatedOwned }]).updated, 1);
const forged = createHarness({ books: [owned] });
const forgedBefore = forged.booksRef.current;
forged.dispatch('save', { candidates: [fabricatedMissing] });
forged.dispatch('apply', { bookId: owned.id, candidate: fabricatedOwned });
forged.dispatch('connect', { books: [{ bookId: owned.id, candidate: fabricatedOwned }] });
forged.dispatch('save', { candidateRefs: ['unissued-reference'], candidates: [fabricatedMissing] });
forged.dispatch('apply', { bookId: owned.id, candidateRef: 'unissued-reference', candidate: fabricatedOwned });
forged.dispatch('connect', { books: [{ bookId: owned.id, candidateRef: 'unissued-reference', candidate: fabricatedOwned }] });
forged.dispatch('save', null);
forged.dispatch('apply', null);
forged.dispatch('connect', null);
assert.equal(forged.state.attempts, 0, 'Raw or unissued event evidence must never reach canonical storage.');
assert.equal(forged.booksRef.current, forgedBefore);
assert.ok(forged.state.toasts.some((message) => /Retry Series Detective/.test(message)));
forged.cleanup();

// An issued reference reaches the actual add handler and canonical mapper.
// Mutating the view model cannot change the saved work, edition or evidence.
const add = createHarness();
const display = add.registry.begin().retain(fixtureCandidate());
assert.ok(display.candidateRef);
const addRef = display.candidateRef;
display.work.title = 'Injected title';
display.work.authors[0] = 'Injected author';
display.edition.externalEditionId = 'injected-edition';
display.edition.publicationYear = 2099;
display.seriesName = 'Injected series';
display.position = 99;
display.membershipClaims![0].seriesName = 'Injected series';
const sameWorkRef = add.registry.begin().retain(fixtureCandidate()).candidateRef;
add.dispatch('save', { candidateRefs: [addRef, addRef, sameWorkRef], candidates: [display] });
assert.equal(add.state.commits, 1);
assert.equal(add.booksRef.current.length, 1, 'Repeated references and duplicate works must add only one book.');
const saved = add.booksRef.current[0];
assert.equal(saved.work.title, 'The Amber Gate');
assert.equal(saved.work.author, 'Rowan Vale');
assert.equal(saved.work.seriesName, 'Boundary Fixture Saga');
assert.equal(saved.work.seriesOrder, 1);
assert.equal(saved.work.publicationYear, 0);
assert.equal(saved.editions[0].externalEditionId, 'boundary-edition-1');
assert.equal(saved.status, 'tbr');
assert.equal(saved.ownership, 'owned');
assert.equal(JSON.stringify(saved).includes('candidateRef'), false);
assert.equal(JSON.stringify(saved).includes('membershipClaims'), false);
add.dispatch('save', { candidateRefs: [addRef] });
assert.equal(add.state.commits, 1, 'Replay must recheck the latest library.');
add.cleanup();

// A valid seed is bound to its existing book. The real planner still rejects
// duplicate targets and preserves manual edits made after discovery.
const seedBook = libraryBook();
const otherBook = libraryBook(fixtureCandidate(2));
const update = createHarness({ books: [seedBook, otherBook] });
const seed = update.registry.begin().retain(fixtureCandidate(), seedBook.id);
assert.ok(seed.candidateRef);
update.dispatch('apply', { bookId: otherBook.id, candidateRef: seed.candidateRef });
update.dispatch('connect', { books: [
  { bookId: seedBook.id, candidateRef: seed.candidateRef },
  { bookId: seedBook.id, candidateRef: seed.candidateRef },
] });
assert.equal(update.state.attempts, 0);
update.state.overrides = { reader: { id: 'reader', name: 'Reader Order', author: 'Rowan Vale',
  books: [{ bookId: seedBook.id, position: 7 }], createdAt: '2025-01-01', updatedAt: '2025-01-01' } };
update.dispatch('apply', { bookId: seedBook.id, candidateRef: seed.candidateRef });
assert.equal(update.state.attempts, 0, 'A manual override written after issuance must win.');
update.state.overrides = {};
update.dispatch('apply', { bookId: seedBook.id, candidateRef: seed.candidateRef });
assert.equal(update.state.commits, 1);
assert.equal(update.booksRef.current[0].work.seriesName, 'Boundary Fixture Saga');
assert.equal(update.booksRef.current[0].work.seriesOrder, 1);
assert.equal(update.booksRef.current[0].editions, seedBook.editions);
assert.equal(update.booksRef.current[1], otherBook);
const roster = update.registry.begin().retain(fixtureCandidate(2));
update.dispatch('connect', { books: [{ bookId: otherBook.id, candidateRef: roster.candidateRef }] });
assert.equal(update.state.commits, 2);
assert.equal(update.booksRef.current[1].work.seriesOrder, 2);
update.cleanup();

// Storage failure keeps the canonical state and the reference available for
// a deliberate retry. No single-use consumption occurs before a successful save.
const failure = createHarness();
const retryRef = failure.registry.begin().retain(fixtureCandidate()).candidateRef;
const failureBefore = failure.booksRef.current;
failure.state.failCommit = true;
failure.dispatch('save', { candidateRefs: [retryRef] });
assert.equal(failure.booksRef.current, failureBefore);
assert.equal(failure.state.commits, 0);
assert.ok(failure.registry.resolveAdds([retryRef]));
failure.state.failCommit = false;
failure.dispatch('save', { candidateRefs: [retryRef] });
assert.equal(failure.state.commits, 1);
failure.cleanup();

// The account guard rejects an old handler even before React runs its cleanup.
const account = createHarness({ books: [libraryBook()] });
const accountRef = account.registry.begin().retain(fixtureCandidate(2)).candidateRef;
const connectionRef = account.registry.begin().retain(fixtureCandidate()).candidateRef;
account.detectiveAccountRef.current = { ownerUid: 'different-owner', isAuthReady: true };
account.dispatch('save', { candidateRefs: [accountRef] });
account.dispatch('apply', { bookId: account.booksRef.current[0].id, candidateRef: connectionRef });
account.dispatch('connect', { books: [{ bookId: account.booksRef.current[0].id, candidateRef: connectionRef }] });
assert.equal(account.state.attempts, 0);
account.detectiveAccountRef.current = { ownerUid: 'boundary-owner', isAuthReady: false };
account.dispatch('save', { candidateRefs: [accountRef] });
assert.equal(account.state.attempts, 0);
account.cleanup();
assert.equal(account.registry.resolveAdds([accountRef]), null);
assert.equal(account.activeEvents.size, 0);

for (const options of [{ available: false }, { ready: false }]) {
  const gated = createHarness(options);
  assert.equal(gated.activeEvents.size, 0);
  const reference = gated.registry.begin().retain(fixtureCandidate()).candidateRef;
  gated.dispatch('save', { candidateRefs: [reference] });
  assert.equal(gated.state.attempts, 0);
  gated.cleanup();
}

// Review navigation still opens ordinary Add Book without an automatic write.
const manual = createHarness();
manual.dispatch('add', { title: 'The Amber Gate', author: 'Rowan Vale' });
assert.equal(manual.state.query, 'The Amber Gate Rowan Vale');
assert.equal(manual.state.addOpen, true);
assert.equal(manual.state.attempts, 0);
manual.cleanup();

console.log('Detective App event provenance and canonical save regressions passed.');
