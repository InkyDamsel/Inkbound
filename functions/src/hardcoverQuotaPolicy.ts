// Pure experimental policy. Units are top-level GraphQL fields, not HTTP calls.
export type HardcoverLane = 'search' | 'detective';
export type HardcoverQuotaCode = 'local-quota-exhausted' | 'quota-unavailable';
export class HardcoverQuotaError extends Error {
  constructor(public readonly code: HardcoverQuotaCode) {
    super(code === 'local-quota-exhausted' ? 'Local Hardcover quota exhausted.' : 'Local Hardcover quota unavailable.');
    this.name = 'HardcoverQuotaError';
  }
}
export const HARDCOVER_QUOTA_LIMITS = {
  burst: 6, minute: 45, day: 4000,
  detectiveBurst: 4, detectiveMinute: 20, detectiveDay: 1000,
} as const;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
type Reservation = { at: number; cost: number; lane: HardcoverLane };
// Integer credit scale: 12,000 credits per unit. Refill at 9 credits/ms
// (45 units/min) globally and 4 credits/ms (20/min) for the optional lane.
const CREDIT = 12_000;
const GLOBAL_REFILL_PER_MS = 9;
const DETECTIVE_REFILL_PER_MS = 4;
const GLOBAL_CAP = HARDCOVER_QUOTA_LIMITS.burst * CREDIT;
const DETECTIVE_CAP = HARDCOVER_QUOTA_LIMITS.detectiveBurst * CREDIT;
export type HardcoverQuotaState = {
  version: 1; cooldownUntil: number; events: Reservation[];
  refilledAt: number; globalCredits: number; detectiveCredits: number;
};

export function hardcoverQuotaExperimentEnabled(env: Record<string, string | undefined>): boolean {
  return env.HARDCOVER_QUOTA_EXPERIMENT === 'true'
    && env.FUNCTIONS_EMULATOR === 'true'
    && (env.GCLOUD_PROJECT ?? env.GOOGLE_CLOUD_PROJECT) === 'demo-inkbound';
}
export function hardcoverQuotaLocalHost(host?: string): boolean {
  return /^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(host ?? '');
}

// Reviewed fixed query templates only. A new operation must declare its cost
// here and pass the source coverage test before it can use this experiment.
const operations: Readonly<Record<HardcoverLane, Readonly<Record<string, number>>>> = {
  search: { SearchBooks: 1, SearchAuthors: 1, ResolveAuthors: 1, AuthorBooks: 1, SearchBookDetails: 2 },
  detective: { SeriesDetectiveSearch: 1, SeriesDetectiveWorkDetails: 1, SeriesDetectiveDetails: 2,
    SeriesDetectiveRoster: 1, SeriesDetectiveRepresentativeEditions: 1, SeriesDetectiveInitialEditions: 1,
    SeriesDetectiveExpandedEditions: 1, SeriesDetectiveOwnedIsbnEditions: 1 },
};
export function hardcoverOperationCost(lane: HardcoverLane, query: string): number {
  const name = /^\s*query\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(query)?.[1];
  const known = operations[lane];
  if (!name || !Object.prototype.hasOwnProperty.call(known, name)) throw new HardcoverQuotaError('quota-unavailable');
  return known[name];
}

const validTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const validCost = (value: unknown): value is number => value === 1 || value === 2;

// Invalid persisted state is never silently replaced with an empty budget.
export function readHardcoverQuotaState(raw: unknown, now: number): HardcoverQuotaState {
  if (!validTime(now)) throw new HardcoverQuotaError('quota-unavailable');
  if (raw === undefined) return { version: 1, cooldownUntil: 0, events: [], refilledAt: now, globalCredits: GLOBAL_CAP, detectiveCredits: DETECTIVE_CAP };
  if (!raw || typeof raw !== 'object') throw new HardcoverQuotaError('quota-unavailable');
  const state = raw as Partial<HardcoverQuotaState>;
  if (state.version !== 1 || !validTime(state.cooldownUntil)
    || !validTime(state.refilledAt) || state.refilledAt > now
    || !validTime(state.globalCredits) || state.globalCredits > GLOBAL_CAP
    || !validTime(state.detectiveCredits) || state.detectiveCredits > DETECTIVE_CAP
    || !Array.isArray(state.events)
    || state.events.length > HARDCOVER_QUOTA_LIMITS.day
    || !state.events.every((event) => event && validTime(event.at) && event.at <= now
      && validCost(event.cost) && (event.lane === 'search' || event.lane === 'detective'))) {
    throw new HardcoverQuotaError('quota-unavailable');
  }
  // Cap elapsed time before multiplication to keep arithmetic bounded.
  const elapsed = Math.min(DAY, now - state.refilledAt);
  return { version: 1, cooldownUntil: state.cooldownUntil,
    events: state.events.filter((event) => now - event.at < DAY),
    refilledAt: now,
    globalCredits: Math.min(GLOBAL_CAP, state.globalCredits + elapsed * GLOBAL_REFILL_PER_MS),
    detectiveCredits: Math.min(DETECTIVE_CAP, state.detectiveCredits + elapsed * DETECTIVE_REFILL_PER_MS) };
}

export function reserveHardcoverQuotaState(raw: unknown, now: number, lane: HardcoverLane, cost: number): HardcoverQuotaState {
  if (!validCost(cost) || (lane !== 'search' && lane !== 'detective')) throw new HardcoverQuotaError('quota-unavailable');
  const state = readHardcoverQuotaState(raw, now);
  const sum = (window: number, onlyDetective = false) => state.events.reduce((total, event) =>
    total + (now - event.at < window && (!onlyDetective || event.lane === 'detective') ? event.cost : 0), 0);
  const cap = HARDCOVER_QUOTA_LIMITS;
  if (now < state.cooldownUntil || state.globalCredits < cost * CREDIT
    || (lane === 'detective' && state.detectiveCredits < cost * CREDIT)
    || sum(SECOND) + cost > cap.burst || sum(MINUTE) + cost > cap.minute || sum(DAY) + cost > cap.day
    || (lane === 'detective' && (sum(SECOND, true) + cost > cap.detectiveBurst
      || sum(MINUTE, true) + cost > cap.detectiveMinute || sum(DAY, true) + cost > cap.detectiveDay))) {
    throw new HardcoverQuotaError('local-quota-exhausted');
  }
  return { ...state,
    globalCredits: state.globalCredits - cost * CREDIT,
    detectiveCredits: state.detectiveCredits - (lane === 'detective' ? cost * CREDIT : 0),
    events: [...state.events, { at: now, cost, lane }] };
}

export function recordHardcoverQuotaCooldown(raw: unknown, now: number, retryAt: number): HardcoverQuotaState {
  const state = readHardcoverQuotaState(raw, now);
  if (!validTime(retryAt)) throw new HardcoverQuotaError('quota-unavailable');
  return { ...state, cooldownUntil: Math.max(state.cooldownUntil, now + MINUTE, retryAt) };
}
