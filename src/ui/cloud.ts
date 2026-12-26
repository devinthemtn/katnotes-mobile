// The signed-in connection to each cloud drive. The folder screen and sync
// share one, so that they also share its access token.
import { chooseClient } from '../storage/clientIds.ts';
import { CloudHttp, type CloudDrive, type Folder } from '../storage/cloudHttp.ts';
import { GoogleDrive, GoogleDriveBackend } from '../storage/googledrive.ts';
import { PROVIDERS, TokenSource, type CloudKind } from '../storage/oauth.ts';
import { OneDrive, OneDriveBackend } from '../storage/onedrive.ts';
import { cloudTokenStore, loadClientSecret, type CloudSettings } from '../storage/settings.ts';
import type { Backend } from '../storage/types.ts';

type Connection = { clientId: string; tokens: TokenSource; http: CloudHttp };
const open = new Map<CloudKind, Connection>();

function connect(kind: CloudKind, clientId: string): CloudHttp {
  const c = open.get(kind);
  if (c && c.clientId === clientId) return c.http;
  c?.tokens.close();
  const tokens = new TokenSource(
    async () => chooseClient(kind, { clientId, clientSecret: await loadClientSecret(kind) }) ?? { kind, clientId },
    cloudTokenStore(kind),
  );
  const http = new CloudHttp(PROVIDERS[kind].name, tokens);
  open.set(kind, { clientId, tokens, http });
  return http;
}

// Forget the connection after signing in or out.
export function disconnect(kind: CloudKind) {
  open.get(kind)?.tokens.close();
  open.delete(kind);
}

export function cloudDrive(kind: CloudKind, s: CloudSettings): CloudDrive {
  const http = connect(kind, s.clientId);
  return kind === 'onedrive' ? new OneDrive(http) : new GoogleDrive(http);
}

export function cloudBackend(kind: CloudKind, s: CloudSettings): Backend | null {
  if (!s.account || !s.folderId) return null;
  const folder: Folder = { id: s.folderId, name: s.folderName };
  const http = connect(kind, s.clientId);
  return kind === 'onedrive' ? new OneDriveBackend(new OneDrive(http), folder) : new GoogleDriveBackend(new GoogleDrive(http), folder);
}
