// Settings for one cloud drive: the user's own client ID, and signing in.
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { PROVIDERS, type CloudKind } from '@/storage/oauth';
import { cloudTokenStore, loadClientSecret, saveClientSecret } from '@/storage/settings';
import { signIn, type SignIn } from './signIn';
import { useTheme } from './theme';
import { useVault } from './VaultContext';

export function CloudSection({ kind }: { kind: CloudKind }) {
  const t = useTheme();
  const { settings, updateSettings } = useVault();
  const saved = settings[kind];
  const name = PROVIDERS[kind].name;
  const [clientId, setClientId] = useState(saved.clientId);
  const [secret, setSecret] = useState('');
  const [address, setAddress] = useState('');
  const [active, setActive] = useState<SignIn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<SignIn | null>(null);

  // Leaving the screen gives up on a sign-in that is still open.
  useEffect(() => () => current.current?.cancel(), []);

  const start = async () => {
    const id = clientId.trim();
    if (!id) {
      setError('Enter the client ID first.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (secret.trim()) await saveClientSecret(kind, secret.trim());
      const clientSecret = (kind === 'googledrive' && (await loadClientSecret(kind))) || undefined;
      const s = await signIn({ kind, clientId: id, clientSecret });
      current.current = s;
      setActive(s);
      const account = await s.done;
      await updateSettings({ ...settings, [kind]: { ...saved, clientId: id, account } });
      setSecret('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    current.current = null;
    setActive(null);
    setAddress('');
    setBusy(false);
  };

  const signOut = async () => {
    await cloudTokenStore(kind).clear();
    await saveClientSecret(kind, '');
    await updateSettings({ ...settings, [kind]: { ...saved, account: '' } });
  };

  const input = [styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.panel }];
  const label = [styles.label, { color: t.muted }];

  if (saved.account) {
    return (
      <>
        <Text style={{ color: t.text }}>
          Signed in to {name} as {saved.account}.
        </Text>
        <Pressable onPress={() => void signOut()} style={[styles.button, { borderColor: t.border }]}>
          <Text style={{ color: t.text, fontWeight: '600' }}>Sign out</Text>
        </Pressable>
      </>
    );
  }

  return (
    <>
      <Text style={{ color: t.muted }}>
        Uses an app registration of your own{kind === 'onedrive' ? ' with Microsoft' : ' with Google'}. The README lists the steps.
      </Text>
      <Text style={label}>Client ID</Text>
      <TextInput value={clientId} onChangeText={setClientId} editable={!busy} autoCapitalize="none" autoCorrect={false} style={input} />
      {kind === 'googledrive' && (
        <>
          <Text style={label}>Client secret</Text>
          <TextInput value={secret} onChangeText={setSecret} editable={!busy} autoCapitalize="none" autoCorrect={false} secureTextEntry style={input} />
        </>
      )}
      {error !== '' && <Text style={{ color: t.danger, marginTop: 8 }}>{error}</Text>}
      <Pressable
        onPress={() => (active ? active.cancel() : void start())}
        disabled={busy && !active}
        style={[styles.button, { borderColor: t.accent }]}
      >
        {busy && !active ? <ActivityIndicator color={t.accent} /> : <Text style={{ color: t.accent, fontWeight: '600' }}>{active ? 'Cancel sign-in' : `Sign in to ${name}`}</Text>}
      </Pressable>
      {active && (
        <>
          <Text style={label}>
            If the browser ends on a page that can&apos;t be reached, copy its whole address and paste it here.
          </Text>
          <TextInput value={address} onChangeText={setAddress} placeholder="http://…" placeholderTextColor={t.muted} autoCapitalize="none" autoCorrect={false} style={input} />
          <Pressable onPress={() => active.paste(address)} disabled={!address.trim()} style={[styles.button, { borderColor: t.border, opacity: address.trim() ? 1 : 0.5 }]}>
            <Text style={{ color: t.text, fontWeight: '600' }}>Finish with this address</Text>
          </Pressable>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  label: { marginTop: 10, fontSize: 13 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16 },
  button: { marginTop: 12, borderWidth: 1, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
});
