// The vault: the local mirror of the notes folder, its in-memory note index
// and the per-file sync state. Screens go through here; sync.ts updates it.
import { utf8Decode, utf8Encode } from '../core/bytes.ts';
import {
  isPinned,
  journalId,
  newJournal,
  newPage,
  noteKey,
  notePath,
  parseNote,
  pathToNote,
  saveNote,
  slugify,
  updatedMs,
  validId,
  type JournalSettings,
  type Kind,
  type Note,
  DEFAULT_JOURNAL,
} from '../core/note.ts';
import { hashForRemote } from './hash.ts';
import { emptyState, type LocalFS, type StateStore, type SyncState } from './types.ts';

export const ASSETS_DIR = 'assets';
export const MAX_ASSET_SIZE = 25 << 20;
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.bmp'];

// Files sync keeps: notes, and plain files directly in assets/.
export function isSyncedPath(path: string): boolean {
  if (pathToNote(path)) return true;
  const m = path.match(/^assets\/([^/]+)$/);
  return !!m && !m[1].startsWith('.');
}

export class Vault {
  readonly fs: LocalFS;
  state: SyncState = emptyState();
  journal: JournalSettings = DEFAULT_JOURNAL;
  private index = new Map<string, Note>();
  private listeners = new Set<() => void>();
  private stateStore: StateStore;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirtyListeners = new Set<() => void>();

  constructor(fs: LocalFS, stateStore: StateStore) {
    this.fs = fs;
    this.stateStore = stateStore;
  }

  async open() {
    this.state = (await this.stateStore.load()) ?? emptyState();
    this.state.conflicts ??= [];
    await this.reindexAll();
  }

  // ---- change notification ----

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // Told when a local edit makes a file dirty (the app schedules a sync).
  onDirty(fn: () => void): () => void {
    this.dirtyListeners.add(fn);
    return () => this.dirtyListeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn();
  }

  // ---- index ----

  async reindexAll() {
    this.index.clear();
    for (const p of await this.fs.list()) await this.reindexPath(p, false);
    this.emit();
  }

  async reindexPath(path: string, notify = true) {
    const ref = pathToNote(path);
    if (!ref) return;
    const data = await this.fs.read(path);
    if (data === null) this.index.delete(noteKey(ref));
    else {
      const mtime = (await this.fs.mtime(path)) ?? Date.now();
      this.index.set(noteKey(ref), parseNote(ref.kind, ref.id, utf8Decode(data), new Date(mtime)));
    }
    if (notify) this.emit();
  }

  // Notes of a kind (all when omitted): pinned first, then pages by updated
  // (newest first) and journal entries by date (newest first), as the
  // desktop sorts by default.
  notes(kind?: Kind): Note[] {
    const out = [...this.index.values()].filter((n) => !kind || n.kind === kind);
    return out.sort((a, b) => {
      const pa = isPinned(a), pb = isPinned(b);
      if (pa !== pb) return pa ? -1 : 1;
      if (a.kind === 'journal' && b.kind === 'journal') return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
      return updatedMs(b) - updatedMs(a);
    });
  }

  get(kind: Kind, id: string): Note | undefined {
    return this.index.get(`${kind}/${id}`);
  }

  has(kind: Kind, id: string): boolean {
    return this.index.has(`${kind}/${id}`);
  }

  // Tags with how many notes carry each, most used first.
  tags(): { tag: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const n of this.index.values()) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  // ---- reading and writing notes ----

  // A fresh copy of a note from disk (the editor works on its own copy).
  async load(kind: Kind, id: string): Promise<Note | null> {
    const path = notePath(kind, id);
    const data = await this.fs.read(path);
    if (data === null) return null;
    const mtime = (await this.fs.mtime(path)) ?? Date.now();
    return parseNote(kind, id, utf8Decode(data), new Date(mtime));
  }

  // A note plus the exact file text it came from (the editor compares that
  // text before saving, to notice a sync changing the file under it).
  async loadFile(kind: Kind, id: string): Promise<{ note: Note; text: string } | null> {
    const path = notePath(kind, id);
    const data = await this.fs.read(path);
    if (data === null) return null;
    const mtime = (await this.fs.mtime(path)) ?? Date.now();
    const text = utf8Decode(data);
    return { note: parseNote(kind, id, text, new Date(mtime)), text };
  }

  // Save a note (Store.Save): stamps updated, writes, marks it for sync.
  async save(n: Note): Promise<Note> {
    if (!validId(n.kind, n.id)) throw new Error(`invalid note id ${n.kind}/${n.id}`);
    const text = saveNote(n, new Date());
    await this.writeFile(notePath(n.kind, n.id), utf8Encode(text));
    return n;
  }

  // Store.Create for a page. Fails if the page exists.
  async createPage(title: string, tags: string[] = []): Promise<Note> {
    if (!title.trim()) throw new Error('a page needs a title');
    const n = newPage(title, tags, '', new Date());
    if (this.has('page', n.id) || (await this.fs.read(notePath('page', n.id))) !== null) {
      throw new Error(`page "${n.id}" already exists`);
    }
    return this.save(n);
  }

  // The journal entry for a day, created from the template if missing.
  async journalFor(day: Date): Promise<Note> {
    const id = journalId(day);
    const existing = await this.load('journal', id);
    if (existing) return existing;
    return this.save(newJournal(day, new Date(), this.journal));
  }

  async remove(kind: Kind, id: string) {
    const path = notePath(kind, id);
    await this.fs.remove(path);
    this.markDirty(path);
    await this.reindexPath(path);
  }

  async writeFile(path: string, data: Uint8Array) {
    await this.fs.write(path, data);
    this.markDirty(path);
    await this.reindexPath(path);
  }

  markDirty(path: string) {
    const prev = this.state.files[path];
    this.state.files[path] = { base: prev?.base ?? null, dirty: true, rev: (prev?.rev ?? 0) + 1 };
    this.persistSoon();
    for (const fn of this.dirtyListeners) fn();
  }

  get dirtyCount(): number {
    return Object.values(this.state.files).filter((f) => f.dirty).length;
  }

  // ---- assets (Store.SaveAsset) ----

  // Store an image in assets/ and return its vault path ("assets/x.png").
  // The name is slugified, "-2", "-3"… is added on a clash, and a file with
  // the same bytes already there is reused.
  async saveAsset(name: string, data: Uint8Array, mimeType?: string): Promise<string> {
    if (data.length === 0) throw new Error('empty file');
    if (data.length > MAX_ASSET_SIZE) throw new Error(`${data.length >> 20} MB is over the 25 MB limit`);
    const base = name.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';
    const dot = base.lastIndexOf('.');
    let ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
    const stem = dot > 0 ? base.slice(0, dot) : base;
    if (!ext) ext = extFromMime(mimeType) ?? sniffExt(data) ?? '';
    if (!ext) throw new Error(`can't tell the image type of "${name}"`);
    if (ext === '.jpeg') ext = '.jpg';
    if (!IMAGE_EXTS.includes(ext)) throw new Error(`${ext} files are not supported (want ${IMAGE_EXTS.join(' ')})`);
    let slug = slugify(stem);
    if (slug === 'untitled') slug = 'pasted-' + stamp(new Date());

    const files = (await this.fs.list()).filter((p) => p.startsWith(ASSETS_DIR + '/'));
    const hashOf = hashForRemote(this.state.remote);
    const hash = hashOf(data);
    for (const p of files) {
      const known = this.state.files[p];
      if (known && !known.dirty && known.base === hash) return p;
      if (!known || known.dirty) {
        const other = await this.fs.read(p);
        if (other && other.length === data.length && hashOf(other) === hash) return p;
      }
    }
    const taken = new Set(files);
    for (let i = 1; i < 10000; i++) {
      const p = `${ASSETS_DIR}/${slug}${i > 1 ? '-' + i : ''}${ext}`;
      if (taken.has(p)) continue;
      await this.writeFile(p, data);
      return p;
    }
    throw new Error(`too many files named ${slug}${ext}`);
  }

  // ---- state persistence ----

  persistSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.stateStore.save(this.state);
    }, 300);
  }

  async persist() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.stateStore.save(this.state);
  }
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
export { stamp as fileStamp };

function extFromMime(m?: string): string | null {
  switch (m) {
    case 'image/png': return '.png';
    case 'image/jpeg': return '.jpg';
    case 'image/gif': return '.gif';
    case 'image/webp': return '.webp';
    case 'image/bmp': return '.bmp';
    case 'image/avif': return '.avif';
    case 'image/svg+xml': return '.svg';
  }
  return null;
}

function sniffExt(b: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((v, i) => b[i] === v);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return '.png';
  if (starts(0xff, 0xd8, 0xff)) return '.jpg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return '.gif';
  if (starts(0x42, 0x4d)) return '.bmp';
  if (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return '.webp';
  return null;
}
