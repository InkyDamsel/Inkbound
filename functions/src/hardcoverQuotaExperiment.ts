import { getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  HardcoverQuotaError, hardcoverQuotaExperimentEnabled, hardcoverQuotaLocalHost,
  hardcoverOperationCost, reserveHardcoverQuotaState, recordHardcoverQuotaCooldown,
  type HardcoverLane,
} from './hardcoverQuotaPolicy.js';

const DOCUMENT = 'internalProviderQuota/hardcover';

// No production state or reads: only an explicitly enabled demo emulator.
function quotaDocument() {
  if (!hardcoverQuotaLocalHost(process.env.FIRESTORE_EMULATOR_HOST)) {
    throw new HardcoverQuotaError('quota-unavailable');
  }
  const app = getApp();
  if (app.options.projectId && app.options.projectId !== 'demo-inkbound') {
    throw new HardcoverQuotaError('quota-unavailable');
  }
  return getFirestore(app).doc(DOCUMENT);
}

export async function reserveHardcoverBudget(lane: HardcoverLane, query: string, clock: () => number = Date.now): Promise<void> {
  if (!hardcoverQuotaExperimentEnabled(process.env)) return;
  const cost = hardcoverOperationCost(lane, query);
  try {
    const ref = quotaDocument();
    await ref.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const next = reserveHardcoverQuotaState(snapshot.data(), clock(), lane, cost);
      transaction.set(ref, next);
    });
  } catch (error) {
    if (error instanceof HardcoverQuotaError) throw error;
    throw new HardcoverQuotaError('quota-unavailable');
  }
}

// Reserve before the external request, outside the transaction. Never refund
// uncertain sends or retry an upstream request from inside a transaction.
export async function recordSharedHardcoverCooldown(retryAt: number): Promise<void> {
  if (!hardcoverQuotaExperimentEnabled(process.env)) return;
  try {
    const ref = quotaDocument();
    await ref.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      transaction.set(ref, recordHardcoverQuotaCooldown(snapshot.data(), Date.now(), retryAt));
    });
  } catch {
    // Existing per-instance cooldown remains active. Do not log credentials,
    // catalog responses, or Firestore internals.
    console.warn('Hardcover shared cooldown could not be recorded.');
  }
}
