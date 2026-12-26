// App-wide state: the vault, the settings, and sync (when it runs, what it
// is doing, the last error).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { ExpoFS, JsonStateStore } from '../storage/expoFs.ts';
import { GitHubBackend } from '../storage/github.ts';
import { DEFAULT_SETTINGS, loadSettings, loadToken, saveSettings, saveToken, type Settings } from '../storage/settings.ts';
import { syncVault, type SyncResult } from '../storage/sync.ts';
import { cloudBackend } from './cloud.ts';
import type { Backend } from '../storage/types.ts';
import { Vault } from '../storage/vault.ts';

export type SyncStatus = {
  running: boolean;
  message: string; // progress, or a summary of the last run
  error: string | null;
  last: SyncResult | null;
};

type Ctx = {
  vault: Vault;
  fs: ExpoFS;
  ready: boolean;
  version: number; // bumps whenever notes change, to re-render lists
  settings: Settings;
  hasToken: boolean;
  status: SyncStatus;
  canSync: boolean;
  remote: string; // what sync talks to, for display
  sync: () => Promise<void>;
  updateSettings: (changes: Partial<Settings>, token?: string) => Promise<void>;
  resetLocal: () => Promise<void>;
};

const VaultCtx = createContext<Ctx | null>(null);

// Sync this long after the last edit (and also when the app goes to the
// background, so edits leave the phone quickly).
const EDIT_SYNC_DELAY = 20_000;

export function VaultProvider({ children }: { children: ReactNode }) {
  const [fs] = useState(() => new ExpoFS());
  const [stateStore] = useState(() => new JsonStateStore());
  const [vault, setVault] = useState(() => new Vault(fs, stateStore));
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState(0);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [token, setToken] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncStatus>({ running: false, message: '', error: null, last: null });
  const running = useRef(false);
  const again = useRef(false);
  const editTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const backend = useMemo<Backend | null>(() => {
    if (settings.backend === 'onedrive' || settings.backend === 'googledrive') {
      return cloudBackend(settings.backend, settings[settings.backend]);
    }
    const g = settings.github;
    if (settings.backend !== 'github' || !token || !g.owner || !g.repo) return null;
    return new GitHubBackend({ ...g, token });
  }, [settings, token]);
  // A running sync looks here before each pass, and so moves on to a remote
  // chosen in the meantime.
  const latest = useRef<{ backend: Backend | null; settings: Settings }>({ backend: null, settings: DEFAULT_SETTINGS });
  useEffect(() => {
    latest.current.backend = backend;
  }, [backend]);

  // Open the vault and load settings.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [s, t] = await Promise.all([loadSettings(), loadToken()]);
      vault.journal = s.journal;
      await vault.open();
      if (cancelled) return;
      latest.current.settings = s;
      setSettings(s);
      setToken(t);
      setReady(true);
    })();
    const unsub = vault.subscribe(() => setVersion((v) => v + 1));
    return () => {
      cancelled = true;
      unsub();
    };
  }, [vault]);

  const sync = useCallback(async () => {
    if (!backend) return;
    if (running.current) {
      again.current = true; // run once more when this one finishes
      return;
    }
    running.current = true;
    setStatus((s) => ({ ...s, running: true, error: null, message: 'Syncing…' }));
    try {
      do {
        again.current = false;
        const to = latest.current.backend;
        if (!to) break;
        const r = await syncVault(vault, to, {
          onProgress: (message) => setStatus((s) => ({ ...s, message })),
        });
        setStatus({ running: true, error: null, last: r, message: summary(r) });
      } while (again.current);
      setStatus((s) => ({ ...s, running: false }));
    } catch (e) {
      setStatus((s) => ({ ...s, running: false, error: e instanceof Error ? e.message : String(e), message: 'Sync failed' }));
    } finally {
      running.current = false;
    }
  }, [vault, backend]);

  // Sync on start, when the app comes back to the foreground, when it goes
  // to the background with unsynced edits, and a little while after edits.
  useEffect(() => {
    if (!ready || !backend) return;
    void sync();
    const appSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') void sync();
      else if (st === 'background' && vault.dirtyCount > 0) void sync();
    });
    const unDirty = vault.onDirty(() => {
      if (editTimer.current) clearTimeout(editTimer.current);
      editTimer.current = setTimeout(() => void sync(), EDIT_SYNC_DELAY);
    });
    return () => {
      appSub.remove();
      unDirty();
      if (editTimer.current) clearTimeout(editTimer.current);
    };
  }, [ready, backend, sync, vault]);

  const updateSettings = useCallback(
    async (changes: Partial<Settings>, newToken?: string) => {
      const s = { ...latest.current.settings, ...changes };
      latest.current.settings = s;
      await saveSettings(s);
      if (newToken !== undefined) {
        await saveToken(newToken);
        setToken(newToken || null);
      }
      vault.journal = s.journal;
      setSettings(s);
    },
    [vault],
  );

  // Throw away the local copy (and its sync state) and start again from the
  // remote. Unsynced phone edits are lost: the screen asks first.
  const resetLocal = useCallback(async () => {
    fs.wipe();
    stateStore.clear();
    const v = new Vault(fs, stateStore);
    v.journal = settings.journal;
    setReady(false);
    setStatus({ running: false, message: '', error: null, last: null });
    setVault(v); // the open effect runs again
  }, [fs, stateStore, settings.journal]);

  const value: Ctx = {
    vault,
    fs,
    ready,
    version,
    settings,
    hasToken: !!token,
    status,
    canSync: !!backend,
    remote: backend?.label ?? '',
    sync,
    updateSettings,
    resetLocal,
  };
  return <VaultCtx.Provider value={value}>{children}</VaultCtx.Provider>;
}

export function useVault(): Ctx {
  const c = useContext(VaultCtx);
  if (!c) throw new Error('useVault outside VaultProvider');
  return c;
}

function summary(r: SyncResult): string {
  const parts: string[] = [];
  if (r.downloaded) parts.push(`${r.downloaded} down`);
  if (r.uploaded) parts.push(`${r.uploaded} up`);
  if (r.deleted) parts.push(`${r.deleted} removed`);
  if (r.conflicts.length) parts.push(`${r.conflicts.length} conflict${r.conflicts.length > 1 ? 's' : ''}`);
  const t = new Date();
  const when = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  return `Synced ${when}${parts.length ? ' · ' + parts.join(', ') : ''}`;
}
