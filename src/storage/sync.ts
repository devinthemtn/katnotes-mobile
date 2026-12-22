// Three-way sync between the local mirror and a Backend.
//
// For every file, compare its hash at the last sync (base), whether it was
// changed on the phone (dirty), and its hash on the remote now:
//
//   clean, remote same      nothing to do
//   clean, remote changed   download (or delete locally if it went away)
//   dirty, remote same      upload (or delete remotely)
//   dirty, remote changed   conflict, unless both sides are now identical:
//                           the remote version replaces the file and the
//                           phone's version is kept as a "-conflict-<time>"
//                           copy, listed on the Sync screen
//   deleted on the phone but changed remotely: the remote version comes back
//
// If the remote moved during the upload, the whole pass runs again.
//
// The hashes belong to one remote. When the app is pointed at another one,
// adoptRemote forgets them and nothing is deleted on either side.
import { utf8Decode, utf8Encode } from '../core/bytes.ts';
import { notePath, parseNote, pathToNote, saveNote } from '../core/note.ts';
import { hashForRemote } from './hash.ts';
import { HeadMovedError, type Backend, type Change, type RemoteTree } from './types.ts';
import { fileStamp, isSyncedPath, type Vault } from './vault.ts';

export type SyncResult = {
  downloaded: number;
  deleted: number;
  uploaded: number;
  conflicts: string[]; // paths of the conflict copies made this run
};

export type SyncOptions = {
  now?: () => Date;
  message?: (now: Date) => string;
  onProgress?: (msg: string) => void;
  concurrency?: number;
};

const MAX_ATTEMPTS = 3;
// A remote with no notes at all, when at least this many were synced, looks
// like a moved or emptied folder rather than someone deleting every note.
const VANISHED_MIN = 5;

export function commitMessage(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `katnotes-mobile sync ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

export async function syncVault(vault: Vault, backend: Backend, opts: SyncOptions = {}): Promise<SyncResult> {
  const result: SyncResult = { downloaded: 0, deleted: 0, uploaded: 0, conflicts: [] };
  await adoptRemote(vault, backend.id);
  for (let attempt = 1; ; attempt++) {
    try {
      await syncOnce(vault, backend, opts, result);
      vault.state.lastSync = (opts.now?.() ?? new Date()).toISOString();
      await vault.persist();
      return result;
    } catch (e) {
      await vault.persist();
      if (e instanceof HeadMovedError && attempt < MAX_ATTEMPTS) continue;
      throw e;
    }
  }
}

// Make the sync state belong to this remote. After a switch every local file
// counts as changed and never synced: files that are the same there settle by
// themselves, files that differ become conflicts, and the rest are uploaded.
async function adoptRemote(vault: Vault, id: string) {
  const st = vault.state;
  if (st.remote === id) return;
  // State saved before remotes had ids is always from GitHub.
  const legacy = st.remote === undefined && Object.values(st.files).some((f) => f.base !== null);
  if (!(legacy && id.startsWith('github:'))) {
    const local = await vault.fs.list();
    // No awaits from here on, so an edit can't slip in between.
    const files: typeof st.files = {};
    for (const p of local) {
      if (isSyncedPath(p)) files[p] = { base: null, dirty: true, rev: (st.files[p]?.rev ?? 0) + 1 };
    }
    // Written while listing: keep it.
    for (const [p, f] of Object.entries(st.files)) {
      if (f.dirty && !files[p]) files[p] = { base: null, dirty: true, rev: f.rev };
    }
    st.files = files;
    st.head = null;
  }
  st.remote = id;
  await vault.persist();
}

async function syncOnce(vault: Vault, backend: Backend, opts: SyncOptions, result: SyncResult) {
  const now = opts.now ?? (() => new Date());
  const progress = opts.onProgress ?? (() => {});
  const fs = vault.fs;
  const st = vault.state;
  const hashOf = hashForRemote(backend.id);

  progress('Checking for changes…');
  const tree: RemoteTree = await backend.fetchTree();
  const remotePaths = [...tree.files.keys()].filter(isSyncedPath);
  if (remotePaths.length === 0 && Object.values(st.files).filter((f) => f.base !== null).length >= VANISHED_MIN) {
    throw new Error(
      'The remote has no notes any more, so nothing was deleted on this phone. Check that the right folder or repository is chosen in Settings.',
    );
  }
  const paths = new Set([...Object.keys(st.files), ...remotePaths]);

  const downloads: { path: string; hash: string; rev: number }[] = [];
  const localDeletes: { path: string; rev: number }[] = [];
  const conflicts: { path: string; hash: string; rev: number }[] = [];

  for (const path of paths) {
    const e = st.files[path];
    const base = e?.base ?? null;
    const rev = e?.rev ?? 0;
    const remote = tree.files.get(path) ?? null;
    if (!e?.dirty) {
      if (remote === base) continue;
      if (remote === null) localDeletes.push({ path, rev });
      else downloads.push({ path, hash: remote, rev });
      continue;
    }
    if (remote === base) continue; // uploaded below
    const local = await fs.read(path);
    const localHash = local ? hashOf(local) : null;
    if (localHash === remote) {
      // Both sides made the same change (or both deleted it).
      if (remote === null) delete st.files[path];
      else st.files[path] = { base: remote, dirty: false, rev };
      continue;
    }
    if (remote === null) continue; // deleted remotely, edited here: upload it again
    if (local === null) {
      downloads.push({ path, hash: remote, rev }); // deleted here, edited remotely: restore
      continue;
    }
    conflicts.push({ path, hash: remote, rev });
  }

  // Downloads, a few at a time.
  let done = 0;
  const total = downloads.length + conflicts.length;
  const pool = opts.concurrency ?? 6;
  const queue = [...downloads];
  const changed: string[] = [];
  const worker = async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      const data = await backend.fetchFile(d.path, d.hash);
      // An edit made while this was downloading wins; the next sync sorts it out.
      if ((st.files[d.path]?.rev ?? 0) !== d.rev) continue;
      await fs.write(d.path, data);
      st.files[d.path] = { base: d.hash, dirty: false, rev: d.rev };
      changed.push(d.path);
      result.downloaded++;
      progress(`Downloading ${++done}/${total}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(pool, queue.length) }, worker));

  for (const d of localDeletes) {
    if ((st.files[d.path]?.rev ?? 0) !== d.rev) continue;
    await fs.remove(d.path);
    delete st.files[d.path];
    changed.push(d.path);
    result.deleted++;
  }

  for (const c of conflicts) {
    const mine = await fs.read(c.path);
    const theirs = await backend.fetchFile(c.path, c.hash);
    if ((st.files[c.path]?.rev ?? 0) !== c.rev || mine === null) continue;
    const at = now();
    const copy = await conflictCopy(vault, c.path, mine, at);
    await fs.write(c.path, theirs);
    st.files[c.path] = { base: c.hash, dirty: false, rev: c.rev };
    st.conflicts.push({ path: c.path, copy, at: at.toISOString() });
    changed.push(c.path, copy);
    result.conflicts.push(copy);
    result.downloaded++;
    progress(`Downloading ${++done}/${total}`);
  }

  for (const p of changed) await vault.reindexPath(p, false);
  if (changed.length) vault.emit();
  await vault.persist();

  // Upload everything still dirty.
  const pending = Object.entries(st.files).filter(([p, f]) => f.dirty && isSyncedPath(p));
  if (pending.length) {
    progress(`Uploading ${pending.length} file${pending.length === 1 ? '' : 's'}…`);
    const revs = new Map<string, number>();
    const changes: Change[] = [];
    for (const [path, f] of pending) {
      const data = await fs.read(path);
      if (data === null && f.base === null) {
        delete st.files[path]; // created and deleted between syncs
        continue;
      }
      revs.set(path, f.rev);
      changes.push({ path, data });
    }
    if (changes.length) {
      const msg = (opts.message ?? commitMessage)(now());
      const left = new Map(changes.map((c) => [c.path, c]));
      const uploaded = (path: string, hash: string | null) => {
        const ch = left.get(path);
        if (!ch) return;
        left.delete(path);
        const f = st.files[path];
        if (!f || f.rev !== revs.get(path)) {
          // Edited again while uploading: still dirty, against the new base.
          if (f) f.base = hash;
          return;
        }
        if (ch.data === null) delete st.files[path];
        else st.files[path] = { base: hash, dirty: false, rev: f.rev };
        result.uploaded++;
      };
      const { head, hashes } = await backend.commit(tree, changes, msg, uploaded);
      for (const path of [...left.keys()]) uploaded(path, hashes.get(path) ?? null);
      st.head = head;
    }
  } else {
    st.head = tree.head;
  }
}

// The editor's way out when a sync replaced the note it was editing: keep
// the editor's text as a conflict copy and list it on the Sync screen.
export async function keepAsConflict(vault: Vault, path: string, mine: Uint8Array, at = new Date()): Promise<string> {
  const copy = await conflictCopy(vault, path, mine, at);
  vault.state.conflicts.push({ path, copy, at: at.toISOString() });
  await vault.reindexPath(copy);
  await vault.persist();
  return copy;
}

// Keep the phone's side of a conflict next to the file: a note becomes a
// new page titled "<title> (conflict <time>)"; journal entries go to pages/
// too, as journal/ only holds dated files. Returns the copy's path.
async function conflictCopy(vault: Vault, path: string, mine: Uint8Array, at: Date): Promise<string> {
  const ts = fileStamp(at);
  const ref = pathToNote(path);
  const exists = async (p: string) => (await vault.fs.read(p)) !== null || !!vault.state.files[p];
  if (ref) {
    let id = `${ref.kind === 'journal' ? 'journal-' : ''}${ref.id}-conflict-${ts}`;
    for (let i = 2; await exists(notePath('page', id)); i++) id = `${id.replace(/-\d+$/, '')}-${i}`;
    const n = parseNote('page', id, utf8Decode(mine), at);
    let text: string;
    if (n.problem) text = utf8Decode(mine);
    else {
      n.title = `${n.title} (conflict ${ts})`;
      text = saveNote(n, at);
    }
    const p = notePath('page', id);
    await vault.fs.write(p, utf8Encode(text));
    vault.markDirty(p);
    return p;
  }
  const dot = path.lastIndexOf('.');
  const stem = dot > path.lastIndexOf('/') ? path.slice(0, dot) : path;
  const ext = dot > path.lastIndexOf('/') ? path.slice(dot) : '';
  let p = `${stem}-conflict-${ts}${ext}`;
  for (let i = 2; await exists(p); i++) p = `${stem}-conflict-${ts}-${i}${ext}`;
  await vault.fs.write(p, mine);
  vault.markDirty(p);
  return p;
}

// Conflict list actions for the Sync screen.

// Use the phone's version: copy the conflict copy's body back over the
// original note and drop the copy.
export async function keepMine(vault: Vault, conflictIdx: number) {
  const c = vault.state.conflicts[conflictIdx];
  if (!c) return;
  const ref = pathToNote(c.path);
  const copyRef = pathToNote(c.copy);
  const copy = await vault.fs.read(c.copy);
  if (copy) {
    if (ref && copyRef) {
      const orig = await vault.load(ref.kind, ref.id);
      const mine = await vault.load(copyRef.kind, copyRef.id);
      if (orig && mine && !mine.problem && !orig.problem) {
        orig.body = mine.body;
        orig.tags = mine.tags;
        await vault.save(orig);
      } else await vault.writeFile(c.path, copy);
    } else await vault.writeFile(c.path, copy);
  }
  await dropCopy(vault, conflictIdx);
}

// Keep what the remote has and delete the phone's copy.
export async function discardMine(vault: Vault, conflictIdx: number) {
  await dropCopy(vault, conflictIdx);
}

// Keep both files as they are; just clear the conflict from the list.
export async function keepBoth(vault: Vault, conflictIdx: number) {
  vault.state.conflicts.splice(conflictIdx, 1);
  vault.emit();
  await vault.persist();
}

async function dropCopy(vault: Vault, conflictIdx: number) {
  const c = vault.state.conflicts[conflictIdx];
  if (!c) return;
  if ((await vault.fs.read(c.copy)) !== null) {
    await vault.fs.remove(c.copy);
    vault.markDirty(c.copy);
    await vault.reindexPath(c.copy, false);
  }
  vault.state.conflicts.splice(conflictIdx, 1);
  vault.emit();
  await vault.persist();
}
