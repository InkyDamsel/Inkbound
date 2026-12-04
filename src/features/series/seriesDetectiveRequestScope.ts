/** A single deadline for a user-triggered discovery, not one timeout per query.
 * Completed tasks remain usable; unfinished tasks settle to typed partial
 * results. Firebase callable requests may continue remotely after the client
 * stops waiting. No queued work is started after the scope closes. */
export const DETECTIVE_DISCOVERY_DEADLINE_MS = 12000;
export type DetectiveRequestFailure = 'timed-out' | 'cancelled' | 'request-failed';

export function createDetectiveRequestScope(parent?: AbortSignal, timeoutMs = DETECTIVE_DISCOVERY_DEADLINE_MS) {
  const controller = new AbortController();
  let reason: DetectiveRequestFailure = 'cancelled';
  const cancel = () => { reason = 'cancelled'; controller.abort(); };
  if (parent?.aborted) cancel();
  else parent?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => { reason = 'timed-out'; controller.abort(); }, timeoutMs);
  const signal = controller.signal;
  const run = <T>(work: (signal: AbortSignal) => Promise<T>, fallback: (reason: DetectiveRequestFailure) => T): Promise<T> => {
    if (signal.aborted) return Promise.resolve(fallback(reason));
    return new Promise<T>((resolve) => {
      let finished = false;
      const settle = (value: T) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const onAbort = () => { if (!finished) settle(fallback(reason)); };
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve().then(() => {
        if (signal.aborted) return;
        return work(signal).then(
          (value) => settle(value),
          () => { if (!finished) settle(fallback(signal.aborted ? reason : 'request-failed')); },
        );
      }).catch(() => { if (!finished) settle(fallback(signal.aborted ? reason : 'request-failed')); });
    });
  };
  return { signal, run, dispose: () => {
    clearTimeout(timer);
    parent?.removeEventListener('abort', cancel);
    if (!signal.aborted) cancel();
  }};
}
