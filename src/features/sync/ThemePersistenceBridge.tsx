import React, { useEffect, useRef } from 'react';
import { doc, getDoc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { useAccountSync } from '../../context/AccountSyncContext';
import { db } from '../../lib/firebase';
import { getRuntimeStorage, readRuntimeValue, writeRuntimeValue } from '../../platform/runtimeStorage';
import { SYNC_STORAGE_KEYS } from './storageKeys';
import {
  backupRestoreThemePendingKey,
  getBackupRestoreRevision,
  isCurrentBackupRestoreRevision,
  type BackupRestoreThemePending,
} from './backupRestoreSync';

const THEME_STORAGE_KEY = SYNC_STORAGE_KEYS.theme;
const THEME_POLL_MS = 1500;

type InkboundTheme = 'dark' | 'light';

interface CloudThemeRecord {
  theme?: InkboundTheme;
  clientUpdatedAt?: string;
}

const readPendingTheme = (uid: string): BackupRestoreThemePending | undefined => {
  try {
    const raw = getRuntimeStorage().getItem(backupRestoreThemePendingKey(uid));
    const pending = raw ? JSON.parse(raw) as BackupRestoreThemePending : undefined;
    if ((pending?.theme === 'dark' || pending?.theme === 'light') && pending.backupRestoreId) return pending;
  } catch {
    // Keep malformed metadata untouched; it cannot become a theme value.
  }
  return undefined;
};

const readLocalTheme = (): InkboundTheme =>
  readRuntimeValue(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';

const applyTheme = (theme: InkboundTheme) => {
  writeRuntimeValue(THEME_STORAGE_KEY, theme);
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
};

export const ThemePersistenceBridge: React.FC = () => {
  const sync = useAccountSync();
  const lastTheme = useRef<InkboundTheme>(readLocalTheme());
  const hydrated = useRef(false);

  useEffect(() => {
    lastTheme.current = readLocalTheme();
    hydrated.current = false;
    applyTheme(lastTheme.current);

    if (!sync.user || !db) return undefined;

    const uid = sync.user.uid;
    const preferenceRef = doc(db, 'users', uid, 'preferences', 'appearance');
    let disposed = false;
    let writeRunning = false;
    const restoreRevision = getBackupRestoreRevision();
    const isCurrent = () => !disposed && isCurrentBackupRestoreRevision(restoreRevision);

    const flushRestoredTheme = async (): Promise<void> => {
      if (!isCurrent() || writeRunning) return;
      const pending = readPendingTheme(uid);
      if (!pending) return;
      writeRunning = true;
      try {
        await setDoc(preferenceRef, {
          theme: pending.theme,
          updatedAt: serverTimestamp(),
          clientUpdatedAt: pending.clientUpdatedAt,
        }, { merge: true });
        if (!isCurrent()) return;
        const latest = readPendingTheme(uid);
        if (JSON.stringify(latest) === JSON.stringify(pending)) {
          getRuntimeStorage().removeItem(backupRestoreThemePendingKey(uid));
          lastTheme.current = pending.theme;
        }
      } finally {
        writeRunning = false;
      }
    };

    const initialize = async () => {
      if (!isCurrent()) return;
      const pending = readPendingTheme(uid);
      if (pending) {
        lastTheme.current = pending.theme;
        applyTheme(pending.theme);
        hydrated.current = true;
        await flushRestoredTheme();
        return;
      }
      const snapshot = await getDoc(preferenceRef);
      if (!isCurrent()) return;

      if (snapshot.exists()) {
        const cloudTheme = (snapshot.data() as CloudThemeRecord).theme;
        if (cloudTheme === 'dark' || cloudTheme === 'light') {
          lastTheme.current = cloudTheme;
          applyTheme(cloudTheme);
        }
      } else {
        const localTheme = readLocalTheme();
        lastTheme.current = localTheme;
        await setDoc(preferenceRef, {
          theme: localTheme,
          updatedAt: serverTimestamp(),
          clientUpdatedAt: new Date().toISOString(),
        });
        if (!isCurrent()) return;
      }

      hydrated.current = true;
    };

    void initialize().catch(() => {
      if (isCurrent()) hydrated.current = true;
    });

    const unsubscribe = onSnapshot(preferenceRef, (snapshot) => {
      if (!isCurrent() || !hydrated.current || !snapshot.exists() || readPendingTheme(uid)) return;
      const cloudTheme = (snapshot.data() as CloudThemeRecord).theme;
      if ((cloudTheme !== 'dark' && cloudTheme !== 'light') || cloudTheme === lastTheme.current) return;
      lastTheme.current = cloudTheme;
      applyTheme(cloudTheme);
    });

    const poll = window.setInterval(() => {
      if (!isCurrent() || !hydrated.current) return;
      const localTheme = readLocalTheme();
      const pending = readPendingTheme(uid);
      if (pending) {
        if (localTheme !== pending.theme) {
          getRuntimeStorage().setItem(backupRestoreThemePendingKey(uid), JSON.stringify({
            ...pending,
            theme: localTheme,
            clientUpdatedAt: new Date().toISOString(),
          }));
        }
        void flushRestoredTheme().catch(() => undefined);
        return;
      }
      if (localTheme === lastTheme.current) return;
      const previousTheme = lastTheme.current;
      lastTheme.current = localTheme;
      void setDoc(
        preferenceRef,
        {
          theme: localTheme,
          updatedAt: serverTimestamp(),
          clientUpdatedAt: new Date().toISOString(),
        },
        { merge: true },
      ).catch(() => {
        if (isCurrent() && lastTheme.current === localTheme) lastTheme.current = previousTheme;
      });
    }, THEME_POLL_MS);

    return () => {
      disposed = true;
      window.clearInterval(poll);
      unsubscribe();
    };
  }, [sync.user?.uid]);

  return null;
};
