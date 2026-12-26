// The OneDrive and Google Drive backends against small in-memory imitations of
// both APIs. Each scenario runs on both; what only one of them does follows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quickXorHash, sha1Hex, utf8Decode, utf8Encode } from '../src/core/bytes.ts';
import { chooseClient } from '../src/storage/clientIds.ts';
import { CloudHttp } from '../src/storage/cloudHttp.ts';
import { GoogleDrive, GoogleDriveBackend } from '../src/storage/googledrive.ts';
import { OneDrive, OneDriveBackend } from '../src/storage/onedrive.ts';
import { syncVault } from '../src/storage/sync.ts';
import { newVault, note } from './helpers.ts';

type Node = { id: string; name: string; parent: string | null; data: Uint8Array | null; rev: number; trashed?: boolean; mimeType?: string };
const NOW = () => new Date('2026-12-03T20:15:30-07:00');
const FOLDER = 'application/vnd.google-apps.folder';

abstract class FakeDrive {
  nodes = new Map<string, Node>();
  calls: string[] = [];
  token = 't1';
  renewals = 0;
  waits: number[] = [];
  // Consulted first: return a response to answer in the server's place.
  intercept?: (method: string, url: URL) => Response | void;
  hidden = new Set<string>(); // ids that listings leave out
  pageSize = 2;
  protected sessions = new Map<string, (data: Uint8Array) => Response>();
  private n = 0;

  constructor() {
    this.nodes.set('top', { id: 'top', name: 'root', parent: null, data: null, rev: 1 });
    this.add('top', 'Notes', null, 'notes');
  }
  add(parent: string, name: string, data: Uint8Array | null, id = `id${++this.n}`): Node {
    const n: Node = { id, name, parent, data, rev: 1 };
    this.nodes.set(id, n);
    return n;
  }
  kids(id: string) {
    return [...this.nodes.values()].filter((n) => n.parent === id && !n.trashed && !this.hidden.has(n.id));
  }
  find(path: string): Node | undefined {
    let at: Node | undefined = this.nodes.get('notes');
    for (const part of path.split('/')) at = at && [...this.nodes.values()].find((n) => n.parent === at!.id && n.name === part && !n.trashed);
    return at;
  }
  // What the computer's sync app does.
  set(path: string, text: string) {
    const [dir, name] = path.split('/');
    const old = this.find(path);
    if (old) {
      old.data = utf8Encode(text);
      old.rev++;
    } else this.add((this.find(dir) ?? this.add('notes', dir, null)).id, name, utf8Encode(text));
  }
  del(path: string) {
    this.nodes.delete(this.find(path)!.id);
  }
  text(path: string) {
    const d = this.find(path)?.data;
    return d ? utf8Decode(d) : null;
  }
  protected session(host: string, done: (data: Uint8Array) => Response) {
    const url = `https://${host}/up/${++this.n}`;
    this.sessions.set(url, done);
    return url;
  }

  http = new CloudHttp(
    'Cloud',
    {
      access: async (rejected) => {
        if (rejected) this.renewals++;
        return rejected ? this.token : 't1';
      },
    },
    (async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      this.calls.push(`${method} ${url.pathname}`);
      const early = this.intercept?.(method, url);
      if (early) return early;
      const keyed = url.pathname.startsWith('/up/') || url.pathname.startsWith('/dl/');
      if (keyed) assert.equal(headers.get('Authorization'), null, 'the token went to a keyed address');
      else if (headers.get('Authorization') !== `Bearer ${this.token}`) return json(401, { error: { message: 'expired' } });
      if (url.pathname.startsWith('/up/')) return this.sessions.get(url.href)!(init!.body as unknown as Uint8Array);
      return this.answer(method, url, headers, typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body);
    }) as typeof fetch,
    async (ms) => void this.waits.push(ms),
  );
  abstract answer(method: string, url: URL, headers: Headers, body: any): Response;
  abstract backend(): OneDriveBackend | GoogleDriveBackend;
}

const json = (status: number, body: unknown, headers?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers });

class FakeOneDrive extends FakeDrive {
  tag = (n: Node) => `"${n.id},${n.rev}"`;
  item(n: Node) {
    return {
      id: n.id,
      name: n.name,
      eTag: this.tag(n),
      ...(n.data ? { size: n.data.length, file: { hashes: { quickXorHash: quickXorHash(n.data) } } } : { folder: { childCount: 0 } }),
    };
  }
  answer(method: string, url: URL, headers: Headers, body: any): Response {
    if (url.pathname.startsWith('/dl/')) return new Response(this.nodes.get(url.pathname.slice(4))!.data as BodyInit);
    const m = url.pathname.match(/^\/v1\.0\/me\/drive\/(?:root|items\/([^/:]+))(?::\/([^:]+):)?(\/\w+)?$/);
    assert.ok(m, `unexpected address ${url}`);
    const n = this.nodes.get(m[1] ?? 'top');
    const gone = json(404, { error: { code: 'itemNotFound', message: 'gone' } });
    if (!n) return gone;
    const match = headers.get('If-Match');
    if (match && match !== this.tag(n)) return json(412, { error: { message: 'changed' } });
    if (method === 'GET' && m[3] === '/children') {
      const from = Number(url.searchParams.get('skip') ?? 0);
      const all = this.kids(n.id);
      const next = new URL(url);
      next.searchParams.set('skip', String(from + this.pageSize));
      return json(200, {
        value: all.slice(from, from + this.pageSize).map((k) => this.item(k)),
        ...(from + this.pageSize < all.length ? { '@odata.nextLink': next.href } : {}),
      });
    }
    if (method === 'GET') return json(200, { ...this.item(n), '@microsoft.graph.downloadUrl': `https://dl.example/dl/${n.id}` });
    if (method === 'DELETE') {
      this.nodes.delete(n.id);
      return new Response(null, { status: 204 });
    }
    if (m[3] === '/children') {
      if (this.kids(n.id).some((k) => k.name === body.name)) return json(409, { error: { message: 'exists' } });
      return json(201, this.item(this.add(n.id, body.name, null)));
    }
    assert.equal(m[3], '/createUploadSession');
    const name = m[2] && decodeURIComponent(m[2]);
    const uploadUrl = this.session('up.example', (data) => {
      if (name) {
        if (this.kids(n.id).some((k) => k.name === name)) return json(409, { error: { code: 'nameAlreadyExists' } });
        return json(201, this.item(this.add(n.id, name, data)));
      }
      n.data = data;
      n.rev++;
      return json(200, this.item(n));
    });
    return json(200, { uploadUrl });
  }
  backend() {
    return new OneDriveBackend(new OneDrive(this.http), { id: 'notes', name: 'Notes' });
  }
}

class FakeGoogle extends FakeDrive {
  item(n: Node) {
    return {
      id: n.id,
      name: n.name,
      mimeType: n.mimeType ?? (n.data ? 'text/markdown' : FOLDER),
      trashed: !!n.trashed,
      parents: [n.parent],
      ...(n.data && !n.mimeType ? { sha1Checksum: sha1Hex(n.data) } : {}),
    };
  }
  answer(method: string, url: URL, _headers: Headers, body: any): Response {
    const m = url.pathname.match(/^(\/upload)?\/drive\/v3\/files(?:\/(.+))?$/);
    assert.ok(m, `unexpected address ${url}`);
    if (m[2]) {
      const n = this.nodes.get(m[2]);
      if (!n) return json(404, { error: { message: 'gone' } });
      if (method === 'GET') return url.searchParams.get('alt') ? new Response(n.data as BodyInit) : json(200, this.item(n));
      if (!m[1]) {
        n.trashed = body.trashed;
        return json(200, this.item(n));
      }
      const Location = this.session('up.example', (data) => {
        n.data = data;
        return json(200, { id: n.id });
      });
      return json(200, {}, { Location });
    }
    if (method === 'GET') {
      const q = url.searchParams.get('q')!;
      const parent = q.match(/^'([^']+)' in parents/);
      let all = parent ? this.kids(parent[1] === 'root' ? 'top' : parent[1]) : [...this.nodes.values()].filter((n) => !n.data && /^(pages|journal)$/.test(n.name));
      const name = parent && q.match(/ and name = '((?:[^'\\]|\\.)*)'/);
      if (name) all = all.filter((n) => n.name === name[1].replace(/\\(.)/g, '$1'));
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      return json(200, {
        files: all.slice(from, from + this.pageSize).map((k) => this.item(k)),
        ...(from + this.pageSize < all.length ? { nextPageToken: String(from + this.pageSize) } : {}),
      });
    }
    if (!m[1]) return json(200, this.item(this.add(body.parents[0], body.name, null)));
    const Location = this.session('up.example', (data) => json(200, { id: this.add(body.parents[0], body.name, data).id }));
    return json(200, {}, { Location });
  }
  backend() {
    return new GoogleDriveBackend(new GoogleDrive(this.http), { id: 'notes', name: 'Notes' });
  }
}

const quiet = { downloaded: 0, deleted: 0, uploaded: 0, conflicts: [] };

for (const [service, Fake] of [['OneDrive', FakeOneDrive], ['Google Drive', FakeGoogle]] as const) {
  const cloned = async () => {
    const drive = new Fake();
    for (const p of ['a', 'b', 'c', 'd', 'e']) drive.set(`pages/${p}.md`, note(p.toUpperCase(), `${p} text\n`));
    drive.set('journal/2026-11-20.md', note('"2026-11-20"', 'day\n'));
    drive.set('assets/pic.png', '\x89PNG fake');
    drive.set('other/x.md', 'not synced');
    drive.set('pages/notes.txt', 'not synced');
    const backend = drive.backend();
    const { v, fs, state } = await newVault();
    const r = await syncVault(v, backend, { now: NOW });
    return { drive, backend, v, fs, state, r };
  };

  test(`${service}: first sync reads every page of the listing, then nothing to do`, async () => {
    const { drive, backend, v, fs, r } = await cloned();
    assert.equal(r.downloaded, 7);
    assert.equal(fs.text('pages/e.md'), drive.text('pages/e.md'));
    assert.deepEqual(await syncVault(v, backend, { now: NOW }), quiet);
  });

  test(`${service}: create, replace and delete, in both directions`, async () => {
    const { drive, backend, v, fs, state } = await cloned();
    const a = (await v.load('page', 'a'))!;
    a.body += 'from the phone\n';
    await v.save(a);
    await v.createPage("It's new");
    await v.remove('page', 'b');
    drive.set('pages/c.md', note('C', 'from the computer\n'));
    drive.del('pages/d.md');
    const r = await syncVault(v, backend, { now: NOW });
    assert.deepEqual(r, { downloaded: 1, deleted: 1, uploaded: 3, conflicts: [] });
    assert.equal(drive.text('pages/a.md'), fs.text('pages/a.md'));
    assert.match(drive.text('pages/it-s-new.md') ?? drive.text('pages/its-new.md')!, /title: /);
    assert.equal(drive.text('pages/b.md'), null);
    assert.match(fs.text('pages/c.md')!, /from the computer/);
    assert.equal(fs.text('pages/d.md'), null);
    assert.deepEqual(await syncVault(v, backend, { now: NOW }), quiet);
    // And after restarting the app, with a new backend object.
    const again = await newVault(fs, state);
    assert.deepEqual(await syncVault(again.v, drive.backend(), { now: NOW }), quiet);
  });

  test(`${service}: an empty folder gets pages/ made and the notes uploaded`, async () => {
    const drive = new Fake();
    const { v } = await newVault();
    await v.createPage('One');
    await v.createPage('Two');
    assert.equal((await syncVault(v, drive.backend(), { now: NOW })).uploaded, 2);
    assert.match(drive.text('pages/two.md')!, /title: Two/);
    assert.equal(drive.kids('notes').length, 1);
  });

  test(`${service}: a file changed just before the upload becomes a conflict, not an overwrite`, async () => {
    const { drive, backend, v } = await cloned();
    const a = (await v.load('page', 'a'))!;
    a.body = 'phone\n';
    await v.save(a);
    let listed = 0;
    const commit = backend.commit.bind(backend);
    backend.commit = async (...args) => {
      if (listed++ === 0) drive.set('pages/a.md', note('A', 'computer\n'));
      return commit(...args);
    };
    const r = await syncVault(v, backend, { now: NOW });
    assert.equal(r.conflicts.length, 1);
    assert.match(drive.text('pages/a.md')!, /computer/);
    assert.match(drive.text(r.conflicts[0])!, /phone/);
  });

  test(`${service}: the same new page made on both sides at once`, async () => {
    const { drive, backend, v } = await cloned();
    await v.createPage('New');
    const commit = backend.commit.bind(backend);
    let first = true;
    backend.commit = async (...args) => {
      if (first) drive.set('pages/new.md', note('New', 'computer\n'));
      first = false;
      return commit(...args);
    };
    const r = await syncVault(v, backend, { now: NOW });
    assert.equal(r.conflicts.length, 1);
    assert.match(drive.text('pages/new.md')!, /computer/);
  });

  test(`${service}: a file changed while it downloads is fetched again`, async () => {
    const { drive, backend, v, fs } = await cloned();
    drive.set('pages/a.md', note('A', 'second\n'));
    const get = backend.fetchFile.bind(backend);
    let first = true;
    backend.fetchFile = async (...args) => {
      if (first) drive.set('pages/a.md', note('A', 'third\n'));
      first = false;
      return get(...args);
    };
    await syncVault(v, backend, { now: NOW });
    assert.match(fs.text('pages/a.md')!, /third/);
    assert.match(v.get('page', 'a')!.body, /third/);
  });

  test(`${service}: a missing notes folder is an error and deletes nothing`, async () => {
    const { drive, backend, v } = await cloned();
    drive.nodes.delete('notes');
    await assert.rejects(syncVault(v, backend, { now: NOW }), /folder "Notes" is no longer in/);
    assert.equal(v.notes().length, 6);
  });

  test(`${service}: expired token, "slow down" and server errors`, async () => {
    const { drive, backend, v } = await cloned();
    drive.token = 't2';
    let n = 0;
    drive.intercept = () => {
      n++;
      if (n === 1) return json(429, {}, { 'Retry-After': '7' });
      if (n === 2) return json(503, {});
    };
    assert.deepEqual(await syncVault(v, backend, { now: NOW }), quiet);
    assert.deepEqual(drive.waits, [7000, 2000]);
    assert.ok(drive.renewals > 0);
    drive.intercept = () => json(500, { error: { message: 'broken' } });
    await assert.rejects(syncVault(v, backend, { now: NOW }), /error 500: broken/);
  });

  test(`${service}: a connection lost during an upload settles on the next sync`, async () => {
    const { drive, backend, v } = await cloned();
    for (const id of ['a', 'b', 'c']) {
      const x = (await v.load('page', id))!;
      x.body += 'phone\n';
      await v.save(x);
    }
    let puts = 0;
    drive.intercept = (method, url) => {
      if (method === 'PUT' && url.pathname.startsWith('/up/') && ++puts === 2) throw new TypeError('network');
    };
    await assert.rejects(syncVault(v, backend, { now: NOW }), /Can't reach/);
    drive.intercept = undefined;
    const r = await syncVault(v, backend, { now: NOW });
    assert.deepEqual(r.conflicts, []);
    assert.equal(v.dirtyCount, 0);
    for (const id of ['a', 'b', 'c']) assert.match(drive.text(`pages/${id}.md`)!, /phone/);
  });

  test(`${service}: browsing for the notes folder`, async () => {
    const { drive } = await cloned();
    drive.add('top', 'Photos', null, 'photos');
    drive.add('top', 'cv.pdf', utf8Encode('x'));
    const d = service === 'OneDrive' ? new OneDrive(drive.http) : new GoogleDrive(drive.http);
    const top = await d.open(null);
    assert.deepEqual(top, { folders: [{ id: 'notes', name: 'Notes' }, { id: 'photos', name: 'Photos' }], files: 1 });
    assert.deepEqual([...(await d.findNotes(top.folders))], ['notes']);
    const made = await d.createFolder('photos', 'KatNotes');
    assert.deepEqual((await d.open('photos')).folders, [made]);
  });
}

test('Google Drive: two files with one name stop the sync and are named', async () => {
  const drive = new FakeGoogle();
  drive.set('pages/a.md', note('A', 'one\n'));
  drive.add(drive.find('pages')!.id, 'a.md', utf8Encode('two'));
  const { v } = await newVault();
  await assert.rejects(syncVault(v, drive.backend(), { now: NOW }), /two files named "a.md" in "pages"/);
});

test('Google Drive: Google Docs are left alone, deletes go to the trash', async () => {
  const drive = new FakeGoogle();
  drive.set('pages/a.md', note('A', 'one\n'));
  drive.add(drive.find('pages')!.id, 'doc.md', utf8Encode('x')).mimeType = 'application/vnd.google-apps.document';
  const { v } = await newVault();
  const backend = drive.backend();
  assert.equal((await syncVault(v, backend, { now: NOW })).downloaded, 1);
  const id = drive.find('pages/a.md')!.id;
  await v.remove('page', 'a');
  await syncVault(v, backend, { now: NOW });
  assert.equal(drive.nodes.get(id)!.trashed, true);
});

test('Google Drive: a listing that lags behind an upload does not delete the note', async () => {
  const drive = new FakeGoogle();
  const { v } = await newVault();
  const backend = drive.backend();
  await v.createPage('Fresh');
  await syncVault(v, backend, { now: NOW });
  drive.hidden.add(drive.find('pages/fresh.md')!.id);
  assert.deepEqual(await syncVault(v, backend, { now: NOW }), quiet);
  assert.ok(v.get('page', 'fresh'));
});

test('which client signs in: built in, own, or none', () => {
  const ids = { onedrive: { clientId: 'ours' }, googledrive: { clientId: '', clientSecret: '' } };
  const none = { clientId: '' };
  assert.deepEqual(chooseClient('onedrive', none, ids), { kind: 'onedrive', clientId: 'ours', clientSecret: undefined });
  assert.equal(chooseClient('googledrive', none, ids), null);
  assert.deepEqual(chooseClient('googledrive', { clientId: ' mine ', clientSecret: 's' }, ids), { kind: 'googledrive', clientId: 'mine', clientSecret: 's' });
});
