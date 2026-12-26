// Browse OneDrive or Google Drive and choose the folder the notes are in.
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { isNotesFolder, type Folder } from '@/storage/cloudHttp';
import { PROVIDERS } from '@/storage/oauth';
import { cloudDrive } from '@/ui/cloud';
import { useTheme } from '@/ui/theme';
import { useVault } from '@/ui/VaultContext';

type Listing = { at: string; folders: Folder[]; files: number };
const TOP = '';

export default function CloudFolderScreen() {
  const t = useTheme();
  const params = useLocalSearchParams<{ kind: string }>();
  const kind = params.kind === 'googledrive' ? 'googledrive' : 'onedrive';
  const { settings, updateSettings } = useVault();
  const saved = settings[kind];
  const service = PROVIDERS[kind].name;
  const drive = useMemo(() => cloudDrive(kind, saved), [kind, saved]);
  const [trail, setTrail] = useState<Folder[]>([]);
  const [listing, setListing] = useState<Listing | null>(null);
  const [notes, setNotes] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const here = trail.at(-1);
  const at = here?.id ?? TOP;

  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        const l = await drive.open(at || null);
        if (stale) return;
        setListing({ at, ...l });
        // Only a hint, so the list doesn't wait for it or fail with it.
        const found = await drive.findNotes(l.folders).catch(() => new Set<string>());
        if (!stale) setNotes((n) => new Set([...n, ...found]));
      } catch (e) {
        if (!stale) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      stale = true;
    };
  }, [drive, at, attempt]);

  const go = (next: Folder[]) => {
    setError('');
    setTrail(next);
  };
  const shown = listing?.at === at ? listing : null;

  const choose = async (f: Folder) => {
    await updateSettings({ backend: kind, [kind]: { ...saved, folderId: f.id, folderName: f.name } });
    router.back();
  };

  const pick = () => {
    if (!here || !shown) return;
    if (isNotesFolder(shown.folders) || shown.folders.length + shown.files === 0) {
      void choose(here);
      return;
    }
    Alert.alert(`Use "${here.name}"?`, 'It has other things in it and no KatNotes notes. KatNotes will add pages, journal and assets folders there.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Use it', onPress: () => void choose(here) },
    ]);
  };

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      await choose(await drive.createFolder(at || null, 'KatNotes'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };

  const taken = shown?.folders.some((f) => f.name.toLowerCase() === 'katnotes');

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={styles.page}>
        <Text style={{ color: t.muted }}>Open the folder that has your notes, the one with pages and journal in it.</Text>
        <Text style={[styles.path, { color: t.text }]}>{[service, ...trail.map((f) => f.name)].join(' › ')}</Text>
        {here && (
          <Pressable onPress={() => go(trail.slice(0, -1))} accessibilityRole="button" style={[styles.row, { borderColor: t.border }]}>
            <Text style={{ color: t.accent }}>‹ Back</Text>
          </Pressable>
        )}
        {error !== '' ? (
          <>
            <Text style={{ color: t.danger, marginTop: 12 }}>{error}</Text>
            <Pressable
              onPress={() => {
                setError('');
                setAttempt((n) => n + 1);
              }}
              accessibilityRole="button"
              style={{ paddingVertical: 12 }}
            >
              <Text style={{ color: t.accent, fontWeight: '600' }}>Try again</Text>
            </Pressable>
          </>
        ) : !shown ? (
          <ActivityIndicator color={t.accent} style={{ marginTop: 24 }} />
        ) : (
          <>
            {shown.folders.map((f) => (
              <Pressable key={f.id} onPress={() => go([...trail, f])} accessibilityRole="button" style={[styles.row, { borderColor: t.border }]}>
                <Text style={{ color: t.text, flex: 1 }}>{f.name}</Text>
                {notes.has(f.id) && <Text style={{ color: t.accent, fontSize: 12 }}>KatNotes folder</Text>}
              </Pressable>
            ))}
            {shown.folders.length === 0 && <Text style={{ color: t.muted, marginTop: 12 }}>No folders in here.</Text>}
          </>
        )}
      </ScrollView>
      <View style={[styles.bar, { borderColor: t.border, backgroundColor: t.panel }]}>
        <Text style={{ color: t.muted, fontSize: 12 }}>Notes already on this phone are merged into the folder you choose.</Text>
        {here && (
          <Pressable onPress={pick} disabled={!shown || busy} accessibilityRole="button" style={[styles.primary, { backgroundColor: t.accent, opacity: shown && !busy ? 1 : 0.5 }]}>
            <Text style={{ color: t.accentText, fontWeight: '600' }}>Use “{here.name}”</Text>
          </Pressable>
        )}
        {shown && !taken && !isNotesFolder(shown.folders) && (
          <Pressable onPress={() => void create()} disabled={busy} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 8 }}>
            <Text style={{ color: t.accent, fontWeight: '600' }}>New here? Create a KatNotes folder</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 24 },
  path: { fontSize: 16, fontWeight: '700', marginTop: 12, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 14 },
  bar: { borderTopWidth: StyleSheet.hairlineWidth, padding: 16, paddingBottom: 28, gap: 8 },
  primary: { borderRadius: 8, paddingVertical: 12, alignItems: 'center' },
});
