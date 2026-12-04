// LocalFS on the phone: the mirror lives in the app's document directory
// (<documents>/vault/pages/…), the sync state next to it.
import { Directory, File, Paths } from 'expo-file-system';
import type { LocalFS, StateStore, SyncState } from './types.ts';

const SYNCED_DIRS = ['pages', 'journal', 'assets'];

export class ExpoFS implements LocalFS {
  readonly root: Directory;

  constructor(root = new Directory(Paths.document, 'vault')) {
    this.root = root;
    if (!root.exists) root.create({ intermediates: true, idempotent: true });
  }

  private file(path: string): File {
    return new File(this.root, ...path.split('/'));
  }

  async read(path: string): Promise<Uint8Array | null> {
    const f = this.file(path);
    if (!f.exists) return null;
    return f.bytes();
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const f = this.file(path);
    const dir = f.parentDirectory;
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    // Write a temp file and move it over the old one, so a crash never
    // leaves half a note.
    const tmp = new File(dir, `.katnotes-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
    tmp.create({ overwrite: true });
    await tmp.write(data);
    await tmp.move(f, { overwrite: true });
  }

  async remove(path: string): Promise<void> {
    const f = this.file(path);
    if (f.exists) f.delete();
  }

  async list(): Promise<string[]> {
    const out: string[] = [];
    for (const d of SYNCED_DIRS) {
      const dir = new Directory(this.root, d);
      if (!dir.exists) continue;
      for (const e of dir.list()) {
        if (e instanceof File && !e.name.startsWith('.')) out.push(`${d}/${e.name}`);
      }
    }
    return out;
  }

  async mtime(path: string): Promise<number | null> {
    const f = this.file(path);
    if (!f.exists) return null;
    return f.modificationTime ?? null;
  }

  uri(path: string): string {
    return this.file(path).uri;
  }

  // file:// URI of a folder in the vault, with a trailing slash (the
  // preview's base URL, so "../assets/x.png" resolves).
  dirUri(dir: string): string {
    const u = new Directory(this.root, dir).uri;
    return u.endsWith('/') ? u : u + '/';
  }

  // Delete the whole local copy (Settings → Reset).
  wipe() {
    if (this.root.exists) this.root.delete();
    this.root.create({ intermediates: true, idempotent: true });
  }
}

export class JsonStateStore implements StateStore {
  private file: File;
  constructor(file = new File(Paths.document, 'sync-state.json')) {
    this.file = file;
  }
  async load(): Promise<SyncState | null> {
    if (!this.file.exists) return null;
    try {
      return JSON.parse(await this.file.text()) as SyncState;
    } catch {
      return null;
    }
  }
  async save(s: SyncState): Promise<void> {
    if (!this.file.exists) this.file.create({ overwrite: true });
    await this.file.write(JSON.stringify(s));
  }
  clear() {
    if (this.file.exists) this.file.delete();
  }
}
