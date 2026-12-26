import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { codeFromRedirect, exchangeCode, OAuthError, startSignIn, TokenSource, type OAuthClient } from '../src/storage/oauth.ts';

const crypto = {
  randomBytes: (n: number) => new Uint8Array(randomBytes(n)),
  sha256: async (d: Uint8Array) => new Uint8Array(createHash('sha256').update(d).digest()),
};
const google: OAuthClient = { kind: 'googledrive', clientId: 'g id', clientSecret: 's&1' };
const ms: OAuthClient = { kind: 'onedrive', clientId: 'm' };
const DRIVE = 'https://www.googleapis.com/auth/drive';

// A token endpoint that answers from a list and records the posted forms.
function endpoint(...answers: [number, object][]) {
  const posts: URLSearchParams[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    posts.push(new URLSearchParams(String(init?.body)));
    await new Promise((r) => setTimeout(r, 5));
    const [status, body] = answers.shift()!;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { posts, fetchImpl };
}
function memStore(token: string | null) {
  const saves: string[] = [];
  return {
    saves,
    load: async () => saves.at(-1) ?? token,
    save: async (t: string) => void saves.push(t),
  };
}

test('sign-in address, redirect and code exchange', async () => {
  const req = await startSignIn(google, 4567, crypto);
  const q = new URL(req.url).searchParams;
  assert.equal(q.get('client_id'), 'g id');
  assert.equal(q.get('redirect_uri'), 'http://127.0.0.1:4567');
  assert.equal(q.get('scope'), DRIVE);
  assert.equal(q.get('access_type'), 'offline');
  assert.equal(q.get('code_challenge'), createHash('sha256').update(req.verifier).digest('base64url'));
  assert.ok(req.verifier.length >= 43);

  const code = codeFromRedirect(`/?state=${req.state}&code=4%2F0ab&scope=x`, req.state);
  assert.equal(code, '4/0ab');
  const { posts, fetchImpl } = endpoint([200, { access_token: 'a', refresh_token: 'r', expires_in: 100, scope: DRIVE }]);
  assert.deepEqual(await exchangeCode(google, req, code, fetchImpl, () => 1000), { access: 'a', refresh: 'r', expiresAt: 101000 });
  assert.equal(posts[0].get('code_verifier'), req.verifier);
  assert.equal(posts[0].get('client_secret'), 's&1');

  assert.match((await startSignIn(ms, 1, crypto)).url, /redirect_uri=http%3A%2F%2Flocalhost%3A1&/);
});

test('redirects that must not be accepted', () => {
  assert.throws(() => codeFromRedirect('http://127.0.0.1:1/?code=x&state=other', 'mine'), /another sign-in/);
  assert.throws(() => codeFromRedirect('https://example.com/', 'mine'), /isn't the address/);
  assert.throws(() => codeFromRedirect('/?state=mine&error=access_denied', 'mine'), /cancelled/);
  assert.throws(() => codeFromRedirect('/?state=mine&code=%', 'mine'), /damaged/);
});

test('a sign-in without file access is refused', async () => {
  const req = await startSignIn(google, 1, crypto);
  const { fetchImpl } = endpoint([200, { access_token: 'a', refresh_token: 'r', scope: DRIVE + '.file' }]);
  await assert.rejects(exchangeCode(google, req, 'c', fetchImpl), /wasn't given access/);
  const graph = endpoint([200, { access_token: 'a', refresh_token: 'r', scope: 'https://graph.microsoft.com/Files.ReadWrite' }]);
  assert.equal((await exchangeCode(ms, req, 'c', graph.fetchImpl)).access, 'a');
});

test('concurrent callers share one refresh, and the rotated token is saved', async () => {
  let now = 0;
  const { posts, fetchImpl } = endpoint(
    [200, { access_token: 'a1', refresh_token: 'r1', expires_in: 3600 }],
    [200, { access_token: 'a2', expires_in: 3600 }],
    [200, { access_token: 'a3', expires_in: 3600 }],
  );
  const store = memStore('r0');
  const src = new TokenSource(ms, store, fetchImpl, () => now);
  assert.deepEqual(await Promise.all([src.access(), src.access(), src.access()]), ['a1', 'a1', 'a1']);
  assert.equal(posts.length, 1);
  assert.deepEqual(store.saves, ['r1']);
  assert.equal(await src.access(), 'a1');
  now = 3_500_000; // about to run out
  assert.equal(await src.access(), 'a2');
  assert.equal(posts[1].get('refresh_token'), 'r1');
  assert.equal(await src.access('a1'), 'a2'); // already replaced
  assert.equal(await src.access('a2'), 'a3');
});

test('an expired sign-in asks to sign in again, other failures do not', async () => {
  const again = (want: boolean) => (e: unknown) => e instanceof OAuthError && e.signInAgain === want;
  const { fetchImpl } = endpoint([400, { error: 'invalid_grant' }], [503, {}]);
  const src = new TokenSource(ms, memStore('r'), fetchImpl);
  await assert.rejects(src.access(), again(true));
  await assert.rejects(src.access(), again(false));
  await assert.rejects(new TokenSource(ms, memStore(null), fetchImpl).access(), again(true));
});

test('signing out during a refresh does not bring the sign-in back', async () => {
  const { fetchImpl } = endpoint([200, { access_token: 'a', refresh_token: 'new' }]);
  const store = memStore('r');
  const src = new TokenSource(ms, store, fetchImpl);
  const p = src.access();
  src.close();
  await assert.rejects(p, /Signed out|Sign in/);
  assert.deepEqual(store.saves, []);
});
