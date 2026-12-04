// Storage contracts. The app only ever reads and writes the local mirror
// (LocalFS); a Backend is where the notes folder really lives (the GitHub
// repo now, a local SAF folder or Google Drive later), and sync.ts moves
// changes between the two.

// Files of the local mirror, by vault-relative path ("pages/x.md").
export interface LocalFS {
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, data: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  list(): Promise<string[]>;
  mtime(path: string): Promise<number | null>; // ms since epoch
  // A URI the preview WebView can load the file from, if the platform has one.
  uri?(path: string): string;
}

// One file in the remote's state: its git blob sha (or any content hash
// that changes when the file does).
export type RemoteTree = {
  head: string | null; // commit (or revision) the listing came from; null for an empty remote
  tree: string | null; // backend-specific base for the next commit
  files: Map<string, string>; // path → content hash
};

export type Change = { path: string; data: Uint8Array | null }; // null deletes the file

export interface Backend {
  readonly label: string;
  fetchTree(): Promise<RemoteTree>;
  fetchFile(path: string, hash: string): Promise<Uint8Array>;
  // Write all changes as one revision on top of base.head. Throws
  // HeadMovedError when the remote moved since base was fetched.
  commit(base: RemoteTree, changes: Change[], message: string): Promise<{ head: string; hashes: Map<string, string> }>;
}

export class HeadMovedError extends Error {
  constructor() {
    super('the remote changed during sync');
    this.name = 'HeadMovedError';
  }
}

export type FileState = {
  base: string | null; // remote hash at the last sync (null: never synced)
  dirty: boolean; // changed on the phone since then
  rev: number; // bumped by every local write, so sync can tell a file changed under it
};

export type Conflict = { path: string; copy: string; at: string };

export type SyncState = {
  files: Record<string, FileState>;
  head: string | null;
  lastSync: string | null;
  conflicts: Conflict[];
};

export const emptyState = (): SyncState => ({ files: {}, head: null, lastSync: null, conflicts: [] });

// Where the sync state is kept between runs.
export interface StateStore {
  load(): Promise<SyncState | null>;
  save(s: SyncState): Promise<void>;
}
