// One note: rendered preview or raw Markdown editor, with tags, pin, a
// formatting toolbar, the "[[" link picker and autosave.
import * as ImagePicker from 'expo-image-picker';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { fromBase64, utf8Decode, utf8Encode } from '@/core/bytes';
import { isJournalId, kindDir, notePath, PINNED_KEY, saveNote, slugify, type Kind, type Note } from '@/core/note';
import { linkMarkdown, linkSuggestions, linkText, type LinkSuggestion } from '@/katnotes/links';
import { toggleTask, today } from '@/katnotes/tasks';
import { keepAsConflict } from '@/storage/sync';
import { afterNewline, cycleHeading, insertAt, insertBlock, insertLink, linkContext, toggleTaskLine, wrap, type Edit, type Sel } from '@/ui/editorOps';
import type { PreviewMessage } from '@/render/render';
import { Preview } from '@/ui/Preview';
import { shareNote, type ShareFormat } from '@/ui/shareNote';
import { useTheme } from '@/ui/theme';
import { useVault } from '@/ui/VaultContext';

const AUTOSAVE_MS = 1000;

export default function NoteScreen() {
  const params = useLocalSearchParams<{ kind: string; id: string }>();
  const kind: Kind = params.kind === 'journal' ? 'journal' : 'page';
  const id = String(params.id);
  const t = useTheme();
  const { vault, fs, version } = useVault();

  const [note, setNote] = useState<Note | null>(null);
  const [missing, setMissing] = useState(false);
  const [body, setBody] = useState('');
  const [tags, setTags] = useState('');
  const [pinned, setPinned] = useState(false);
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [sharing, setSharing] = useState(false);
  const [sel, setSel] = useState<Sel>({ start: 0, end: 0 });
  const [forcedSel, setForcedSel] = useState<Sel | undefined>(undefined);

  // What the file held when we loaded or last saved it, and whether the
  // editor has changes not yet written.
  const diskText = useRef<string | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const live = useRef({ body, tags, pinned, note });
  useLayoutEffect(() => {
    live.current = { body, tags, pinned, note };
  });

  const load = useCallback(async () => {
    const f = await vault.loadFile(kind, id);
    if (!f) {
      setMissing(true);
      return;
    }
    diskText.current = f.text;
    dirty.current = false;
    setNote(f.note);
    setBody(f.note.body);
    setTags(f.note.tags.join(', '));
    setPinned(f.note.extra[PINNED_KEY] === true);
    setMissing(false);
    return f.note;
  }, [vault, kind, id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading from disk is async
    void load().then((n) => {
      // Empty notes open in the editor, the rest as a rendered page.
      if (n && n.body.replace(/^# .*\n*/, '').trim() === '') setMode('edit');
    });
  }, [load]);

  // A sync changed the file: reload when there is nothing unsaved.
  useEffect(() => {
    if (!note || dirty.current) return;
    void (async () => {
      const data = await vault.fs.read(notePath(kind, id));
      if (data === null) {
        setMissing(true);
        return;
      }
      if (utf8Decode(data) !== diskText.current && !dirty.current) await load();
    })();
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (!dirty.current || !live.current.note) return;
    if (saving.current) await saving.current;
    const run = (async () => {
      const { body: b, tags: tg, pinned: pin, note: n } = live.current;
      if (!n) return;
      const path = notePath(kind, id);
      const current = await vault.fs.read(path);
      const currentText = current ? utf8Decode(current) : null;
      if (currentText !== null && currentText !== diskText.current) {
        // Sync replaced the file while we were editing: keep our text as a
        // conflict copy and show what's on disk now.
        const copyNote: Note = { ...n, body: b, tags: splitTags(tg) };
        const ourText = copyNote.problem ? b : saveNote(copyNote, new Date());
        const copy = await keepAsConflict(vault, path, utf8Encode(ourText));
        dirty.current = false;
        await load();
        Alert.alert('Note changed during sync', `It was changed on another device. Your edits were saved as ${copy}; see Sync to sort it out.`);
        return;
      }
      const updated: Note = { ...n, body: b, tags: splitTags(tg), extra: { ...n.extra } };
      if (pin) updated.extra[PINNED_KEY] = true;
      else delete updated.extra[PINNED_KEY];
      dirty.current = false;
      await vault.save(updated);
      const written = await vault.fs.read(path);
      diskText.current = written ? utf8Decode(written) : null;
      setNote(updated);
    })();
    saving.current = run;
    try {
      await run;
    } finally {
      saving.current = null;
    }
  }, [vault, kind, id, load]);

  const changed = useCallback(() => {
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
  }, [save]);

  // Save on leaving the screen and when the app goes to the background.
  useEffect(() => {
    const app = AppState.addEventListener('change', (s) => {
      if (s !== 'active') void save();
    });
    return () => {
      app.remove();
      void save();
    };
  }, [save]);

  const apply = (e: Edit) => {
    setBody(e.text);
    setSel(e.sel);
    setForcedSel(e.sel);
    changed();
  };

  const onChangeText = (next: string) => {
    // A typed newline continues a list, task or quote, like Enter on the
    // desktop. Find where it went in: at the cursor, else the first change.
    if (next.length === body.length + 1) {
      let at = sel.start;
      if (!(next[at] === '\n' && next.slice(0, at) + next.slice(at + 1) === body)) {
        at = 0;
        while (at < body.length && body[at] === next[at]) at++;
      }
      const e = next[at] === '\n' ? afterNewline(body, next, { start: at + 1, end: at + 1 }) : null;
      if (e) {
        apply(e);
        return;
      }
    }
    setForcedSel(undefined);
    setBody(next);
    changed();
  };

  const onSelectionChange = (s: Sel) => {
    setSel(s);
    setForcedSel(undefined);
  };

  // "[[" link picker.
  const linkCtx = mode === 'edit' && sel.start === sel.end ? linkContext(body, sel.start) : null;
  const suggestions = useMemo<LinkSuggestion[]>(() => {
    if (!linkCtx) return [];
    void version;
    return linkSuggestions(linkCtx.q, vault.notes().map((n) => ({ kind: n.kind, id: n.id, title: n.title })));
  }, [linkCtx?.q, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickLink = async (s: LinkSuggestion) => {
    if (!linkCtx) return;
    if (s.isNew) {
      try {
        await vault.createPage(s.title);
      } catch {
        /* exists already: link to it anyway */
      }
    }
    apply(insertLink(body, sel.start, linkCtx.start, linkMarkdown(s.kind, s.id, linkText(s))));
  };

  const addImage = async (camera: boolean) => {
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.8, base64: true };
    if (camera) {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return;
    }
    const r = camera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (r.canceled || !r.assets[0]?.base64) return;
    const a = r.assets[0];
    try {
      const path = await vault.saveAsset(a.fileName ?? '', fromBase64(a.base64!), a.mimeType);
      const alt = (a.fileName ?? '').replace(/\.[^.]+$/, '');
      apply(insertBlock(body, sel, `![${alt}](../${path})`));
    } catch (e) {
      Alert.alert("Couldn't add the image", e instanceof Error ? e.message : String(e));
    }
  };

  const onPreviewMessage = async (m: PreviewMessage) => {
    if (m.type === 'task') {
      const next = toggleTask(body, m.n);
      if (next !== null) {
        setBody(next);
        changed();
      }
    } else if (m.type === 'note') {
      await save();
      const k: Kind = m.kind === 'journal' ? 'journal' : 'page';
      if (!vault.has(k, m.id)) {
        if (k === 'journal' && isJournalId(m.id)) {
          const [y, mo, d] = m.id.split('-').map(Number);
          await vault.journalFor(new Date(y, mo - 1, d));
        } else {
          Alert.alert('Page not found', `pages/${m.id}.md doesn't exist yet. Create it?`, [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Create',
              onPress: async () => {
                try {
                  const n = await vault.createPage(titleFromId(m.id));
                  router.push({ pathname: '/note/[kind]/[id]', params: { kind: n.kind, id: n.id } });
                } catch (e) {
                  Alert.alert("Couldn't create it", e instanceof Error ? e.message : String(e));
                }
              },
            },
          ]);
          return;
        }
      }
      router.push({ pathname: '/note/[kind]/[id]', params: { kind: k, id: m.id } });
    } else if (m.type === 'tag') {
      await save();
      router.navigate({ pathname: '/', params: { q: '@' + m.tag } });
    }
  };

  const share = async (format: ShareFormat) => {
    setSharing(true);
    try {
      await save();
      if (saving.current) await saving.current; // one that was already under way
      await shareNote(vault, kind, id, format);
    } catch (e) {
      Alert.alert("Couldn't share the note", e instanceof Error ? e.message : String(e));
    }
    setSharing(false);
  };

  const chooseShare = () =>
    Alert.alert('Share as', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Markdown file', onPress: () => void share('markdown') },
      { text: 'PDF', onPress: () => void share('pdf') },
    ]);

  const confirmDelete = () =>
    Alert.alert('Delete note?', `${notePath(kind, id)} will be deleted here and, after sync, everywhere.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          dirty.current = false;
          await vault.remove(kind, id);
          router.back();
        },
      },
    ]);

  if (missing) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        <Stack.Screen options={{ title: id }} />
        <Text style={{ color: t.muted }}>This note no longer exists.</Text>
      </View>
    );
  }
  if (!note) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }

  return (
    <View style={[styles.fill, { backgroundColor: t.bg }]}>
      <Stack.Screen
        options={{
          title: note.title,
          headerRight: () => (
            <View style={styles.headerButtons}>
              <Pressable
                hitSlop={8}
                onPress={() => {
                  if (mode === 'edit') void save();
                  setMode(mode === 'edit' ? 'preview' : 'edit');
                }}
              >
                <Text style={{ color: t.accent, fontSize: 16, fontWeight: '600' }}>{mode === 'edit' ? 'Done' : 'Edit'}</Text>
              </Pressable>
              {sharing ? (
                <ActivityIndicator size={24} color={t.accent} />
              ) : (
                <Pressable hitSlop={8} onPress={chooseShare} accessibilityRole="button" accessibilityLabel="Share">
                  <SymbolView name={{ android: 'share', web: 'share', ios: 'square.and.arrow.up' }} size={24} tintColor={t.accent} />
                </Pressable>
              )}
              <Pressable hitSlop={8} onPress={confirmDelete} accessibilityRole="button" accessibilityLabel="Delete">
                <SymbolView name={{ android: 'delete', web: 'delete', ios: 'trash' }} size={24} tintColor={t.danger} />
              </Pressable>
            </View>
          ),
        }}
      />
      {note.problem && (
        <Text style={[styles.problem, { color: t.danger, borderColor: t.border }]}>
          ⚠ {note.problem}. The file is shown and saved as-is.
        </Text>
      )}
      {mode === 'edit' && !note.problem && (
        <View style={[styles.metaRow, { borderColor: t.border }]}>
          <Text style={{ color: t.muted }}>#</Text>
          <TextInput
            value={tags}
            onChangeText={(s) => {
              setTags(s);
              changed();
            }}
            placeholder="tags, comma separated"
            placeholderTextColor={t.muted}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.tagsInput, { color: t.text }]}
          />
          <Pressable
            hitSlop={8}
            onPress={() => {
              setPinned(!pinned);
              changed();
            }}
          >
            <Text style={{ fontSize: 16, opacity: pinned ? 1 : 0.35 }}>📌</Text>
          </Pressable>
        </View>
      )}
      {mode === 'preview' ? (
        <>
          {note.tags.length > 0 && (
            <Text style={[styles.tagLine, { color: t.accent }]}>{note.tags.map((x) => '#' + x).join('  ')}</Text>
          )}
          <Preview
            body={body}
            kind={kind}
            baseUrl={fs.dirUri(kindDir(kind))}
            exists={(k, i) => vault.has(k as Kind, i)}
            onMessage={(m) => void onPreviewMessage(m)}
          />
        </>
      ) : (
        <>
          <TextInput
            value={body}
            onChangeText={onChangeText}
            onSelectionChange={(e) => onSelectionChange(e.nativeEvent.selection)}
            selection={forcedSel}
            multiline
            autoFocus={body.trim() === '' || /^# .*\n*$/.test(body)}
            textAlignVertical="top"
            autoCapitalize="sentences"
            style={[styles.editor, { color: t.text }]}
            scrollEnabled
          />
          {suggestions.length > 0 && (
            <ScrollView horizontal keyboardShouldPersistTaps="always" style={[styles.suggest, { borderColor: t.border, backgroundColor: t.panel }]} contentContainerStyle={styles.suggestInner}>
              {suggestions.map((s) => (
                <Pressable key={`${s.kind}/${s.id}/${s.isNew ? 'new' : ''}`} onPress={() => void pickLink(s)} style={[styles.suggestItem, { borderColor: t.border }]}>
                  <Text style={{ color: s.isNew ? t.accent : t.text }} numberOfLines={1}>
                    {s.label}
                  </Text>
                  <Text style={{ color: t.muted, fontSize: 11 }}>{s.detail}</Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
          <View style={[styles.toolbar, { borderColor: t.border, backgroundColor: t.panel }]}>
            <Tool label="H" onPress={() => apply(cycleHeading(body, sel))} />
            <Tool label="B" bold onPress={() => apply(wrap(body, sel, '**'))} />
            <Tool label="I" italic onPress={() => apply(wrap(body, sel, '*'))} />
            <Tool label="☐" onPress={() => apply(toggleTaskLine(body, sel))} />
            <Tool label="[[" onPress={() => apply(insertAt(body, sel, '[['))} />
            <Tool
              label="🖼"
              onPress={() =>
                Alert.alert('Add image', undefined, [
                  { text: 'Photo library', onPress: () => void addImage(false) },
                  { text: 'Camera', onPress: () => void addImage(true) },
                  { text: 'Cancel', style: 'cancel' },
                ])
              }
            />
            <Tool label="📅" onPress={() => apply(insertAt(body, sel, today()))} />
            <Tool label="{}" onPress={() => apply(insertAt(body, sel, '{due:' + today() + '}'))} />
          </View>
        </>
      )}
    </View>
  );
}

function Tool({ label, onPress, bold, italic }: { label: string; onPress: () => void; bold?: boolean; italic?: boolean }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.tool, pressed && { backgroundColor: t.accentSoft }]}>
      <Text style={{ color: t.text, fontSize: 17, fontWeight: bold ? '800' : '500', fontStyle: italic ? 'italic' : 'normal' }}>{label}</Text>
    </Pressable>
  );
}

function splitTags(s: string): string[] {
  return s.split(/[,\s]+/).filter(Boolean);
}

// "my-new-page" → "My new page", whose slug is the id again.
function titleFromId(id: string): string {
  const t = id.replace(/-/g, ' ');
  const title = t.charAt(0).toUpperCase() + t.slice(1);
  return slugify(title) === id ? title : id;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headerButtons: { flexDirection: 'row', gap: 20, alignItems: 'center' },
  problem: { padding: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  tagsInput: { flex: 1, fontSize: 15, paddingVertical: 4 },
  tagLine: { paddingHorizontal: 16, paddingTop: 8, fontSize: 13 },
  editor: { flex: 1, paddingHorizontal: 16, paddingTop: 10, fontSize: 16, lineHeight: 23, fontFamily: 'monospace' },
  suggest: { flexGrow: 0, borderTopWidth: StyleSheet.hairlineWidth },
  suggestInner: { padding: 6, gap: 6 },
  suggestItem: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, maxWidth: 220 },
  toolbar: { flexDirection: 'row', justifyContent: 'space-around', borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  tool: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6, minWidth: 36, alignItems: 'center' },
});
