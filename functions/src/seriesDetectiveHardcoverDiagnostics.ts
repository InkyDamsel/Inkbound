import { HardcoverQuotaError } from './hardcoverQuotaPolicy.js';
import { DetectiveServerScopeError } from './seriesDetectiveServerScope.js';

// Detective-only cooldown. Warm-instance state is NOT an account-wide limiter.
export class HardcoverRateLimitError extends Error {
  constructor(public readonly retryAt: number) {
    super('Hardcover rate limited.');
    this.name = 'HardcoverRateLimitError';
  }
}
export function hardcoverRetryAt(value: string | null, now: number): number {
  const header = value?.trim();
  const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : NaN;
  const date = header && !/^\d+$/.test(header) ? Date.parse(header) : NaN;
  const candidate = Number.isFinite(delay) ? now + delay : date;
  return Number.isFinite(candidate) ? Math.max(now + 60_000, candidate) : now + 60_000;
}
export function createHardcoverCooldown(clock: () => number = Date.now) {
  let retryAt = 0;
  return {
    assertAvailable() {
      if (clock() < retryAt) throw new HardcoverRateLimitError(retryAt);
    },
    recordRateLimit(retryAfter: string | null) {
      retryAt = Math.max(retryAt, hardcoverRetryAt(retryAfter, clock()));
      return new HardcoverRateLimitError(retryAt);
    },
  };
}
export function hardcoverFailureCode(error: unknown): string {
  if (error instanceof HardcoverRateLimitError) return 'rate-limited';
  if (error instanceof HardcoverQuotaError) return error.code;
  if (error instanceof DetectiveServerScopeError) return error.code;
  if (error instanceof Error && /returned (401|403)\b/.test(error.message)) return 'access-denied';
  return 'upstream-failure';
}
export const hardcoverIsRateLimit = (code: string): boolean =>
  code === 'rate-limited' || code === 'local-quota-exhausted';
export const hardcoverShouldStop = (code: string): boolean =>
  hardcoverIsRateLimit(code) || code === 'access-denied' || code === 'quota-unavailable'
  || code === 'deadline-exceeded' || code === 'request-timeout' || code === 'request-limit-exceeded';

export function hardcoverResultStatus(reasons: readonly string[], groupCount: number) {
  const rateLimited = reasons.find(hardcoverIsRateLimit);
  const unavailable = reasons.includes('quota-unavailable');
  return {
    providerStatus: rateLimited && groupCount === 0 ? 'rate-limited' as const
      : unavailable && groupCount === 0 ? 'unavailable' as const
      : reasons.length ? 'partial' as const : 'ok' as const,
    providerErrorCode: reasons.includes('rate-limited') ? 'rate-limited' : rateLimited ?? (unavailable ? 'quota-unavailable' : reasons[0]),
  };
}
