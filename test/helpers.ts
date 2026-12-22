// In-memory stand-ins for the phone's file system and a git remote.
import { utf8Decode, utf8Encode } from '../src/core/bytes.ts';
import { hashForRemote } from '../src/storage/hash.ts';
import { HeadMovedError, type Backend, type Change, type LocalFS, type OnFile, type RemoteTree, type StateStore, type SyncState } from '../src/storage/types.ts';
import { Vault } from '../src/storage/vault.ts';

export class MemFS implements LocalFS {
  files = new Map<string, { data: Uint8Array; mtime: number }>();
  async read(p: string) {
    return this.files.get(p)?.data ?? null;
  }
  async write(p: string, data: Uint8Array) {
    this.files.set(p, { data, mtime: Date.now() });
  }
  async remove(p: string) {
    this.files.delete(p);
  }
  async list() {
    return [...this.files.keys()];
  }
  async mtime(p: string) {
    return this.files.get(p)?.mtime ?? null;
  }
  text(p: string) {
    const f = this.files.get(p);
    return f ? utf8Decode(f.data) : null;
  }
}

export class MemState implements StateStore {
  saved: SyncState | null = null;
  async load() {
    return this.saved ? structuredClone(this.saved) : null;
  }
  async save(s: SyncState) {
    this.saved = structuredClone(s);
  }
}

// A git-like remote: a file map plus a head counter.
export class FakeRemote implements Backend {
  id: string;
  label = 'fake';
  // Upload file by file (like the cloud drives) and fail after this many.
  failAfter: number | null = null;
  files = new Map<string, Uint8Array>();
  head = 1;
  commits: { message: string; paths: string[] }[] = [];
  // Called inside commit before the head check, to simulate a race.
  beforeCommit?: () => void;
  fetches = 0;

  constructor(id = 'github:fake/one@main') {
    this.id = id;
  }
  private hash(d: Uint8Array) {
    return hashForRemote(this.id)(d);
  }

  set(path: string, text: string) {
    this.files.set(path, utf8Encode(text));
    this.head++;
  }
  del(path: string) {
    this.files.delete(path);
    this.head++;
  }
  text(path: string) {
    const f = this.files.get(path);
    return f ? utf8Decode(f) : null;
  }

  async fetchTree(): Promise<RemoteTree> {
    const files = new Map<string, string>();
    for (const [p, d] of this.files) files.set(p, this.hash(d));
    return { head: String(this.head), tree: String(this.head), files };
  }
  async fetchFile(path: string, hash: string) {
    this.fetches++;
    const d = this.files.get(path);
    if (!d || this.hash(d) !== hash) throw new Error(`fake: no blob ${hash} at ${path}`);
    return d;
  }
  async commit(base: RemoteTree, changes: Change[], message: string, onFile?: OnFile) {
    this.beforeCommit?.();
    this.beforeCommit = undefined;
    if (base.head !== String(this.head)) throw new HeadMovedError();
    const hashes = new Map<string, string>();
    let n = 0;
    for (const c of changes) {
      if (this.failAfter !== null && n++ >= this.failAfter) throw new Error('connection lost');
      if (c.data === null) this.files.delete(c.path);
      else {
        this.files.set(c.path, c.data);
        hashes.set(c.path, this.hash(c.data));
      }
      if (this.failAfter !== null) onFile?.(c.path, hashes.get(c.path) ?? null);
    }
    this.head++;
    this.commits.push({ message, paths: changes.map((c) => c.path) });
    return { head: String(this.head), hashes };
  }
}

export async function newVault(fs = new MemFS(), state = new MemState()) {
  const v = new Vault(fs, state);
  await v.open();
  return { v, fs, state };
}

export const note = (title: string, body: string) =>
  `---\ntitle: ${title}\ntags: []\ncreated: "2026-01-01T00:00:00-07:00"\nupdated: "2026-01-01T00:00:00-07:00"\n---\n${body}`;
