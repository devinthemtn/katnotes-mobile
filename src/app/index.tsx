// Note list: Pages / Journal, search, tag filter, pinned first. Header has
// Today, New page, Sync status and Settings.
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { isPinned, type Kind, type Note } from '@/core/note';
import { useTheme } from '@/ui/theme';
import { useVault } from '@/ui/VaultContext';
import { NewPageDialog } from '@/ui/NewPageDialog';

export default function NoteList() {
  'use no memo';
  // The vault is mutated in place, so React Compiler would cache reads from it
  // forever (it drops the `version` dependency). Re-render normally instead.
  const t = useTheme();
  const { vault, ready, version, status, sync, canSync } = useVault();
  const [kind, setKind] = useState<Kind>('page');
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState('');
  const [creating, setCreating] = useState(false);
  // A tapped @tag in a note opens the list searching for it.
  const params = useLocalSearchParams<{ q?: string }>();
  const [seenQ, setSeenQ] = useState(params.q);
  if (params.q !== seenQ) {
    setSeenQ(params.q);
    if (params.q) setQuery(params.q);
  }

  const notes = useMemo(() => {
    void version;
    const q = query.trim().toLowerCase();
    // A search looks through both kinds; otherwise show the selected tab.
    let list = vault.notes(q ? undefined : kind);
    if (tag) list = list.filter((n) => n.tags.includes(tag));
    if (q) {
      const words = q.split(/\s+/);
      list = list.filter((n) => {
        const hay = `${n.title}\n${n.id}\n${n.tags.join(' ')}\n${n.body}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
      // Title matches first.
      list.sort((a, b) => Number(!a.title.toLowerCase().includes(q)) - Number(!b.title.toLowerCase().includes(q)));
    }
    return list;
  }, [vault, version, kind, query, tag]);

  const tags = useMemo(() => {
    void version;
    return vault.tags();
  }, [vault, version]);

  const open = (n: { kind: Kind; id: string }) => router.push({ pathname: '/note/[kind]/[id]', params: { kind: n.kind, id: n.id } });

  const openToday = async () => {
    try {
      open(await vault.journalFor(new Date()));
    } catch (e) {
      Alert.alert("Couldn't open today's entry", String(e instanceof Error ? e.message : e));
    }
  };

  const conflicts = vault.state.conflicts.length;

  return (
    <View style={[styles.fill, { backgroundColor: t.bg }]}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <View style={styles.headerButtons}>
              <HeaderButton label="Today" onPress={openToday} color={t.accent} />
              <HeaderButton label="New" onPress={() => setCreating(true)} color={t.accent} />
              <HeaderButton label="⚙" onPress={() => router.push('/settings')} color={t.text} />
            </View>
          ),
        }}
      />
      <Pressable onPress={() => router.push('/sync')} style={[styles.syncBar, { borderColor: t.border }]}>
        {status.running && <ActivityIndicator size="small" color={t.accent} />}
        <Text style={{ color: status.error ? t.danger : t.muted, flex: 1 }} numberOfLines={1}>
          {!canSync
            ? 'Not syncing: tap ⚙ to connect your notes repo'
            : status.error
              ? `Sync failed: ${status.error}`
              : status.message || (vault.state.lastSync ? `Last sync ${new Date(vault.state.lastSync).toLocaleString()}` : 'Not synced yet')}
        </Text>
        {conflicts > 0 && <Text style={{ color: t.warning, fontWeight: '600' }}>{conflicts} conflict{conflicts > 1 ? 's' : ''}</Text>}
        {vault.dirtyCount > 0 && !status.running && <Text style={{ color: t.muted }}>{vault.dirtyCount} unsynced</Text>}
      </Pressable>

      <View style={styles.searchRow}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search titles, tags, text"
          placeholderTextColor={t.muted}
          style={[styles.search, { color: t.text, borderColor: t.border, backgroundColor: t.panel }]}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
        />
      </View>

      {!query && (
        <View style={styles.tabs}>
          {(['page', 'journal'] as Kind[]).map((k) => (
            <Pressable
              key={k}
              onPress={() => setKind(k)}
              style={[styles.tab, kind === k && { borderBottomColor: t.accent }]}
            >
              <Text style={{ color: kind === k ? t.accent : t.muted, fontWeight: '600' }}>{k === 'page' ? 'Pages' : 'Journal'}</Text>
            </Pressable>
          ))}
        </View>
      )}

      {tags.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tagStrip} contentContainerStyle={styles.tagStripInner}>
          {tags.slice(0, 40).map(({ tag: name, count }) => (
            <Pressable
              key={name}
              onPress={() => setTag(tag === name ? '' : name)}
              style={[styles.chip, { borderColor: tag === name ? t.accent : t.border, backgroundColor: tag === name ? t.accentSoft : 'transparent' }]}
            >
              <Text style={{ color: tag === name ? t.accent : t.muted, fontSize: 13 }}>
                #{name} {count}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {!ready ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={t.accent} />
      ) : (
        <FlatList
          data={notes}
          keyExtractor={(n) => `${n.kind}/${n.id}`}
          renderItem={({ item }) => <Row note={item} onPress={() => open(item)} />}
          refreshControl={<RefreshControl refreshing={false} onRefresh={() => void sync()} enabled={canSync} />}
          ListEmptyComponent={
            <Text style={[styles.empty, { color: t.muted }]}>
              {query || tag ? 'Nothing matches.' : canSync ? 'No notes yet. Pull down to sync.' : 'No notes yet.'}
            </Text>
          }
          keyboardShouldPersistTaps="handled"
        />
      )}
      <NewPageDialog
        visible={creating}
        onClose={() => setCreating(false)}
        onCreate={async (title, tagList) => {
          const n = await vault.createPage(title, tagList);
          setCreating(false);
          open(n);
        }}
      />
    </View>
  );
}

function Row({ note, onPress }: { note: Note; onPress: () => void }) {
  const t = useTheme();
  const date = note.kind === 'journal' ? note.id : `${note.updated.y}-${String(note.updated.mo).padStart(2, '0')}-${String(note.updated.d).padStart(2, '0')}`;
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, { borderColor: t.border, backgroundColor: pressed ? t.accentSoft : 'transparent' }]}>
      <View style={styles.rowTop}>
        <Text style={[styles.title, { color: t.text }]} numberOfLines={1}>
          {isPinned(note) ? '📌 ' : ''}
          {note.title}
        </Text>
        <Text style={{ color: t.muted, fontSize: 12 }}>{date}</Text>
      </View>
      {!!note.snippet && (
        <Text style={{ color: t.muted }} numberOfLines={1}>
          {note.snippet}
        </Text>
      )}
      {(note.tags.length > 0 || note.problem) && (
        <Text style={{ color: note.problem ? t.danger : t.accent, fontSize: 12 }} numberOfLines={1}>
          {note.problem ? '⚠ frontmatter problem  ' : ''}
          {note.tags.map((x) => '#' + x).join(' ')}
        </Text>
      )}
    </Pressable>
  );
}

function HeaderButton({ label, onPress, color }: { label: string; onPress: () => void; color: string }) {
  return (
    <Pressable onPress={onPress} hitSlop={8} style={styles.headerButton}>
      <Text style={{ color, fontSize: 16, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  headerButtons: { flexDirection: 'row', gap: 16, alignItems: 'center' },
  headerButton: { paddingHorizontal: 2 },
  syncBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  searchRow: { paddingHorizontal: 12, paddingTop: 10 },
  search: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16 },
  tabs: { flexDirection: 'row', paddingHorizontal: 12, marginTop: 6 },
  tab: { paddingVertical: 8, paddingHorizontal: 12, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tagStrip: { flexGrow: 0, marginTop: 6 },
  tagStripInner: { paddingHorizontal: 12, gap: 6 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  row: { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, gap: 2 },
  rowTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  title: { fontSize: 16, fontWeight: '600', flex: 1 },
  empty: { textAlign: 'center', marginTop: 40 },
});
