// Settings for one cloud drive: sign in, then choose the notes folder.
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { BUILT_IN, chooseClient } from '@/storage/clientIds';
import { PROVIDERS, type CloudKind } from '@/storage/oauth';
import { cloudTokenStore, loadClientSecret, saveClientSecret } from '@/storage/settings';
import { disconnect } from './cloud';
import { returnsByItself, signIn, type SignIn } from './signIn';
import { useTheme } from './theme';
import { useVault } from './VaultContext';

const chooseFolder = (kind: CloudKind) => router.push({ pathname: '/cloud-folder', params: { kind } });

export function CloudSection({ kind }: { kind: CloudKind }) {
  return useVault().settings[kind].account ? <SignedIn kind={kind} /> : <SignedOut kind={kind} />;
}

function SignedIn({ kind }: { kind: CloudKind }) {
  const t = useTheme();
  const { settings, updateSettings } = useVault();
  const saved = settings[kind];
  const name = PROVIDERS[kind].name;
  const inUse = settings.backend === kind;

  const signOut = async () => {
    disconnect(kind);
    await cloudTokenStore(kind).clear();
    await saveClientSecret(kind, '');
    await updateSettings({
      ...(inUse ? { backend: 'none' } : {}),
      [kind]: { ...saved, account: '', folderId: '', folderName: '' },
    });
  };
  const confirmSignOut = () =>
    Alert.alert(`Sign out of ${name}?`, 'Your notes stay on this phone and in the cloud, but no longer sync.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ]);

  return (
    <>
      <Text style={{ color: t.text }}>Signed in as {saved.account}</Text>
      <Text style={{ color: saved.folderId ? t.text : t.danger }}>
        {saved.folderId ? `Notes folder: ${saved.folderName}` : 'Choose your notes folder to start syncing.'}
      </Text>
      {saved.folderId !== '' && !inUse && (
        <Button label={`Sync with ${name}`} color={t.accent} onPress={() => void updateSettings({ backend: kind })} />
      )}
      <Button label={saved.folderId ? 'Change folder' : 'Choose folder'} color={saved.folderId ? t.text : t.accent} onPress={() => chooseFolder(kind)} />
      <Button label="Sign out" color={t.text} onPress={confirmSignOut} />
    </>
  );
}

function SignedOut({ kind }: { kind: CloudKind }) {
  const t = useTheme();
  const { settings, updateSettings } = useVault();
  const saved = settings[kind];
  const name = PROVIDERS[kind].name;
  const [clientId, setClientId] = useState(saved.clientId === BUILT_IN[kind].clientId ? '' : saved.clientId);
  const [secret, setSecret] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [pasting, setPasting] = useState(!returnsByItself);
  const [address, setAddress] = useState('');
  const [active, setActive] = useState<SignIn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = useRef<SignIn | null>(null);
  const gone = useRef(false);

  // Leaving the screen gives up on a sign-in that is still open.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      current.current?.cancel();
    };
  }, []);

  const available = chooseClient(kind, { clientId }) !== null;

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      if (secret.trim()) await saveClientSecret(kind, secret.trim());
      const client = chooseClient(kind, { clientId, clientSecret: await loadClientSecret(kind) });
      if (!client) return;
      const s = await signIn(client);
      current.current = s;
      if (gone.current) s.cancel();
      setActive(s);
      const account = await s.done;
      // Being signed in replaces this component, so look before saving.
      const left = gone.current;
      await updateSettings({ [kind]: { clientId: client.clientId, account, folderId: '', folderName: '' } });
      if (!left) chooseFolder(kind);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      current.current = null;
      setActive(null);
      setAddress('');
      setBusy(false);
    }
  };

  const input = [styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.panel }];
  const label = [styles.label, { color: t.muted }];

  return (
    <>
      <Text style={{ color: t.muted }}>
        Keep your notes in a {name} folder. The {name} app on your computer syncs the same folder for KatNotes there.
      </Text>
      {kind === 'googledrive' && (
        <Text style={{ color: t.muted, marginTop: 6 }}>
          Google hasn&apos;t reviewed KatNotes yet, so it may warn that the app isn&apos;t verified. To go on, tap Advanced, then Go to KatNotes.
        </Text>
      )}
      {!available && <Text style={{ color: t.danger, marginTop: 6 }}>{name} isn&apos;t set up in this version of KatNotes yet.</Text>}
      {error !== '' && <Text style={{ color: t.danger, marginTop: 8 }}>{error}</Text>}

      {busy && !active ? (
        <ActivityIndicator color={t.accent} style={{ marginTop: 16 }} />
      ) : active ? (
        <>
          <Text style={{ color: t.text, marginTop: 8 }}>Finish signing in in the browser, then come back here.</Text>
          {pasting ? (
            <>
              <Text style={label}>If the browser ends on a page that can&apos;t be reached, copy its whole address and paste it here.</Text>
              <TextInput value={address} onChangeText={setAddress} placeholder="http://…" placeholderTextColor={t.muted} autoCapitalize="none" autoCorrect={false} style={input} />
              <Button label="Finish with this address" color={t.accent} disabled={!address.trim()} onPress={() => active.paste(address)} />
            </>
          ) : (
            <Link label="Browser didn't return?" color={t.accent} onPress={() => setPasting(true)} />
          )}
          <Button label="Cancel sign-in" color={t.text} onPress={() => active.cancel()} />
        </>
      ) : (
        <Button label={`Sign in to ${name}`} color={t.accent} disabled={!available} onPress={() => void start()} />
      )}

      {!busy && <Link label={advanced ? 'Hide advanced' : 'Advanced'} color={t.muted} onPress={() => setAdvanced(!advanced)} />}
      {!busy && advanced && (
        <>
          <Text style={{ color: t.muted }}>Sign in through your own app registration instead of the KatNotes one. See docs/registering.md in the source.</Text>
          <Text style={label}>Client ID</Text>
          <TextInput value={clientId} onChangeText={setClientId} autoCapitalize="none" autoCorrect={false} style={input} />
          {kind === 'googledrive' && (
            <>
              <Text style={label}>Client secret</Text>
              <TextInput value={secret} onChangeText={setSecret} autoCapitalize="none" autoCorrect={false} secureTextEntry style={input} />
            </>
          )}
        </>
      )}
    </>
  );
}

function Button({ label, color, onPress, disabled }: { label: string; color: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" style={[styles.button, { borderColor: color, opacity: disabled ? 0.4 : 1 }]}>
      <Text style={{ color, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

function Link({ label, color, onPress }: { label: string; color: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={6} style={{ marginTop: 12 }}>
      <Text style={{ color }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  label: { marginTop: 10, fontSize: 13 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16 },
  button: { marginTop: 12, borderWidth: 1, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
});
