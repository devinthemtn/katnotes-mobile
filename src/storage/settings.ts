// App settings: which remote to sync with, and the journal options the
// desktop keeps in config.toml (which doesn't live in the notes folder).
// The GitHub token and the cloud sign-ins go to SecureStore (Android Keystore), the rest to a
// JSON file.
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import type { CloudKind, RefreshStore } from './oauth.ts';
import { DEFAULT_JOURNAL, type JournalSettings } from '../core/note.ts';

// A cloud drive the user signed in to. account is empty when signed out, and
// folderId until a notes folder is chosen. clientId is the registration the
// sign-in was made with, as its refresh token works with no other.
export type CloudSettings = { clientId: string; account: string; folderId: string; folderName: string };
const NO_CLOUD: CloudSettings = { clientId: '', account: '', folderId: '', folderName: '' };

export type Settings = {
  backend: 'none' | 'github' | CloudKind;
  github: { owner: string; repo: string; branch: string };
  onedrive: CloudSettings;
  googledrive: CloudSettings;
  journal: JournalSettings;
};

export const DEFAULT_SETTINGS: Settings = {
  backend: 'none',
  github: { owner: '', repo: '', branch: 'main' },
  onedrive: NO_CLOUD,
  googledrive: NO_CLOUD,
  journal: DEFAULT_JOURNAL,
};

const file = () => new File(Paths.document, 'settings.json');
const TOKEN_KEY = 'github-token';

export async function loadSettings(): Promise<Settings> {
  const f = file();
  if (!f.exists) return DEFAULT_SETTINGS;
  try {
    const s = JSON.parse(await f.text()) as Partial<Settings>;
    return {
      ...DEFAULT_SETTINGS,
      ...s,
      github: { ...DEFAULT_SETTINGS.github, ...s.github },
      onedrive: { ...DEFAULT_SETTINGS.onedrive, ...s.onedrive },
      googledrive: { ...DEFAULT_SETTINGS.googledrive, ...s.googledrive },
      journal: { ...DEFAULT_SETTINGS.journal, ...s.journal },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(s: Settings) {
  const f = file();
  if (!f.exists) f.create({ overwrite: true });
  await f.write(JSON.stringify(s, null, 2));
}

export const loadToken = () => SecureStore.getItemAsync(TOKEN_KEY);
export const saveToken = (t: string) => (t ? SecureStore.setItemAsync(TOKEN_KEY, t) : SecureStore.deleteItemAsync(TOKEN_KEY));

export const cloudTokenStore = (kind: CloudKind): RefreshStore & { clear(): Promise<void> } => {
  const key = `${kind}-refresh-token`;
  return {
    load: () => SecureStore.getItemAsync(key),
    save: (t) => SecureStore.setItemAsync(key, t),
    clear: () => SecureStore.deleteItemAsync(key),
  };
};

// Google's "Desktop app" clients come with a secret. It isn't really one, but
// Google may ask for it.
const secretKey = (kind: CloudKind) => `${kind}-client-secret`;
export const loadClientSecret = (kind: CloudKind) => SecureStore.getItemAsync(secretKey(kind));
export const saveClientSecret = (kind: CloudKind, s: string) =>
  s ? SecureStore.setItemAsync(secretKey(kind), s) : SecureStore.deleteItemAsync(secretKey(kind));
