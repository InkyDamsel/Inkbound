export type DetectiveProvider = 'hardcover' | 'google-books' | 'penguin-random-house';
export type DetectiveServerStopReason = 'deadline-exceeded' | 'request-timeout' | 'request-limit-exceeded';

export const DETECTIVE_SERVER_DEADLINE_MS = 9_000;
export const DETECTIVE_UPSTREAM_REQUEST_TIMEOUT_MS = 3_500;
export const DETECTIVE_SERVER_CALLABLE_TIMEOUT_SECONDS = 15;
export const DETECTIVE_SERVER_REQUEST_LIMITS: Readonly<Record<DetectiveProvider, number>> = {
  hardcover: 48,
  'google-books': 24,
  'penguin-random-house': 40,
};

export class DetectiveServerScopeError extends Error {
  constructor(public readonly code: DetectiveServerStopReason) {
    super(code);
    this.name = 'DetectiveServerScopeError';
  }
}

export interface DetectiveServerScope {
  readonly signal: AbortSignal;
  readonly provider: DetectiveProvider;
  readonly stopReason: DetectiveServerStopReason | undefined;
  readonly requestCount: number;
  readonly elapsedMs: number;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  sleep(ms: number): Promise<void>;
  assertOpen(): void;
  dispose(): void;
}

export function createDetectiveServerScope(
  provider: DetectiveProvider,
  options: {
    deadlineMs?: number;
    requestTimeoutMs?: number;
    maxRequests?: number;
    clock?: () => number;
    fetchImpl?: typeof fetch;
  } = {},
): DetectiveServerScope {
  const clock = options.clock ?? Date.now;
  const startedAt = clock();
  const deadlineMs = options.deadlineMs ?? DETECTIVE_SERVER_DEADLINE_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DETECTIVE_UPSTREAM_REQUEST_TIMEOUT_MS;
  const maxRequests = options.maxRequests ?? DETECTIVE_SERVER_REQUEST_LIMITS[provider];
  const fetchImpl = options.fetchImpl ?? fetch;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0
    || !Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0
    || !Number.isSafeInteger(maxRequests) || maxRequests <= 0) {
    throw new RangeError('Invalid Series Detective server request scope limits.');
  }

  const deadlineAt = startedAt + deadlineMs;
  const controller = new AbortController();
  let stopped: DetectiveServerStopReason | undefined;
  let closed = false;
  let requests = 0;
  const stop = (reason: DetectiveServerStopReason) => {
    if (stopped) return;
    stopped = reason;
    if (reason === 'deadline-exceeded' || reason === 'request-limit-exceeded') controller.abort();
  };
  const deadlineTimer = setTimeout(() => stop('deadline-exceeded'), deadlineMs);

  const assertOpen = () => {
    if (closed) throw new DetectiveServerScopeError('deadline-exceeded');
    if (!stopped && clock() >= deadlineAt) stop('deadline-exceeded');
    if (stopped) throw new DetectiveServerScopeError(stopped);
  };

  const scope: DetectiveServerScope = {
    provider,
    signal: controller.signal,
    get stopReason() { return stopped; },
    get requestCount() { return requests; },
    get elapsedMs() { return Math.max(0, clock() - startedAt); },
    assertOpen,
    async fetch(input, init = {}) {
      assertOpen();
      if (requests >= maxRequests) {
        stop('request-limit-exceeded');
        throw new DetectiveServerScopeError('request-limit-exceeded');
      }
      requests += 1;

      const remaining = deadlineAt - clock();
      if (remaining <= 0) {
        stop('deadline-exceeded');
        throw new DetectiveServerScopeError('deadline-exceeded');
      }
      const requestController = new AbortController();
      const callerSignal = init.signal;
      let requestTimedOut = false;
      const abortForScope = () => requestController.abort();
      const abortForCaller = () => requestController.abort();
      if (controller.signal.aborted) abortForScope();
      else controller.signal.addEventListener('abort', abortForScope, { once: true });
      if (callerSignal?.aborted) abortForCaller();
      else callerSignal?.addEventListener('abort', abortForCaller, { once: true });
      const requestTimer = setTimeout(() => {
        requestTimedOut = true;
        requestController.abort();
      }, Math.max(1, Math.min(requestTimeoutMs, remaining)));

      try {
        if (requestController.signal.aborted) {
          if (stopped) throw new DetectiveServerScopeError(stopped);
          if (callerSignal?.aborted) throw new Error('Series Detective upstream request cancelled.');
        }
        const response = await fetchImpl(input, { ...init, signal: requestController.signal });
        if (stopped) throw new DetectiveServerScopeError(stopped);
        if (requestTimedOut) {
          if (clock() >= deadlineAt) {
            stop('deadline-exceeded');
            throw new DetectiveServerScopeError('deadline-exceeded');
          }
          throw new DetectiveServerScopeError('request-timeout');
        }
        if (callerSignal?.aborted) throw new Error('Series Detective upstream request cancelled.');
        return response;
      } catch (error) {
        if (stopped) throw new DetectiveServerScopeError(stopped);
        if (callerSignal?.aborted) throw error;
        if (requestTimedOut) {
          if (clock() >= deadlineAt) {
            stop('deadline-exceeded');
            throw new DetectiveServerScopeError('deadline-exceeded');
          }
          throw new DetectiveServerScopeError('request-timeout');
        }
        if (controller.signal.aborted) throw new DetectiveServerScopeError('deadline-exceeded');
        throw error;
      } finally {
        clearTimeout(requestTimer);
        controller.signal.removeEventListener('abort', abortForScope);
        callerSignal?.removeEventListener('abort', abortForCaller);
      }
    },
    async sleep(ms) {
      assertOpen();
      if (!Number.isFinite(ms) || ms < 0) throw new RangeError('Invalid Series Detective retry delay.');
      const remaining = deadlineAt - clock();
      if (remaining <= 0 || ms >= remaining) {
        await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, remaining)));
        stop('deadline-exceeded');
        throw new DetectiveServerScopeError('deadline-exceeded');
      }
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DetectiveServerScopeError(stopped ?? 'deadline-exceeded'));
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });
      assertOpen();
    },
    dispose() {
      if (closed) return;
      closed = true;
      clearTimeout(deadlineTimer);
      controller.abort();
    },
  };
  return scope;
}

export async function mapDetectiveWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError('Series Detective concurrency must be a positive integer.');
  }
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function detectiveServerScopeErrorCode(error: unknown): string | undefined {
  return error instanceof DetectiveServerScopeError ? error.code : undefined;
}
