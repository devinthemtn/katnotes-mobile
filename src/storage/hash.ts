// Which content hash a remote reports for its files. Sync compares it with the
// same hash of the phone's copy, so it goes by the remote's id.
import { gitBlobSha, quickXorHash, sha1Hex } from '../core/bytes.ts';

export type HashFn = (data: Uint8Array) => string;

export function hashForRemote(remote: string | undefined): HashFn {
  if (remote?.startsWith('onedrive:')) return quickXorHash;
  if (remote?.startsWith('googledrive:')) return sha1Hex;
  return gitBlobSha;
}
