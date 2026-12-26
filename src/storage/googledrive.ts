// Google Drive through its v3 API. The computer's Drive app keeps the same
// folder in step with the desktop's notes.
//
// Drive differs from a file system in two ways that matter here. A folder can
// hold two files with one name; sync stops then, because picking one would
// hide the other. And its docs have no "only if unchanged" for writes, so the
// file is looked at again right before: an edit landing in between is
// overwritten (Drive keeps the older revision).
import { sha1Hex } from '../core/bytes.ts';
import {
  CloudError,
  missingFolder,
  NOTE_DIRS,
  splitPath,
  type CloudDrive,
  type CloudHttp,
  type Folder,
} from './cloudHttp.ts';
import { pool } from './pool.ts';
import { HeadMovedError, type Backend, type Change, type OnFile, type RemoteTree } from './types.ts';
import { isSyncedPath } from './vault.ts';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,sha1Checksum,trashed,parents';

type Item = { id: string; name: string; mimeType: string; sha1Checksum?: string; trashed?: boolean; parents?: string[] };

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const file = (id: string) => `${API}/${encodeURIComponent(id)}`;
// Google Docs, Sheets and shortcuts are entries without bytes of their own.
const hasBytes = (i: Item) => !i.mimeType.startsWith('application/vnd.google-apps.');

export class GoogleDrive implements CloudDrive {
  readonly http: CloudHttp;
  constructor(http: CloudHttp) {
    this.http = http;
  }

  async find(query: string): Promise<Item[]> {
    const out: Item[] = [];
    let next: string | undefined;
    do {
      const page: { files: Item[]; nextPageToken?: string } = await this.http.json(
        'GET',
        `${API}?q=${encodeURIComponent(`${query} and trashed = false`)}&fields=${encodeURIComponent(`nextPageToken,files(${FIELDS})`)}&pageSize=1000${next ? `&pageToken=${encodeURIComponent(next)}` : ''}`,
      );
      out.push(...page.files);
      next = page.nextPageToken;
    } while (next);
    return out;
  }

  children(id: string | null) {
    return this.find(`${quote(id ?? 'root')} in parents`);
  }

  // Null when it is gone or in the trash.
  async get(id: string): Promise<Item | null> {
    try {
      const i = await this.http.json<Item>('GET', `${file(id)}?fields=${encodeURIComponent(FIELDS)}`);
      return i.trashed ? null : i;
    } catch (e) {
      if (e instanceof CloudError && e.status === 404) return null;
      throw e;
    }
  }

  async open(id: string | null) {
    const all = await this.children(id);
    const folders = all.filter((i) => i.mimeType === FOLDER).map(({ id, name }) => ({ id, name }));
    folders.sort((a, b) => a.name.localeCompare(b.name));
    return { folders, files: all.length - folders.length };
  }

  async createFolder(parent: string | null, name: string): Promise<Folder> {
    const f = await this.http.json<Item>('POST', `${API}?fields=id,name`, {
      json: { name, mimeType: FOLDER, parents: [parent ?? 'root'] },
      retry: false, // a second try could make a second folder
    });
    return { id: f.id, name: f.name };
  }

  async findNotes(folders: Folder[]): Promise<Set<string>> {
    const inside = await this.find(`mimeType = '${FOLDER}' and (name = 'pages' or name = 'journal')`);
    const parents = new Set(inside.flatMap((i) => i.parents ?? []));
    return new Set(folders.map((f) => f.id).filter((id) => parents.has(id)));
  }

  download(id: string): Promise<Uint8Array> {
    return this.http.bytes(`${file(id)}?alt=media`);
  }
}

export class GoogleDriveBackend implements Backend {
  readonly id: string;
  readonly label: string;
  private drive: GoogleDrive;
  private folder: Folder;
  // From the last listing, plus what was uploaded since.
  private files = new Map<string, string>(); // path → file id
  private dirs = new Map<string, string>();

  constructor(drive: GoogleDrive, folder: Folder) {
    this.drive = drive;
    this.folder = folder;
    this.id = `googledrive:${folder.id}`;
    this.label = `Google Drive: ${folder.name}`;
  }

  async fetchTree(): Promise<RemoteTree> {
    if (!(await this.drive.get(this.folder.id))) throw missingFolder('Google Drive', this.folder.name);
    const dirs = new Map<string, string>();
    for (const d of await this.drive.children(this.folder.id)) {
      if (d.mimeType !== FOLDER || !NOTE_DIRS.includes(d.name)) continue;
      if (dirs.has(d.name)) throw twice(`folders named "${d.name}"`, this.folder.name);
      dirs.set(d.name, d.id);
    }
    const found = new Map<string, Item>();
    const add = (path: string, i: Item) => {
      if (!hasBytes(i) || !isSyncedPath(path)) return;
      const other = found.get(path);
      if (other && other.id !== i.id) throw twice(`files named "${splitPath(path)[1]}"`, splitPath(path)[0]);
      found.set(path, i);
    };
    await pool(dirs, 3, async ([dir, id]) => {
      for (const f of await this.drive.children(id)) add(`${dir}/${f.name}`, f);
    });
    // A listing can lag behind the last upload. Before a file that was there
    // counts as deleted (and goes from the phone too), ask for it by id.
    await pool([...this.files].filter(([p]) => !found.has(p)), 4, async ([path, id]) => {
      const i = await this.drive.get(id);
      const [dir, name] = splitPath(path);
      const dirId = dirs.get(dir);
      if (i && i.name === name && dirId && i.parents?.includes(dirId)) add(path, i);
    });
    const hashes = new Map<string, string>();
    await pool(found, 4, async ([path, i]) => {
      hashes.set(path, i.sha1Checksum ?? sha1Hex(await this.drive.download(i.id)));
    });
    this.dirs = dirs;
    this.files = new Map([...found].map(([p, i]) => [p, i.id]));
    return { head: '', tree: null, files: hashes };
  }

  async fetchFile(path: string, hash: string): Promise<Uint8Array> {
    const id = this.files.get(path);
    if (!id) throw new HeadMovedError();
    let data: Uint8Array;
    try {
      data = await this.drive.download(id);
    } catch (e) {
      throw moved(e);
    }
    if (sha1Hex(data) !== hash) throw new HeadMovedError(); // changed since the listing
    return data;
  }

  async commit(base: RemoteTree, changes: Change[], _message: string, onFile?: OnFile) {
    const hashes = new Map<string, string>();
    try {
      for (const dir of new Set(changes.filter((c) => c.data).map((c) => splitPath(c.path)[0]))) {
        if (this.dirs.has(dir)) continue;
        const there = await this.named(this.folder.id, dir);
        if (there.some((i) => i.mimeType === FOLDER)) throw new HeadMovedError();
        this.dirs.set(dir, (await this.drive.createFolder(this.folder.id, dir)).id);
      }
      await pool(changes, 4, async ({ path, data }) => {
        const id = this.files.get(path);
        const [dir, name] = splitPath(path);
        if (id) {
          const now = await this.drive.get(id);
          if (!now ? data !== null : now.sha1Checksum && now.sha1Checksum !== base.files.get(path)) throw new HeadMovedError();
          if (data === null) {
            if (now) await this.drive.http.request('PATCH', file(id), { json: { trashed: true } });
          } else await this.upload('PATCH', `${UPLOAD}/${encodeURIComponent(id)}`, {}, name, data);
        } else if (data !== null) {
          const parent = this.dirs.get(dir)!;
          if ((await this.named(parent, name)).some(hasBytes)) throw new HeadMovedError();
          this.files.set(path, await this.upload('POST', UPLOAD, { name, parents: [parent] }, name, data));
        }
        if (data === null) {
          this.files.delete(path);
          onFile?.(path, null);
          return;
        }
        const hash = sha1Hex(data);
        hashes.set(path, hash);
        onFile?.(path, hash);
      });
    } catch (e) {
      throw moved(e);
    }
    return { head: base.head ?? '', hashes };
  }

  private async named(parent: string, name: string) {
    const all = await this.drive.find(`${quote(parent)} in parents and name = ${quote(name)}`);
    return all.filter((i) => i.name === name); // whatever Drive makes of upper and lower case
  }

  private async upload(method: string, url: string, meta: object, name: string, data: Uint8Array): Promise<string> {
    const type = name.endsWith('.md') ? 'text/markdown' : 'application/octet-stream';
    const start = await this.drive.http.request(method, `${url}?uploadType=resumable&fields=id`, {
      json: meta,
      headers: { 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(data.length) },
    });
    const session = start.headers.get('Location');
    if (!session) throw new CloudError(0, 'Google Drive gave no upload address.');
    const done = await this.drive.http.json<{ id: string }>('PUT', session, { auth: false, headers: { 'Content-Type': type }, body: data });
    return done.id;
  }
}

const twice = (what: string, where: string) =>
  new CloudError(0, `Google Drive has two ${what} in "${where}". Rename or remove one of them, then sync again.`);

function moved(e: unknown): unknown {
  return e instanceof CloudError && e.status === 404 ? new HeadMovedError() : e;
}
