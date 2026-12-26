// The phone's half of a cloud sign-in: opens the browser, catches the redirect
// and keeps the refresh token.
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { loopback } from '../../modules/loopback';
import { accountName, codeFromRedirect, exchangeCode, startSignIn, TokenSource, type OAuthClient } from '../storage/oauth.ts';
import { cloudTokenStore } from '../storage/settings.ts';
import { disconnect } from './cloud.ts';

// False in Expo Go, where the user has to paste the address.
export const returnsByItself = !!loopback;

const crypto = {
  randomBytes: (n: number) => Crypto.getRandomBytes(n),
  sha256: async (data: Uint8Array) =>
    new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, Uint8Array.from(data))),
};

// Nothing listens here: used where the loopback module is missing (Expo Go),
// so the browser stops on an address the user can copy.
const PASTE_PORT = 53682;

export type SignIn = {
  // Resolves with the account's name once signed in.
  done: Promise<string>;
  // Finish with the address the browser ended on.
  paste(address: string): void;
  cancel(): void;
};

export async function signIn(client: OAuthClient): Promise<SignIn> {
  disconnect(client.kind);
  let port = PASTE_PORT;
  let caught: Promise<string> | null = null;
  if (loopback) {
    port = await loopback.start();
    caught = loopback.waitForRedirect();
    caught.catch(() => {}); // handled through the race below
  }
  const stop = () => void loopback?.stop().catch(() => {});

  let paste!: (address: string) => void;
  let fail!: (e: Error) => void;
  const pasted = new Promise<string>((resolve, reject) => {
    paste = resolve;
    fail = reject;
  });
  pasted.catch(() => {});

  try {
    const req = await startSignIn(client, port, crypto);
    await WebBrowser.openBrowserAsync(req.url, { createTask: false });
    const finish = async () => {
      try {
        const address = await Promise.race(caught ? [caught, pasted] : [pasted]);
        const tokens = await exchangeCode(client, req, codeFromRedirect(address, req.state));
        const store = cloudTokenStore(client.kind);
        const name = await accountName(client.kind, tokens.access);
        await store.save(tokens.refresh);
        // Renew once now, so that a missing client secret shows up here
        // and not an hour later.
        await new TokenSource(client, store).access();
        return name;
      } finally {
        stop();
      }
    };
    return { done: finish(), paste, cancel: () => fail(new Error('Sign-in was cancelled.')) };
  } catch (e) {
    stop();
    throw e;
  }
}
