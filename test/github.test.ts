// GitHubBackend against a tiny in-memory imitation of the GitHub Git Data API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromBase64, gitBlobSha, toBase64, utf8Encode } from '../src/core/bytes.ts';
import { GitHubBackend, parseRepo } from '../src/storage/github.ts';
import { syncVault } from '../src/storage/sync.ts';
import { HeadMovedError } from '../src/storage/types.ts';
import { newVault, note } from './helpers.ts';

type Tree = Map<string, string>; // path → blob sha

class FakeGitHub {
  blobs = new Map<string, Uint8Array>();
  trees = new Map<string, Tree>();
  commits = new Map<string, { tree: string; parents: string[]; message: string }>();
  ref: string | null = null;
  calls: string[] = [];
  n = 0;
  failRefUpdate = false;

  constructor(files: Record<string, string>) {
    if (Object.keys(files).length) {
      const t: Tree = new Map();
      for (const [p, s] of Object.entries(files)) t.set(p, this.putBlob(utf8Encode(s)));
      const tid = this.id('tree');
      this.trees.set(tid, t);
      const cid = this.id('commit');
      this.commits.set(cid, { tree: tid, parents: [], message: 'init' });
      this.ref = cid;
    }
  }
  id(kind: string) {
    return `${kind}${++this.n}`;
  }
  putBlob(b: Uint8Array) {
    const sha = gitBlobSha(b);
    this.blobs.set(sha, b);
    return sha;
  }
  file(path: string) {
    const t = this.trees.get(this.commits.get(this.ref!)!.tree)!;
    const sha = t.get(path);
    return sha ? new TextDecoder().decode(this.blobs.get(sha)) : null;
  }

  fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const method = init?.method ?? 'GET';
    const path = u.pathname.replace(/^\/repos\/me\/notes/, '');
    this.calls.push(`${method} ${path}`);
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer tok');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status });
    let m: RegExpMatchArray | null;
    if (method === 'GET' && path === '') return json(200, { default_branch: 'main', permissions: { push: true } });
    if (method === 'GET' && path === '/git/ref/heads/main') {
      return this.ref ? json(200, { object: { sha: this.ref } }) : json(409, { message: 'Git Repository is empty.' });
    }
    if (method === 'GET' && (m = path.match(/^\/git\/commits\/(\w+)$/))) {
      return json(200, { tree: { sha: this.commits.get(m[1])!.tree } });
    }
    if (method === 'GET' && (m = path.match(/^\/git\/trees\/(\w+)$/))) {
      assert.equal(u.searchParams.get('recursive'), '1');
      const t = this.trees.get(m[1])!;
      return json(200, { truncated: false, tree: [...t].map(([p, sha]) => ({ path: p, type: 'blob', mode: '100644', sha })) });
    }
    if (method === 'GET' && (m = path.match(/^\/git\/blobs\/(\w+)$/))) {
      const b = this.blobs.get(m[1])!;
      return json(200, { content: toBase64(b).replace(/(.{60})/g, '$1\n'), encoding: 'base64' });
    }
    if (method === 'POST' && path === '/git/blobs') {
      assert.equal(body.encoding, 'base64');
      return json(201, { sha: this.putBlob(fromBase64(body.content)) });
    }
    if (method === 'POST' && path === '/git/trees') {
      const t: Tree = new Map(body.base_tree ? this.trees.get(body.base_tree) : []);
      for (const e of body.tree) {
        if (e.sha === null) {
          if (!t.has(e.path)) return json(422, { message: 'path not in tree' });
          t.delete(e.path);
        } else t.set(e.path, e.sha);
      }
      const tid = this.id('tree');
      this.trees.set(tid, t);
      return json(201, { sha: tid });
    }
    if (method === 'POST' && path === '/git/commits') {
      const cid = this.id('commit');
      this.commits.set(cid, { tree: body.tree, parents: body.parents, message: body.message });
      return json(201, { sha: cid });
    }
    if (method === 'PATCH' && path === '/git/refs/heads/main') {
      assert.equal(body.force, false);
      const c = this.commits.get(body.sha)!;
      if (this.failRefUpdate || c.parents[0] !== this.ref) return json(422, { message: 'Update is not a fast forward' });
      this.ref = body.sha;
      return json(200, {});
    }
    if (method === 'POST' && path === '/git/refs') {
      if (this.ref) return json(422, { message: 'Reference already exists' });
      this.ref = body.sha;
      return json(201, {});
    }
    return json(404, { message: 'Not Found' });
  };
}

const cfg = { owner: 'me', repo: 'notes', branch: 'main', token: 'tok' };
const NOW = () => new Date('2026-12-03T20:15:30-07:00');

test('clone, edit, push through the GitHub API', async () => {
  const gh = new FakeGitHub({
    'pages/a.md': note('A', 'alpha\n'),
    'journal/2026-11-20.md': note('"2026-11-20"', 'day\n'),
    'README.md': 'readme',
  });
  const backend = new GitHubBackend(cfg, gh.fetch as typeof fetch);
  const { v } = await newVault();
  const r1 = await syncVault(v, backend, { now: NOW });
  assert.equal(r1.downloaded, 2);
  assert.equal(v.get('page', 'a')?.title, 'A');

  const a = (await v.load('page', 'a'))!;
  a.body = 'alpha from phone\n';
  await v.save(a);
  await v.remove('journal', '2026-11-20');
  const r2 = await syncVault(v, backend, { now: NOW });
  assert.equal(r2.uploaded, 2);
  assert.match(gh.file('pages/a.md')!, /alpha from phone/);
  assert.equal(gh.file('journal/2026-11-20.md'), null);
  assert.equal(gh.file('README.md'), 'readme', 'files the app does not manage are left alone');
  const head = gh.commits.get(gh.ref!)!;
  assert.equal(head.message, 'katnotes-mobile sync 2026-12-03 20:15');
  assert.equal(head.parents.length, 1);
});

test('empty repository: first push creates the branch', async () => {
  const gh = new FakeGitHub({});
  const backend = new GitHubBackend(cfg, gh.fetch as typeof fetch);
  const { v } = await newVault();
  await v.createPage('First');
  const r = await syncVault(v, backend, { now: NOW });
  assert.equal(r.uploaded, 1);
  assert.match(gh.file('pages/first.md')!, /title: First/);
  assert.ok(gh.calls.includes('POST /git/refs'));
});

test('a rejected ref update is reported as HeadMovedError', async () => {
  const gh = new FakeGitHub({ 'pages/a.md': note('A', 'x\n') });
  gh.failRefUpdate = true;
  const backend = new GitHubBackend(cfg, gh.fetch as typeof fetch);
  const tree = await backend.fetchTree();
  await assert.rejects(backend.commit(tree, [{ path: 'pages/b.md', data: utf8Encode('b') }], 'm'), HeadMovedError);
});

test('bad token gives a readable error', async () => {
  const backend = new GitHubBackend(cfg, (async () => new Response('{"message":"Bad credentials"}', { status: 401 })) as typeof fetch);
  await assert.rejects(backend.fetchTree(), /rejected the token/);
});

test('parseRepo accepts the usual spellings', () => {
  assert.deepEqual(parseRepo('me/notes'), { owner: 'me', repo: 'notes' });
  assert.deepEqual(parseRepo('https://github.com/me/notes.git'), { owner: 'me', repo: 'notes' });
  assert.deepEqual(parseRepo('git@github.com:me/katnotes-private.git'), { owner: 'me', repo: 'katnotes-private' });
  assert.equal(parseRepo('not a repo'), null);
});
