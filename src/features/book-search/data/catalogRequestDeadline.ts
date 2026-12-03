/**
 * A failed/late protected catalog request is not a successful empty result.
 * Keep this helper free of Firebase/React dependencies so its behavior can be tested.
 */
export class CatalogRequestTimeout extends Error {
  constructor(provider: string) {
    super(provider + ' did not respond before the request deadline.');
    this.name = 'CatalogRequestTimeout';
  }
}

export function requireCatalogResponse<T>(provider: string, request: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new CatalogRequestTimeout(provider));
    }, ms);
    request.then(
      (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } },
      (error) => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } },
    );
  });
}

// A native callable must use the same Firebase JS attestation path as the
// callable itself. Retry only an explicit auth rejection, once, and never
// start another network request after the original deadline or cancellation.
export async function requestProtectedCatalog<T>(options: {
  native: boolean;
  verifyNative: (forceRefresh: boolean) => Promise<unknown>;
  invoke: (remainingMs: number) => Promise<T>;
  deadlineMs: number;
  signal?: AbortSignal;
}): Promise<T> {
  const deadline = Date.now() + options.deadlineMs;
  const remaining = () => {
    if (options.signal?.aborted) throw new DOMException('Search aborted', 'AbortError');
    const ms = deadline - Date.now();
    if (ms <= 0) throw new CatalogRequestTimeout('Protected catalog');
    return ms;
  };
  const verify = async (forceRefresh: boolean) => {
    const budget = Math.min(8000, remaining());
    await requireCatalogResponse('Native Firebase verification', options.verifyNative(forceRefresh), budget);
    remaining();
  };
  const invoke = async () => {
    const budget = remaining();
    const result = await requireCatalogResponse('Protected catalog', options.invoke(budget), budget);
    remaining();
    return result;
  };
  if (options.native) await verify(false);
  try {
    return await invoke();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (!options.native || code !== 'functions/unauthenticated') throw error;
    remaining();
    await verify(true);
    return invoke();
  }
}

// Fixed diagnostic categories only. Never display raw URLs, tokens or backend messages.
export function catalogFailureReason(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/cooling down|breaker active/i.test(message)) return 'provider cooldown';
  const status = message.match(/Google Books (?:returned|search failed \()(400|401|403|429|500|502|503|504)\b/i)
    ?? message.match(/Google Books returned (400|401|403|429|500|502|503|504)\b/i);
  if (status) return 'upstream HTTP ' + status[1];
  if (/not configured/i.test(message) && /Google Books/i.test(message)) return 'server configuration';
  if (/App Check.*not initialized/i.test(message)) return 'device verification not initialized';
  if (error instanceof CatalogRequestTimeout || /deadline|timed out/i.test(message)) return 'request timeout';
  if (code === 'functions/unauthenticated' || /functions\/unauthenticated/.test(message)) return 'authentication rejected';
  if (code === 'functions/permission-denied' || /functions\/permission-denied/.test(message)) return 'permission denied';
  if (code === 'functions/resource-exhausted' || /functions\/resource-exhausted/.test(message)) return 'quota exhausted';
  if (code === 'functions/unavailable' || /functions\/unavailable/.test(message)) return 'protected service unavailable';
  if (code === 'functions/failed-precondition' || /functions\/failed-precondition/.test(message)) return 'service precondition failed';
  if (code === 'functions/internal' || /functions\/internal/.test(message)) return 'protected service error';
  if (code.startsWith('appCheck/') || /appCheck\//.test(message)) return 'device verification failed';
  return 'request failed';
}
