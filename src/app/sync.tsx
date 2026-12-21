// Sync status, a manual "Sync now", and the conflict list: each conflict is
// a note changed on both sides, where the other device's version is in
// place and the phone's version was kept as a copy.
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { pathToNote } from '@/core/note';
import { discardMine, keepBoth, keepMine } from '@/storage/sync';
import { useTheme } from '@/ui/theme';
import { useVault } from '@/ui/VaultContext';

export default function SyncScreen() {
  'use no memo';
  // The vault is mutated in place, so React Compiler would cache reads from it
  // forever (it drops the `version` dependency). Re-render normally instead.
  const t = useTheme();
  const { vault, status, sync, canSync, settings, version } = useVault();
  const [busy, setBusy] = useState(false);
  void version;

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      Alert.alert('Failed', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const open = (path: string) => {
    const ref = pathToNote(path);
    if (ref) router.push({ pathname: '/note/[kind]/[id]', params: { kind: ref.kind, id: ref.id } });
  };

  const dirty = Object.entries(vault.state.files).filter(([, f]) => f.dirty).map(([p]) => p);

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.page}>
      <Text style={{ color: t.muted }}>
        {canSync ? `GitHub: ${settings.github.owner}/${settings.github.repo} (${settings.github.branch})` : 'Not connected. Set up GitHub in Settings.'}
      </Text>
      <Text style={{ color: status.error ? t.danger : t.text, marginTop: 8 }}>{status.error ?? (status.message || 'Idle')}</Text>
      {vault.state.lastSync && <Text style={{ color: t.muted }}>Last completed: {new Date(vault.state.lastSync).toLocaleString()}</Text>}
      <Pressable
        onPress={() => void sync()}
        disabled={!canSync || status.running}
        style={[styles.primary, { backgroundColor: canSync ? t.accent : t.border }]}
      >
        {status.running ? <ActivityIndicator color={t.accentText} /> : <Text style={{ color: t.accentText, fontWeight: '600' }}>Sync now</Text>}
      </Pressable>

      {dirty.length > 0 && (
        <>
          <Text style={[styles.section, { color: t.text }]}>Waiting to upload ({dirty.length})</Text>
          {dirty.slice(0, 50).map((p) => (
            <Text key={p} style={{ color: t.muted }}>
              {p}
            </Text>
          ))}
        </>
      )}

      <Text style={[styles.section, { color: t.text }]}>Conflicts</Text>
      {vault.state.conflicts.length === 0 ? (
        <Text style={{ color: t.muted }}>None.</Text>
      ) : (
        vault.state.conflicts.map((c, i) => (
          <View key={c.copy} style={[styles.card, { borderColor: t.border, backgroundColor: t.panel }]}>
            <Text style={{ color: t.text, fontWeight: '600' }}>{c.path}</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>
              Changed on both sides ({new Date(c.at).toLocaleString()}). The other device&apos;s version is in place; yours is in {c.copy}.
            </Text>
            <View style={styles.links}>
              <Pressable onPress={() => open(c.path)}>
                <Text style={{ color: t.accent }}>Open theirs</Text>
              </Pressable>
              <Pressable onPress={() => open(c.copy)}>
                <Text style={{ color: t.accent }}>Open mine</Text>
              </Pressable>
            </View>
            <View style={styles.actions}>
              <Action label="Use mine" disabled={busy} onPress={() => void run(() => keepMine(vault, i))} color={t.accent} />
              <Action label="Use theirs" disabled={busy} onPress={() => void run(() => discardMine(vault, i))} color={t.accent} />
              <Action label="Keep both" disabled={busy} onPress={() => void run(() => keepBoth(vault, i))} color={t.muted} />
            </View>
          </View>
        ))
      )}
    </ScrollView>
  );
}

function Action({ label, onPress, color, disabled }: { label: string; onPress: () => void; color: string; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={6} style={{ opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ color, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 48, gap: 4 },
  section: { fontSize: 18, fontWeight: '700', marginTop: 24, marginBottom: 6 },
  primary: { marginTop: 14, borderRadius: 8, paddingVertical: 12, alignItems: 'center' },
  card: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 6, marginBottom: 10 },
  links: { flexDirection: 'row', gap: 20 },
  actions: { flexDirection: 'row', gap: 20, marginTop: 4 },
});
