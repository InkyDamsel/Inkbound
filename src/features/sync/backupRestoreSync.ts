/** A restore is one explicit reader action, even when its records are older. */
export const BACKUP_RESTORE_STATE_EVENT = 'inkbound:backup-restore-state';

let restoring = false;
let restoreRevision = 0;

const notify = () => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(BACKUP_RESTORE_STATE_EVENT));
  }
};

/** Invalidate work started before the restore, including already awaited reads. */
export function beginBackupRestore(): () => void {
  if (restoring) throw new Error('A backup restore is already in progress.');
  restoring = true;
  restoreRevision += 1;
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    restoring = false;
    restoreRevision += 1;
    notify();
  };
}

export const isBackupRestoreInProgress = () => restoring;
export const getBackupRestoreRevision = () => restoreRevision;
export const isCurrentBackupRestoreRevision = (revision: number) =>
  !restoring && revision === restoreRevision;

export interface BackupRestoreStampedRecord {
  backupRestoredAt?: string;
}

const restoreMillis = (value?: string): number => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Crossing a restore boundary replaces the entire record. Metadata, quote, loan,
 * or edition recovery must not fill a deliberately restored/cleared field from
 * the superseded record. Within one restore generation normal edit rules apply.
 * Undefined means there is no restore-generation conflict to resolve.
 */
export function chooseBackupRestoreRecord<T extends BackupRestoreStampedRecord>(
  current: T | undefined,
  incoming: T,
): T | undefined {
  if (!current) return undefined;
  const currentRestore = restoreMillis(current.backupRestoredAt);
  const incomingRestore = restoreMillis(incoming.backupRestoredAt);
  if (currentRestore === incomingRestore) return undefined;
  return currentRestore > incomingRestore ? current : incoming;
}

export interface BackupRestorePendingMutation {
  backupRestoreId?: string;
  clientUpdatedAt?: string;
}

export function isPendingBackupRestore(mutation?: BackupRestorePendingMutation): boolean {
  return typeof mutation?.backupRestoreId === 'string' && mutation.backupRestoreId.length > 0;
}

/** Re-queue the same explicit restore if an obsolete writer reaches cloud later. */
export function createBackupRestoreReplayMutation<T extends BackupRestoreStampedRecord>(record: T) {
  return {
    operation: 'upsert' as const,
    data: record,
    clientUpdatedAt: new Date().toISOString(),
    capturedAfterCloudReconcile: true as const,
    backupRestoreId: `restore-generation:${record.backupRestoredAt}`,
  };
}

/** Restore intent cannot be discarded merely because an old baseline matches. */
export function shouldRemoveSyncUpsertAsNoOp(
  mutation: BackupRestorePendingMutation,
  baselineFingerprint: string | undefined,
  nextFingerprint: string,
): boolean {
  return !isPendingBackupRestore(mutation) && baselineFingerprint === nextFingerprint;
}

export interface BackupRestoreThemePending extends BackupRestorePendingMutation {
  theme: 'dark' | 'light';
  clientUpdatedAt: string;
  backupRestoreId: string;
}

export const backupRestoreThemePendingKey = (uid: string) =>
  `inkbound_backup_restore_theme_pending_${uid}_v1`;
