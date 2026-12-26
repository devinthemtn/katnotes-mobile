// KatNotes' own registrations with Microsoft and Google, so that signing in
// takes no setup. docs/registering.md has the steps.
//
// None of this is secret: anyone can read it out of the APK. Google hands its
// desktop clients a "secret" but treats it as public too; PKCE is what
// protects a sign-in. Leave a clientId empty to turn that service off.
import type { CloudKind, OAuthClient } from './oauth.ts';

export const BUILT_IN: Record<CloudKind, { clientId: string; clientSecret?: string }> = {
  onedrive: { clientId: '' },
  googledrive: { clientId: '', clientSecret: '' },
};

// The client to sign in with: the user's own when they entered one, else ours.
// Null when there is neither.
export function chooseClient(
  kind: CloudKind,
  own: { clientId: string; clientSecret?: string | null },
  builtIn = BUILT_IN,
): OAuthClient | null {
  const id = own.clientId.trim();
  const ours = builtIn[kind];
  if (id && id !== ours.clientId) return { kind, clientId: id, clientSecret: own.clientSecret?.trim() || undefined };
  if (!ours.clientId) return null;
  return { kind, clientId: ours.clientId, clientSecret: ours.clientSecret || undefined };
}
