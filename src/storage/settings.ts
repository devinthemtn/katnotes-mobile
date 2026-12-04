// App settings: which remote to sync with, and the journal options the
// desktop keeps in config.toml (which doesn't live in the notes folder).
// The GitHub token goes to SecureStore (Android Keystore), the rest to a
// JSON file.
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { DEFAULT_JOURNAL, type JournalSettings } from '../core/note.ts';

export type Settings = {
  backend: 'none' | 'github';
  github: { owner: string; repo: string; branch: string };
  journal: JournalSettings;
};

export const DEFAULT_SETTINGS: Settings = {
  backend: 'none',
  github: { owner: '', repo: '', branch: 'main' },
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
