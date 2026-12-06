import assert from 'node:assert/strict';
import {
  createDetectiveServerScope,
  DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS,
  DETECTIVE_SERVER_DEADLINE_MS,
  DETECTIVE_SERVER_REQUEST_LIMITS,
  DETECTIVE_UPSTREAM_REQUEST_TIMEOUT_MS,
  mapDetectiveWithConcurrency,
  DetectiveServerScopeError,
} from '../functions/src/seriesDetectiveServerScope.js';
import { hardcoverFailureCode, hardcoverShouldStop, hardcoverResultStatus } from '../functions/src/seriesDetectiveHardcoverDiagnostics.js';

const okFetch: typeof fetch = async () => new Response('ok', { status: 200 });
const budget = createDetectiveServerScope('hardcover', {
  deadlineMs: 1000, requestTimeoutMs: 100, maxRequests: 2, fetchImpl: okFetch,
});
await budget.fetch('https://fixture.invalid/one');
await budget.fetch('https://fixture.invalid/two');
assert.equal(budget.requestCount, 2);
await assert.rejects(budget.fetch('https://fixture.invalid/three'), { code: 'request-limit-exceeded' });
assert.equal(budget.stopReason, 'request-limit-exceeded');
await assert.rejects(budget.fetch('https://fixture.invalid/four'), { code: 'request-limit-exceeded' });
budget.dispose();

const pendingFetch: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
  const signal = init?.signal;
  if (signal?.aborted) {
    reject(new DOMException('Aborted', 'AbortError'));
    return;
  }
  signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
});
const requestTimeout = createDetectiveServerScope('google-books', {
  deadlineMs: 1000, requestTimeoutMs: 20, maxRequests: 2, fetchImpl: pendingFetch,
});
const concurrentTimeouts = await Promise.allSettled([
  requestTimeout.fetch('https://fixture.invalid/slow-one'),
  requestTimeout.fetch('https://fixture.invalid/slow-two'),
]);
assert.equal(concurrentTimeouts.filter((result) => result.status === 'rejected').length, 2);
for (const result of concurrentTimeouts) {
  if (result.status === 'rejected') assert.equal(result.reason?.code, 'request-timeout');
}
assert.equal(requestTimeout.stopReason, 'request-timeout');
assert.equal(requestTimeout.requestCount, 2);
await assert.rejects(requestTimeout.fetch('https://fixture.invalid/after-timeout'), { code: 'request-timeout' });
requestTimeout.dispose();

const bodyFetch: typeof fetch = async (_input, init) => new Response(new ReadableStream({
  start(controller) {
    init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Body aborted', 'AbortError')), { once: true });
  },
}));
const bodyDeadline = createDetectiveServerScope('google-books', {
  deadlineMs: 25, requestTimeoutMs: 500, maxRequests: 1, fetchImpl: bodyFetch,
});
const pendingBody = await bodyDeadline.fetch('https://fixture.invalid/body');
await assert.rejects(pendingBody.text());
assert.equal(bodyDeadline.stopReason, 'deadline-exceeded');
bodyDeadline.dispose();

const deadline = createDetectiveServerScope('penguin-random-house', {
  deadlineMs: 25, requestTimeoutMs: 500, maxRequests: 2, fetchImpl: pendingFetch,
});
await assert.rejects(deadline.fetch('https://fixture.invalid/hang'), { code: 'deadline-exceeded' });
assert.equal(deadline.stopReason, 'deadline-exceeded');
assert.equal(deadline.requestCount, 1);
await assert.rejects(deadline.fetch('https://fixture.invalid/late'), { code: 'deadline-exceeded' });
deadline.dispose();

const sleeping = createDetectiveServerScope('google-books', {
  deadlineMs: 15, requestTimeoutMs: 500, maxRequests: 2, fetchImpl: okFetch,
});
await assert.rejects(sleeping.sleep(100), { code: 'deadline-exceeded' });
assert.equal(sleeping.stopReason, 'deadline-exceeded');
sleeping.dispose();

let active = 0;
let maximumActive = 0;
const mapped = await mapDetectiveWithConcurrency(Array.from({ length: 12 }, (_, index) => index), 3, async (value) => {
  active += 1;
  maximumActive = Math.max(maximumActive, active);
  await new Promise((resolve) => setTimeout(resolve, 4));
  active -= 1;
  return value * 2;
});
assert.deepEqual(mapped, Array.from({ length: 12 }, (_, index) => index * 2));
assert.equal(maximumActive, 3);
await assert.rejects(mapDetectiveWithConcurrency([1], 0, async (value) => value), RangeError);

assert.equal(DETECTIVE_SERVER_DEADLINE_MS, 9000);
assert.equal(DETECTIVE_UPSTREAM_REQUEST_TIMEOUT_MS, 3500);
assert.equal(DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS, 15);
assert.deepEqual(DETECTIVE_SERVER_REQUEST_LIMITS, {
  hardcover: 48, 'google-books': 24, 'penguin-random-house': 40,
});
for (const code of ['deadline-exceeded', 'request-timeout', 'request-limit-exceeded'] as const) {
  const error = new DetectiveServerScopeError(code);
  assert.equal(hardcoverFailureCode(error), code);
  assert.equal(hardcoverShouldStop(code), true);
  assert.deepEqual(hardcoverResultStatus([code], 2), {
    providerStatus: 'partial', providerErrorCode: code,
  });
}
console.log('Detective server deadline, cancellation, request-budget and concurrency regressions passed.');
