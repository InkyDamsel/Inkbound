import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, LoaderCircle, Upload } from 'lucide-react';
import {
  MAX_BACKUP_FILE_BYTES,
  parseInkboundBackup,
  planBackupRestore,
  type BackupRestoreMode,
  type ValidatedInkboundBackup,
} from '../features/export/backupRestoreValidation';
import type { ReadingSession, UserBookRecord } from '../types';

export interface BackupRestorePanelProps {
  books: UserBookRecord[];
  sessions: ReadingSession[];
  accountId: string | null;
  onRestoreBackup: (backup: ValidatedInkboundBackup, mode: BackupRestoreMode) => Promise<void>;
  onDownloadRestoreSafetyBackup: () => Promise<void>;
  hasRestoreSafetyBackup: boolean;
  restoreBlockedReason?: string;
}

const REPLACE_CONFIRMATION = 'RESTORE MY BACKUP';
const number = (value: number) => value.toLocaleString();

interface SelectedBackup {
  backup: ValidatedInkboundBackup;
  filename: string;
  accountId: string | null;
}

/** File selection and review are read-only. The app owns the restore transaction. */
export function BackupRestorePanel({
  books,
  sessions,
  accountId,
  onRestoreBackup,
  onDownloadRestoreSafetyBackup,
  hasRestoreSafetyBackup,
  restoreBlockedReason,
}: BackupRestorePanelProps) {
  const [selected, setSelected] = useState<SelectedBackup | null>(null);
  const [mode, setMode] = useState<BackupRestoreMode>('merge');
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [readingFile, setReadingFile] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [downloadingSafetyCopy, setDownloadingSafetyCopy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [libraryChanged, setLibraryChanged] = useState(false);
  const [removalPreviewLimit, setRemovalPreviewLimit] = useState(50);
  const fileInput = useRef<HTMLInputElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const resultMessage = useRef<HTMLParagraphElement>(null);
  const readSequence = useRef(0);
  const mounted = useRef(true);
  const submitting = useRef(false);
  const currentAccount = useRef(accountId);
  const previousAccount = useRef(accountId);
  const reviewedCollections = useRef({ books, sessions });
  currentAccount.current = accountId;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readSequence.current += 1;
    };
  }, []);

  useEffect(() => {
    if (previousAccount.current === accountId) return;
    previousAccount.current = accountId;
    readSequence.current += 1;
    setReadingFile(false);
    setSelected(null);
    setAcknowledged(false);
    setConfirmation('');
    setSuccess('');
    setError('Your account changed. Choose the backup again to review it for this account.');
  }, [accountId]);

  useEffect(() => {
    const changed = reviewedCollections.current.books !== books || reviewedCollections.current.sessions !== sessions;
    reviewedCollections.current = { books, sessions };
    if (!selected || !changed || restoring) return;
    // A cloud refresh or another edit invalidates an earlier deletion review.
    setAcknowledged(false);
    setConfirmation('');
    setLibraryChanged(true);
  }, [books, sessions, selected, restoring]);

  useEffect(() => {
    if (selected) previewHeading.current?.focus();
  }, [selected]);

  useEffect(() => {
    if (error || success) resultMessage.current?.focus();
  }, [error, success]);

  const preview = useMemo(() => {
    if (!selected || selected.accountId !== accountId) return null;
    try {
      return { plan: planBackupRestore(selected.backup, books, sessions, mode), error: '' };
    } catch (failure) {
      return { plan: null, error: failure instanceof Error ? failure.message : 'Inkbound could not prepare a safe restore preview.' };
    }
  }, [selected, accountId, books, sessions, mode]);

  const busy = readingFile || restoring || downloadingSafetyCopy;
  const confirmationMatches = mode === 'merge' || confirmation.trim() === REPLACE_CONFIRMATION;
  const canRestore = Boolean(selected && preview?.plan && acknowledged && confirmationMatches && !busy && !restoreBlockedReason);

  const clearReview = () => {
    readSequence.current += 1;
    setSelected(null);
    setReadingFile(false);
    setAcknowledged(false);
    setConfirmation('');
    setError('');
    setSuccess('');
    setLibraryChanged(false);
    setRemovalPreviewLimit(50);
    if (fileInput.current) fileInput.current.value = '';
    chooseButton.current?.focus();
  };

  const selectFile = async (file: File | undefined) => {
    if (!file || submitting.current) return;
    const requestId = ++readSequence.current;
    const selectedAccount = accountId;
    setSelected(null);
    setAcknowledged(false);
    setConfirmation('');
    setMode('merge');
    setError('');
    setSuccess('');
    setLibraryChanged(false);
    setRemovalPreviewLimit(50);
    setReadingFile(true);
    try {
      if (file.size > MAX_BACKUP_FILE_BYTES) {
        throw new Error(`This file is too large. Choose an Inkbound JSON backup smaller than ${Math.floor(MAX_BACKUP_FILE_BYTES / 1024 / 1024)} MB.`);
      }
      const contents = await file.text();
      if (!mounted.current || requestId !== readSequence.current || currentAccount.current !== selectedAccount) return;
      const backup = parseInkboundBackup(contents);
      setSelected({ backup, filename: file.name, accountId: selectedAccount });
    } catch (failure) {
      if (!mounted.current || requestId !== readSequence.current || currentAccount.current !== selectedAccount) return;
      setError(failure instanceof Error ? failure.message : 'Inkbound could not read this file. Choose a JSON backup exported from Inkbound.');
    } finally {
      if (mounted.current && requestId === readSequence.current) setReadingFile(false);
    }
  };

  const changeMode = (nextMode: BackupRestoreMode) => {
    setMode(nextMode);
    setAcknowledged(false);
    setConfirmation('');
    setError('');
  };

  const confirmRestore = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canRestore || !selected || submitting.current || selected.accountId !== currentAccount.current) return;
    submitting.current = true;
    const restoringAccount = selected.accountId;
    setRestoring(true);
    setError('');
    setSuccess('');
    try {
      await onRestoreBackup(selected.backup, mode);
      if (!mounted.current || currentAccount.current !== restoringAccount) return;
      setSelected(null);
      setAcknowledged(false);
      setConfirmation('');
      setSuccess(accountId
        ? 'Restore complete on this device. Account synchronization will continue when Inkbound is online. Your previous library is saved in the safety backup.'
        : 'Restore complete on this device. Your previous library is saved in the safety backup.');
    } catch (failure) {
      if (!mounted.current || currentAccount.current !== restoringAccount) return;
      setAcknowledged(false);
      setConfirmation('');
      setError(failure instanceof Error ? failure.message : 'Inkbound could not finish the restore. Review the message before trying again.');
    } finally {
      submitting.current = false;
      if (mounted.current) setRestoring(false);
    }
  };

  const downloadSafetyCopy = async () => {
    if (busy) return;
    const downloadingAccount = accountId;
    setDownloadingSafetyCopy(true);
    setError('');
    try {
      await onDownloadRestoreSafetyBackup();
    } catch (failure) {
      if (mounted.current && currentAccount.current === downloadingAccount) {
        setError(failure instanceof Error ? failure.message : 'Inkbound could not export the safety backup. Please try again.');
      }
    } finally {
      if (mounted.current) setDownloadingSafetyCopy(false);
    }
  };

  const plan = preview?.plan;

  return (
    <div className="mt-6 border-t border-[var(--ink-border-subtle)] pt-6" aria-busy={restoring}>
      <h3 className="font-serif text-xl text-[var(--ink-ivory)]">Restore JSON backup</h3>
      <p className="mt-2 text-sm leading-6 text-[var(--ink-muted)]">
        Choose a backup exported from Inkbound to recover books, editions, reading sessions, dates, progress, notes, and supported settings.
        You can review the changes before restoring.
      </p>
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose an Inkbound JSON backup"
        disabled={restoring}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          void selectFile(file);
        }}
      />
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <button
          ref={chooseButton}
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={restoring || downloadingSafetyCopy}
          className="quiet-shelf-secondary-action min-h-11 justify-center disabled:cursor-not-allowed disabled:opacity-45"
        >
          {readingFile ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Upload aria-hidden="true" className="h-4 w-4" />}
          {readingFile ? 'Reading backup…' : selected ? 'Choose another JSON backup' : 'Choose JSON backup'}
        </button>
        {(hasRestoreSafetyBackup || Boolean(success)) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void downloadSafetyCopy()}
            className="quiet-shelf-secondary-action min-h-11 justify-center disabled:cursor-not-allowed disabled:opacity-45"
          >
            {downloadingSafetyCopy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4" />}
            {downloadingSafetyCopy ? 'Preparing safety backup…' : 'Download previous safety backup'}
          </button>
        )}
      </div>

      {restoreBlockedReason && <p className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm leading-6 text-[var(--ink-ivory)]" role="status">{restoreBlockedReason}</p>}
      {(error || success) && (
        <p
          ref={resultMessage}
          tabIndex={-1}
          role={error ? 'alert' : 'status'}
          className={`mt-4 flex items-start gap-2 rounded-xl border p-4 text-sm leading-6 outline-none ${error ? 'border-[#c97b7b]/40 bg-[#c97b7b]/10 text-[var(--ink-ivory)]' : 'border-emerald-500/30 bg-emerald-500/10 text-[var(--ink-ivory)]'}`}
        >
          {error ? <AlertTriangle aria-hidden="true" className="mt-1 h-4 w-4 shrink-0" /> : <Check aria-hidden="true" className="mt-1 h-4 w-4 shrink-0" />}
          {error || success}
        </p>
      )}

      {selected && selected.accountId === accountId && (
        <form onSubmit={(event) => void confirmRestore(event)} className="mt-5 space-y-5 rounded-2xl border border-[var(--ink-border)] bg-[var(--ink-surface-soft)] p-4 sm:p-5">
          <div>
            <h4 ref={previewHeading} tabIndex={-1} className="font-semibold text-[var(--ink-ivory)] outline-none">Review your backup</h4>
            <p className="mt-1 break-all text-sm text-[var(--ink-muted)]">{selected.filename}</p>
            <p className="mt-1 text-sm text-[var(--ink-muted)]">Exported {new Date(selected.backup.exportDate).toLocaleString()}</p>
            <p className="mt-2 text-sm font-semibold text-[var(--ink-ivory)]">
              {number(selected.backup.books.length)} books · {number(selected.backup.books.reduce((total, book) => total + book.editions.length, 0))} editions · {number(selected.backup.sessions.length)} reading sessions
            </p>
          </div>

          <fieldset disabled={restoring} className="space-y-3">
            <legend className="mb-2 text-sm font-semibold text-[var(--ink-ivory)]">How should Inkbound restore this backup?</legend>
            <label className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-4 ${mode === 'merge' ? 'border-[var(--ink-gold)] bg-[var(--ink-gold)]/5' : 'border-[var(--ink-border)]'}`}>
              <input type="radio" name="backup-restore-mode" value="merge" checked={mode === 'merge'} onChange={() => changeMode('merge')} className="mt-1 h-4 w-4 shrink-0" />
              <span><span className="block font-semibold text-[var(--ink-ivory)]">Merge backup</span><span className="mt-1 block text-sm leading-6 text-[var(--ink-muted)]">Add missing records. Keep your current version when the same record already exists. No current books or sessions are removed.</span></span>
            </label>
            <label className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-4 ${mode === 'replace' ? 'border-[var(--ink-gold)] bg-[var(--ink-gold)]/5' : 'border-[var(--ink-border)]'}`}>
              <input type="radio" name="backup-restore-mode" value="replace" checked={mode === 'replace'} onChange={() => changeMode('replace')} className="mt-1 h-4 w-4 shrink-0" />
              <span><span className="block font-semibold text-[var(--ink-ivory)]">Restore to backup</span><span className="mt-1 block text-sm leading-6 text-[var(--ink-muted)]">Return your library and reading sessions to this backup, including its saved dates and progress. Current records missing from the backup will be removed after you confirm.</span></span>
            </label>
          </fieldset>

          {libraryChanged && <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm leading-6 text-[var(--ink-ivory)]" role="status">Your library changed during this review. The preview is updated below. Review and confirm it again.</p>}
          {preview?.error && <p className="rounded-xl border border-[#c97b7b]/40 bg-[#c97b7b]/10 p-3 text-sm text-[var(--ink-ivory)]" role="alert">{preview.error}</p>}
          {plan && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm text-[var(--ink-muted)]">
                  <caption className="pb-3 text-left font-semibold text-[var(--ink-ivory)]">Changes to your current library</caption>
                  <thead><tr className="border-b border-[var(--ink-border)]"><th scope="col" className="py-2 pr-3 font-medium">Action</th><th scope="col" className="px-2 py-2 text-right font-medium">Books</th><th scope="col" className="py-2 pl-2 text-right font-medium">Sessions</th></tr></thead>
                  <tbody>
                    {[
                      ['Add from backup', plan.summary.addedBooks, plan.summary.addedSessions],
                      ['Replace with backup version', plan.summary.replacedBooks, plan.summary.replacedSessions],
                      ['Keep current records', plan.summary.keptBooks, plan.summary.keptSessions],
                      ['Remove current records', plan.summary.removedBooks, plan.summary.removedSessions],
                      ['Total after restore', plan.books.length, plan.sessions.length],
                    ].map(([label, bookCount, sessionCount]) => (
                      <tr key={String(label)} className="border-b border-[var(--ink-border-subtle)] last:border-0"><th scope="row" className="py-2 pr-3 font-normal">{label}</th><td className="px-2 py-2 text-right tabular-nums text-[var(--ink-ivory)]">{number(Number(bookCount))}</td><td className="py-2 pl-2 text-right tabular-nums text-[var(--ink-ivory)]">{number(Number(sessionCount))}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {plan.deletedBooks.length > 0 && (
                <details className="rounded-xl border border-[#c97b7b]/35 p-3 text-sm text-[var(--ink-ivory)]">
                  <summary className="min-h-11 cursor-pointer py-3 font-semibold">Review {number(plan.deletedBooks.length)} books that will be removed</summary>
                  <ul className="mt-2 max-h-56 list-disc space-y-2 overflow-y-auto pl-5">
                    {plan.deletedBooks.slice(0, removalPreviewLimit).map((book) => <li key={book.id}>{book.work.title}<span className="text-[var(--ink-muted)]"> — {book.work.author}</span></li>)}
                  </ul>
                  {plan.deletedBooks.length > removalPreviewLimit && <button type="button" disabled={restoring} onClick={() => setRemovalPreviewLimit((limit) => limit + 50)} className="quiet-shelf-secondary-action mt-3 min-h-11 justify-center disabled:opacity-45">Show more ({number(plan.deletedBooks.length - removalPreviewLimit)} remaining)</button>}
                </details>
              )}
              {plan.warnings.length > 0 && <ul className="list-disc space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 py-3 pl-8 pr-4 text-sm leading-6 text-[var(--ink-ivory)]">{plan.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
              <p className="text-sm leading-6 text-[var(--ink-muted)]">{mode === 'replace' ? 'Settings and organization included in this backup will be restored. Data missing from older backups keeps its current settings.' : 'Your current preferences and organization remain in place. Missing supported organization records from the backup are added.'}</p>
              <div className="rounded-xl border border-[var(--ink-border)] p-4 text-sm leading-6 text-[var(--ink-muted)]">
                Inkbound saves a safety backup of your current library before applying these changes. You can download it here afterward. {accountId ? 'Your confirmed changes also apply to your signed-in Inkbound account and its other devices.' : 'These changes apply to the library on this device.'}
              </div>
              <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm leading-6 text-[var(--ink-ivory)]">
                <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} disabled={restoring} className="mt-1 h-4 w-4 shrink-0" />
                <span>{mode === 'replace' ? 'I reviewed the changes and want to replace my library and reading sessions with this backup, including removing the records listed above.' : 'I reviewed the changes and want to add the missing backup records to my library.'}</span>
              </label>
              {mode === 'replace' && (
                <label className="block text-sm font-semibold text-[var(--ink-ivory)]">Type <span className="select-all">{REPLACE_CONFIRMATION}</span> to confirm
                  <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={restoring} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder={REPLACE_CONFIRMATION} className="mt-2 min-h-12 w-full rounded-xl border border-[var(--ink-border)] bg-[var(--ink-surface)] px-3 text-[var(--ink-ivory)] outline-none focus:border-[var(--ink-gold)] disabled:opacity-45" />
                </label>
              )}
            </>
          )}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button type="button" onClick={clearReview} disabled={restoring} className="quiet-shelf-secondary-action min-h-11 justify-center disabled:cursor-not-allowed disabled:opacity-45">Cancel</button>
            <button type="submit" disabled={!canRestore} className="quiet-shelf-primary-action min-h-11 justify-center disabled:cursor-not-allowed disabled:opacity-45">
              {restoring ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Upload aria-hidden="true" className="h-4 w-4" />}
              {restoring ? 'Saving safety backup & restoring…' : mode === 'replace' ? 'Restore to this backup' : 'Merge this backup'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
