// The GitHub repo the desktop already syncs to (`katnotes sync` commits and
// pushes ~/KatNotes). Uses the REST Git Data API: read the branch's tree,
// fetch blobs, and push all phone changes as a single commit. The desktop's
// `git pull --rebase` picks that commit up like any other.
import { fromBase64, toBase64 } from '../core/bytes.ts';
import { HeadMovedError, type Backend, type Change, type RemoteTree } from './types.ts';

export type GitHubConfig = {
  owner: string;
  repo: string;
  branch: string;
  token: string; // fine-grained personal access token: Contents read/write on this repo
};

type Fetch = typeof fetch;

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

const API = 'https://api.github.com';

export class GitHubBackend implements Backend {
  readonly id: string;
  readonly label: string;
  private cfg: GitHubConfig;
  private fetch: Fetch;

  constructor(cfg: GitHubConfig, fetchImpl: Fetch = fetch) {
    this.cfg = cfg;
    this.fetch = fetchImpl;
    this.id = `github:${cfg.owner}/${cfg.repo}@${cfg.branch}`;
    this.label = `GitHub: ${cfg.owner}/${cfg.repo} (${cfg.branch})`;
  }

  private repoPath(p: string) {
    return `/repos/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repo)}${p}`;
  }

  private refPath() {
    return this.cfg.branch.split('/').map(encodeURIComponent).join('/');
  }

  private async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(API + path, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${this.cfg.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new GitHubError(0, `Can't reach GitHub: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.ok) return (await res.json()) as T;
    let detail = '';
    try {
      detail = ((await res.json()) as { message?: string }).message ?? '';
    } catch {
      /* not JSON */
    }
    throw new GitHubError(res.status, explain(res.status, detail));
  }

  // Check the token and repo before saving settings. Returns the default
  // branch, useful when the configured branch is missing.
  async check(): Promise<{ defaultBranch: string; canPush: boolean }> {
    const r = await this.api<{ default_branch: string; permissions?: { push?: boolean } }>('GET', this.repoPath(''));
    return { defaultBranch: r.default_branch, canPush: r.permissions?.push ?? false };
  }

  async fetchTree(): Promise<RemoteTree> {
    let head: string;
    try {
      const ref = await this.api<{ object: { sha: string } }>('GET', this.repoPath(`/git/ref/heads/${this.refPath()}`));
      head = ref.object.sha;
    } catch (e) {
      // 409: the repository is empty; 404: no such branch yet.
      if (e instanceof GitHubError && (e.status === 409 || e.status === 404)) {
        await this.check(); // a missing repo or bad token still errors
        return { head: null, tree: null, files: new Map() };
      }
      throw e;
    }
    const commit = await this.api<{ tree: { sha: string } }>('GET', this.repoPath(`/git/commits/${head}`));
    const tree = await this.api<{ truncated: boolean; tree: { path: string; type: string; mode: string; sha: string }[] }>(
      'GET',
      this.repoPath(`/git/trees/${commit.tree.sha}?recursive=1`),
    );
    if (tree.truncated) throw new GitHubError(0, 'The repository has too many files for one listing.');
    const files = new Map<string, string>();
    for (const e of tree.tree) {
      if (e.type === 'blob' && e.mode !== '120000') files.set(e.path, e.sha);
    }
    return { head, tree: commit.tree.sha, files };
  }

  async fetchFile(_path: string, sha: string): Promise<Uint8Array> {
    const b = await this.api<{ content: string; encoding: string }>('GET', this.repoPath(`/git/blobs/${sha}`));
    if (b.encoding !== 'base64') throw new GitHubError(0, `unexpected blob encoding ${b.encoding}`);
    return fromBase64(b.content);
  }

  async commit(base: RemoteTree, changes: Change[], message: string) {
    const hashes = new Map<string, string>();
    const entries: { path: string; mode: string; type: string; sha: string | null }[] = [];
    // Blobs, a few at a time.
    const queue = [...changes];
    const worker = async () => {
      for (let c = queue.shift(); c; c = queue.shift()) {
        if (c.data === null) {
          if (base.files.has(c.path)) entries.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
          continue;
        }
        const blob = await this.api<{ sha: string }>('POST', this.repoPath('/git/blobs'), {
          content: toBase64(c.data),
          encoding: 'base64',
        });
        hashes.set(c.path, blob.sha);
        entries.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha });
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    if (!entries.length) return { head: base.head ?? '', hashes };
    entries.sort((a, b) => (a.path < b.path ? -1 : 1));

    const tree = await this.api<{ sha: string }>('POST', this.repoPath('/git/trees'), {
      ...(base.tree ? { base_tree: base.tree } : {}),
      tree: entries,
    });
    const commit = await this.api<{ sha: string }>('POST', this.repoPath('/git/commits'), {
      message,
      tree: tree.sha,
      parents: base.head ? [base.head] : [],
    });
    try {
      if (base.head) {
        await this.api('PATCH', this.repoPath(`/git/refs/heads/${this.refPath()}`), { sha: commit.sha, force: false });
      } else {
        await this.api('POST', this.repoPath('/git/refs'), { ref: `refs/heads/${this.cfg.branch}`, sha: commit.sha });
      }
    } catch (e) {
      // Not a fast-forward (or the branch appeared): someone pushed meanwhile.
      if (e instanceof GitHubError && e.status === 422) throw new HeadMovedError();
      throw e;
    }
    return { head: commit.sha, hashes };
  }
}

function explain(status: number, detail: string): string {
  switch (status) {
    case 401:
      return 'GitHub rejected the token (expired or mistyped?).';
    case 403:
      return detail.toLowerCase().includes('rate limit')
        ? 'GitHub rate limit reached; try again later.'
        : `GitHub refused access: ${detail || 'the token lacks permission (needs Contents: read and write).'}`;
    case 404:
      return 'Repository or branch not found, or the token has no access to it.';
    default:
      return `GitHub error ${status}${detail ? ': ' + detail : ''}`;
  }
}

// "owner/repo", "https://github.com/owner/repo(.git)" or "git@github.com:owner/repo.git".
export function parseRepo(s: string): { owner: string; repo: string } | null {
  const m = s.trim().match(/^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}
