// What the OneDrive and Google Drive APIs have in common: bearer tokens that
// run out, "slow down" answers, and uploads through a session address.

export class CloudError extends Error {
  readonly status: number; // 0: no answer at all
  constructor(status: number, message: string) {
    super(message);
    this.name = 'CloudError';
    this.status = status;
  }
}

type Fetch = typeof fetch;
export type RequestOptions = {
  headers?: Record<string, string>;
  json?: unknown;
  body?: Uint8Array;
  auth?: boolean; // default true; false for addresses that carry their own key
  retry?: boolean; // default true; false where doing it twice would matter
};

const TRIES = 4;
const MAX_WAIT = 30_000;

export class CloudHttp {
  readonly name: string;
  private tokens: { access(rejected?: string): Promise<string> };
  private fetch: Fetch;
  private sleep: (ms: number) => Promise<void>;

  constructor(
    name: string,
    tokens: { access(rejected?: string): Promise<string> },
    fetchImpl: Fetch = fetch,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  ) {
    this.name = name;
    this.tokens = tokens;
    this.fetch = fetchImpl;
    this.sleep = sleep;
  }

  // Resolves with a successful response; throws CloudError for the rest.
  async request(method: string, url: string, o: RequestOptions = {}): Promise<Response> {
    const auth = o.auth ?? true;
    let token = auth ? await this.tokens.access() : '';
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetch(url, {
          method,
          headers: {
            ...(auth ? { Authorization: `Bearer ${token}` } : {}),
            ...(o.json !== undefined ? { 'Content-Type': 'application/json; charset=UTF-8' } : {}),
            ...o.headers,
          },
          body: o.json !== undefined ? JSON.stringify(o.json) : (o.body as BodyInit | undefined),
        });
      } catch (e) {
        throw new CloudError(0, `Can't reach ${this.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (res.ok) return res;
      if (res.status === 401 && auth && !renewed) {
        renewed = true;
        token = await this.tokens.access(token);
        continue;
      }
      const { message, reason } = await problem(res);
      const slowDown = res.status === 429 || (res.status === 403 && /rateLimitExceeded/i.test(reason));
      const again = slowDown || (res.status >= 500 && res.status !== 507 && (o.retry ?? true));
      if (again && attempt < TRIES) {
        const asked = Number(res.headers.get('Retry-After')) * 1000;
        const wait = asked > 0 ? asked : 1000 * 2 ** (attempt - 1);
        if (wait <= MAX_WAIT) {
          await this.sleep(wait);
          continue;
        }
      }
      throw new CloudError(res.status, this.explain(res.status, slowDown, message));
    }
  }

  async json<T>(method: string, url: string, o?: RequestOptions): Promise<T> {
    return (await (await this.request(method, url, o)).json()) as T;
  }

  async bytes(url: string, o?: RequestOptions): Promise<Uint8Array> {
    return new Uint8Array(await (await this.request('GET', url, o)).arrayBuffer());
  }

  private explain(status: number, slowDown: boolean, detail: string): string {
    if (slowDown) return `${this.name} is limiting requests; try again later.`;
    if (status === 401) return `${this.name} no longer accepts this sign-in. Sign out and in again in Settings.`;
    if (status === 507 || /quota/i.test(detail)) return `${this.name} is full.`;
    return `${this.name} error ${status}${detail ? ': ' + detail : ''}`;
  }
}

async function problem(res: Response): Promise<{ message: string; reason: string }> {
  try {
    const { error } = (await res.json()) as { error?: { message?: string; code?: unknown; errors?: { reason?: string }[] } };
    return { message: error?.message ?? '', reason: error?.errors?.[0]?.reason ?? String(error?.code ?? '') };
  } catch {
    return { message: '', reason: '' };
  }
}

// ---- what the folder screen and the backends share ----

export type Folder = { id: string; name: string };

export const NOTE_DIRS = ['pages', 'journal', 'assets'];

// Browsing a drive, to choose the notes folder. A null id is the top level.
export interface CloudDrive {
  open(id: string | null): Promise<{ folders: Folder[]; files: number }>;
  createFolder(parent: string | null, name: string): Promise<Folder>;
  // Which of these folders have pages/ or journal/ in them.
  findNotes(folders: Folder[]): Promise<Set<string>>;
}

export const isNotesFolder = (folders: Folder[]) => folders.some((f) => /^(pages|journal)$/i.test(f.name));

export const splitPath = (path: string): [string, string] => {
  const i = path.indexOf('/');
  return [path.slice(0, i), path.slice(i + 1)];
};

export const missingFolder = (service: string, name: string) =>
  new CloudError(404, `The folder "${name}" is no longer in ${service}. Choose the notes folder again in Settings.`);
