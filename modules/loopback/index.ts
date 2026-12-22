// A one-request web server on 127.0.0.1 (Android, in our own builds only).
// Null in Expo Go, where the native code isn't there.
import { requireOptionalNativeModule } from 'expo';

export type Loopback = {
  start(): Promise<number>; // the port
  waitForRedirect(): Promise<string>; // "/?code=…&state=…"
  stop(): Promise<void>;
};

export const loopback = requireOptionalNativeModule<Loopback>('KatNotesLoopback');
