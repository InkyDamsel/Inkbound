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
  if (error instanceof Error && /returned (401|403)\b/.test(error.message)) return 'access-denied';
  return 'upstream-failure';
}
export function hardcoverResultStatus(reasons: readonly string[], groupCount: number) {
  const rateLimited = reasons.includes('rate-limited');
  return {
    providerStatus: rateLimited && groupCount === 0 ? 'rate-limited' as const
      : reasons.length ? 'partial' as const : 'ok' as const,
    providerErrorCode: rateLimited ? 'rate-limited' : reasons[0],
  };
}
