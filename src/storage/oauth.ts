// Signing in to OneDrive and Google Drive: OAuth authorization code flow with
// PKCE, redirecting to this phone's loopback address. clientIds.ts says which
// app registration is used.
import { toBase64, utf8Encode } from '../core/bytes.ts';

export type CloudKind = 'onedrive' | 'googledrive';

type Provider = {
  name: string;
  authorize: string;
  token: string;
  scope: string;
  needs: string; // the part of scope that must have been granted
  extra: Record<string, string>;
  host: string; // loopback name the provider accepts
};

export const PROVIDERS: Record<CloudKind, Provider> = {
  onedrive: {
    name: 'OneDrive',
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'Files.ReadWrite offline_access',
    needs: 'Files.ReadWrite',
    extra: { prompt: 'select_account' },
    host: 'localhost', // the registered "http://localhost" matches any port
  },
  googledrive: {
    name: 'Google Drive',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    // drive.file would hide the files the desktop's Drive client uploads.
    scope: 'https://www.googleapis.com/auth/drive',
    needs: 'https://www.googleapis.com/auth/drive',
    extra: { access_type: 'offline', prompt: 'consent' }, // both needed for a refresh token
    host: '127.0.0.1',
  },
};

export type OAuthClient = { kind: CloudKind; clientId: string; clientSecret?: string };
export type Tokens = { access: string; refresh: string | null; expiresAt: number };
export type CryptoFns = { randomBytes(n: number): Uint8Array; sha256(data: Uint8Array): Promise<Uint8Array> };
type Fetch = typeof fetch;

export class OAuthError extends Error {
  readonly signInAgain: boolean; // the saved sign-in no longer works
  constructor(message: string, signInAgain = false) {
    super(message);
    this.name = 'OAuthError';
    this.signInAgain = signInAgain;
  }
}

const base64url = (b: Uint8Array) => toBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const form = (params: Record<string, string>) =>
  Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

export type SignInRequest = { url: string; state: string; verifier: string; redirectUri: string };

export async function startSignIn(client: OAuthClient, port: number, crypto: CryptoFns): Promise<SignInRequest> {
  const p = PROVIDERS[client.kind];
  const state = base64url(crypto.randomBytes(16));
  const verifier = base64url(crypto.randomBytes(32));
  const redirectUri = `http://${p.host}:${port}`;
  const params = {
    client_id: client.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: p.scope,
    state,
    code_challenge: base64url(await crypto.sha256(utf8Encode(verifier))),
    code_challenge_method: 'S256',
    ...p.extra,
  };
  return { url: `${p.authorize}?${form(params)}`, state, verifier, redirectUri };
}

// The code in the address the browser was sent to (or just its "/?…" part).
export function codeFromRedirect(address: string, state: string): string {
  const s = address.trim();
  const q = s.indexOf('?');
  const params = new Map<string, string>();
  if (q >= 0) {
    for (const pair of s.slice(q + 1).split('#')[0].split('&')) {
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      try {
        params.set(pair.slice(0, eq), decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' ')));
      } catch {
        throw new OAuthError('That address is damaged. Copy all of it and try again.');
      }
    }
  }
  if (!params.has('state')) throw new OAuthError("That isn't the address the sign-in ended on.");
  if (params.get('state') !== state) throw new OAuthError('That address belongs to another sign-in. Start again.');
  const error = params.get('error');
  if (error === 'access_denied') throw new OAuthError('Sign-in was cancelled.');
  if (error) throw new OAuthError(`Sign-in failed: ${params.get('error_description') || error}`);
  const code = params.get('code');
  if (!code) throw new OAuthError('The sign-in returned no code.');
  return code;
}

async function requestTokens(client: OAuthClient, params: Record<string, string>, fetchImpl: Fetch, now: () => number): Promise<Tokens> {
  const p = PROVIDERS[client.kind];
  let res: Response;
  try {
    res = await fetchImpl(p.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({
        client_id: client.clientId,
        ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
        ...params,
      }),
    });
  } catch (e) {
    throw new OAuthError(`Can't reach ${p.name} sign-in: ${e instanceof Error ? e.message : String(e)}`);
  }
  let r: { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string } = {};
  try {
    r = await res.json();
  } catch {
    /* not JSON: reported by status below */
  }
  if (!res.ok || !r.access_token) {
    if (r.error === 'invalid_grant') {
      throw new OAuthError(`The ${p.name} sign-in has expired or was withdrawn. Sign out and in again in Settings.`, true);
    }
    throw new OAuthError(`${p.name} sign-in failed: ${r.error_description || r.error || `error ${res.status}`}`);
  }
  // Google lets people untick a permission and still finish.
  const granted = r.scope?.toLowerCase().split(/\s+/);
  if (granted && !granted.some((s) => s === p.needs.toLowerCase() || s.endsWith('/' + p.needs.toLowerCase()))) {
    throw new OAuthError(`KatNotes wasn't given access to your ${p.name} files. Sign in again and allow it.`, true);
  }
  return { access: r.access_token, refresh: r.refresh_token ?? null, expiresAt: now() + (r.expires_in ?? 3600) * 1000 };
}

export async function exchangeCode(
  client: OAuthClient,
  req: SignInRequest,
  code: string,
  fetchImpl: Fetch = fetch,
  now: () => number = Date.now,
): Promise<Tokens & { refresh: string }> {
  const t = await requestTokens(
    client,
    { grant_type: 'authorization_code', code, redirect_uri: req.redirectUri, code_verifier: req.verifier },
    fetchImpl,
    now,
  );
  if (!t.refresh) throw new OAuthError(`${PROVIDERS[client.kind].name} didn't allow the sign-in to be kept.`);
  return { ...t, refresh: t.refresh };
}

// Where the refresh token is kept (SecureStore on the phone).
export interface RefreshStore {
  load(): Promise<string | null>;
  save(token: string): Promise<void>;
}

const EARLY = 2 * 60_000; // renew this long before the token runs out

// Hands out access tokens, renewing them when needed. Callers that need a new
// one at the same time share a single refresh: Microsoft replaces the refresh
// token on every use.
export class TokenSource {
  private client: () => Promise<OAuthClient>;
  private store: RefreshStore;
  private fetch: Fetch;
  private now: () => number;
  private current: Tokens | null = null;
  private refreshing: Promise<Tokens> | null = null;
  private closed = false;

  constructor(client: OAuthClient | (() => Promise<OAuthClient>), store: RefreshStore, fetchImpl: Fetch = fetch, now: () => number = Date.now) {
    this.client = typeof client === 'function' ? client : async () => client;
    this.store = store;
    this.fetch = fetchImpl;
    this.now = now;
  }

  // Signed out: a refresh still under way must not store its token again.
  close() {
    this.closed = true;
    this.current = null;
  }

  // Pass the token the server just rejected to get another one.
  async access(rejected?: string): Promise<string> {
    const c = this.current;
    if (c && c.access !== rejected && c.expiresAt - EARLY > this.now()) return c.access;
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null;
    });
    return (await this.refreshing).access;
  }

  private async refresh(): Promise<Tokens> {
    const [client, saved] = await Promise.all([this.client(), this.store.load()]);
    const p = PROVIDERS[client.kind];
    if (!saved || this.closed) throw new OAuthError(`Sign in to ${p.name} in Settings.`, true);
    const t = await requestTokens(
      client,
      { grant_type: 'refresh_token', refresh_token: saved, scope: p.scope },
      this.fetch,
      this.now,
    );
    if (this.closed) throw new OAuthError(`Signed out of ${p.name}.`);
    // Before anything uses the new access token, so a crash can't lose it.
    if (t.refresh && t.refresh !== saved) await this.store.save(t.refresh);
    this.current = t;
    return t;
  }
}

// Whose drive this is, to show in Settings. Also proves that the token works.
export async function accountName(kind: CloudKind, access: string, fetchImpl: Fetch = fetch): Promise<string> {
  const p = PROVIDERS[kind];
  const url =
    kind === 'onedrive'
      ? 'https://graph.microsoft.com/v1.0/me/drive?$select=id,owner'
      : 'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)';
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${access}` } });
  const r = (await res.json().catch(() => ({}))) as {
    owner?: { user?: { displayName?: string; email?: string } };
    user?: { displayName?: string; emailAddress?: string };
    error?: { message?: string };
  };
  if (!res.ok) throw new OAuthError(`Signed in, but ${p.name} refused access: ${r.error?.message || `error ${res.status}`}`);
  return r.user?.emailAddress || r.user?.displayName || r.owner?.user?.email || r.owner?.user?.displayName || p.name;
}
