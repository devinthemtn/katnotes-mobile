// OneDrive through Microsoft Graph. The computer's OneDrive app keeps the same
// folder in step with the desktop's notes.
import { quickXorHash } from '../core/bytes.ts';
import {
  CloudError,
  isNotesFolder,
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

const API = 'https://graph.microsoft.com/v1.0/me/drive';
const CONFLICT = '@microsoft.graph.conflictBehavior';
const DOWNLOAD = '@microsoft.graph.downloadUrl';
// Pieces of an upload must be under 60 MiB and a multiple of 320 KiB.
const PIECE = 160 * 320 * 1024;

type Item = {
  id: string;
  name: string;
  eTag?: string;
  size?: number;
  folder?: { childCount?: number };
  file?: { hashes?: { quickXorHash?: string } };
  [DOWNLOAD]?: string;
};

const item = (id: string | null) => (id === null ? `${API}/root` : `${API}/items/${encodeURIComponent(id)}`);

export class OneDrive implements CloudDrive {
  readonly http: CloudHttp;
  constructor(http: CloudHttp) {
    this.http = http;
  }

  async children(id: string | null): Promise<Item[]> {
    const out: Item[] = [];
    let url: string | undefined = `${item(id)}/children?$select=id,name,eTag,size,folder,file&$top=500`;
    while (url) {
      const page: { value: Item[]; '@odata.nextLink'?: string } = await this.http.json('GET', url);
      out.push(...page.value);
      url = page['@odata.nextLink'];
    }
    return out;
  }

  async open(id: string | null) {
    const all = await this.children(id);
    const folders = all.filter((i) => i.folder).map(({ id, name }) => ({ id, name }));
    return { folders, files: all.length - folders.length };
  }

  async createFolder(parent: string | null, name: string): Promise<Folder> {
    const f = await this.http.json<Item>('POST', `${item(parent)}/children`, {
      json: { name, folder: {}, [CONFLICT]: 'fail' },
      retry: false,
    });
    return { id: f.id, name: f.name };
  }

  async findNotes(folders: Folder[]): Promise<Set<string>> {
    const found = new Set<string>();
    await pool(folders, 6, async (f) => {
      if (isNotesFolder((await this.open(f.id)).folders)) found.add(f.id);
    });
    return found;
  }

  async download(id: string): Promise<Uint8Array> {
    const i = await this.http.json<Item>('GET', item(id));
    const url = i[DOWNLOAD];
    if (!url) throw new CloudError(0, `OneDrive gave no download address for "${i.name}".`);
    // The address has its own key; the sign-in must not go along with it.
    return this.http.bytes(url, { auth: false });
  }
}

export class OneDriveBackend implements Backend {
  readonly id: string;
  readonly label: string;
  private drive: OneDrive;
  private folder: Folder;
  // From the last listing: what each path is called there.
  private files = new Map<string, { id: string; eTag?: string }>();
  private dirs = new Map<string, string>();

  constructor(drive: OneDrive, folder: Folder) {
    this.drive = drive;
    this.folder = folder;
    this.id = `onedrive:${folder.id}`;
    this.label = `OneDrive: ${folder.name}`;
  }

  async fetchTree(): Promise<RemoteTree> {
    let top: Item[];
    try {
      top = await this.drive.children(this.folder.id);
    } catch (e) {
      if (e instanceof CloudError && e.status === 404) throw missingFolder('OneDrive', this.folder.name);
      throw e;
    }
    this.files.clear();
    this.dirs.clear();
    const hashes = new Map<string, string>();
    for (const d of top) {
      // OneDrive, like Windows, doesn't tell "Pages" from "pages".
      const dir = d.name.toLowerCase();
      if (d.folder && NOTE_DIRS.includes(dir)) this.dirs.set(dir, d.id);
    }
    await pool(this.dirs, 3, async ([dir, id]) => {
      let list: Item[];
      try {
        list = await this.drive.children(id);
      } catch (e) {
        // Removed since the listing above: look again.
        if (e instanceof CloudError && e.status === 404) throw new HeadMovedError();
        throw e;
      }
      for (const f of list) {
        const path = `${dir}/${f.name}`;
        if (!f.file || !isSyncedPath(path)) continue;
        // The hash can be missing for a moment after an upload.
        const hash = f.size === 0 ? quickXorHash(new Uint8Array(0)) : (f.file.hashes?.quickXorHash ?? quickXorHash(await this.drive.download(f.id)));
        this.files.set(path, { id: f.id, eTag: f.eTag });
        hashes.set(path, hash);
      }
    });
    return { head: '', tree: null, files: hashes };
  }

  async fetchFile(path: string, hash: string): Promise<Uint8Array> {
    const f = this.files.get(path);
    if (!f) throw new HeadMovedError();
    let data: Uint8Array;
    try {
      data = await this.drive.download(f.id);
    } catch (e) {
      throw moved(e);
    }
    if (quickXorHash(data) !== hash) throw new HeadMovedError(); // changed since the listing
    return data;
  }

  async commit(base: RemoteTree, changes: Change[], _message: string, onFile?: OnFile) {
    const hashes = new Map<string, string>();
    try {
      for (const dir of new Set(changes.filter((c) => c.data).map((c) => splitPath(c.path)[0]))) {
        if (!this.dirs.has(dir)) this.dirs.set(dir, (await this.drive.createFolder(this.folder.id, dir)).id);
      }
      await pool(changes, 4, async ({ path, data }) => {
        const known = this.files.get(path);
        if (data === null) {
          if (known) await this.remove(known);
          onFile?.(path, null);
          return;
        }
        await this.upload(path, known, data);
        const hash = quickXorHash(data);
        hashes.set(path, hash);
        onFile?.(path, hash);
      });
    } catch (e) {
      throw moved(e);
    }
    return { head: base.head ?? '', hashes };
  }

  private async remove(f: { id: string; eTag?: string }) {
    try {
      await this.drive.http.request('DELETE', item(f.id), { headers: ifMatch(f.eTag) });
    } catch (e) {
      if (!(e instanceof CloudError && e.status === 404)) throw e; // already gone
    }
  }

  private async upload(path: string, known: { id: string; eTag?: string } | undefined, data: Uint8Array) {
    const [dir, name] = splitPath(path);
    const target = known ? item(known.id) : `${item(this.dirs.get(dir)!)}:/${encodeURIComponent(name)}:`;
    const headers = known ? ifMatch(known.eTag) : {};
    const onConflict = known ? 'replace' : 'fail';
    if (data.length === 0) {
      // A session can't carry an empty file.
      await this.drive.http.request('PUT', `${target}/content?${CONFLICT}=${onConflict}`, {
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: data,
      });
      return;
    }
    const { uploadUrl } = await this.drive.http.json<{ uploadUrl: string }>('POST', `${target}/createUploadSession`, {
      headers,
      json: { item: { [CONFLICT]: onConflict } },
    });
    for (let from = 0; from < data.length; from += PIECE) {
      const to = Math.min(from + PIECE, data.length);
      await this.drive.http.request('PUT', uploadUrl, {
        auth: false,
        headers: { 'Content-Range': `bytes ${from}-${to - 1}/${data.length}`, 'Content-Type': 'application/octet-stream' },
        body: data.subarray(from, to),
      });
    }
  }
}

const ifMatch = (eTag?: string): Record<string, string> => (eTag ? { 'If-Match': eTag } : {});

// Someone else changed, made or removed the file first: sync looks again.
function moved(e: unknown): unknown {
  return e instanceof CloudError && [404, 409, 412].includes(e.status) ? new HeadMovedError() : e;
}
