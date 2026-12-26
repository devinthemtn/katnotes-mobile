// Where to sync: the desktop's GitHub repo or a cloud drive. Also the journal
// options that match the desktop's config.toml.
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { goFormatDate } from '@/core/note';
import { GitHubBackend, parseRepo } from '@/storage/github';
import type { Settings } from '@/storage/settings';
import { CloudSection } from '@/ui/CloudSection';
import { useTheme } from '@/ui/theme';
import { useVault } from '@/ui/VaultContext';

type Service = 'github' | 'onedrive' | 'googledrive';
const SERVICES: { id: Service; label: string }[] = [
  { id: 'github', label: 'GitHub' },
  { id: 'onedrive', label: 'OneDrive' },
  { id: 'googledrive', label: 'Google Drive' },
];

const TOKEN_HELP = 'https://github.com/settings/personal-access-tokens/new';

export default function SettingsScreen() {
  'use no memo';
  // The vault is mutated in place, so React Compiler would cache reads from it
  // forever (it drops the `version` dependency). Re-render normally instead.
  const t = useTheme();
  const { settings, hasToken, updateSettings, resetLocal, vault, sync } = useVault();
  const g = settings.github;
  const [service, setService] = useState<Service>(settings.backend === 'none' ? 'github' : settings.backend);
  const [repo, setRepo] = useState(g.owner && g.repo ? `${g.owner}/${g.repo}` : '');
  const [branch, setBranch] = useState(g.branch || 'main');
  const [token, setToken] = useState('');
  const [dateFormat, setDateFormat] = useState(settings.journal.dateFormat);
  const [template, setTemplate] = useState(settings.journal.template);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const active = SERVICES.find((s) => s.id === settings.backend);

  // What the form changes: always the journal, and GitHub when it is shown.
  const build = (): Partial<Settings> | null => {
    const journal = { dateFormat: dateFormat.trim() || '2006-01-02', template };
    if (service !== 'github') return { journal };
    const r = parseRepo(repo);
    if (repo.trim() && !r) {
      setResult({ ok: false, msg: 'Repository should look like owner/name.' });
      return null;
    }
    return {
      backend: r ? 'github' : settings.backend === 'github' ? 'none' : settings.backend,
      github: { owner: r?.owner ?? '', repo: r?.repo ?? '', branch: branch.trim() || 'main' },
      journal,
    };
  };

  const saveAll = () => {
    const s = build();
    if (!s) return;
    if (s.backend !== 'github' || !active || active.id === 'github') {
      void save(s);
      return;
    }
    Alert.alert(`Sync with GitHub instead of ${active.label}?`, 'The notes on this phone are merged with the ones in the repository.', [
      { text: `Keep ${active.label}`, onPress: () => void save({ ...s, backend: active.id }) },
      { text: 'Use GitHub', onPress: () => void save(s) },
    ]);
  };

  const save = async (s: Partial<Settings>) => {
    if (s.backend === 'github' && !token && !hasToken) {
      setResult({ ok: false, msg: 'Add a token to sync with GitHub.' });
      return;
    }
    if (s.backend === 'github' && s.github && token) {
      setChecking(true);
      try {
        const info = await new GitHubBackend({ ...s.github, token }).check();
        if (!info.canPush) {
          setResult({ ok: false, msg: 'The token can read the repo but not write to it (needs Contents: read and write).' });
          return;
        }
      } catch (e) {
        setResult({ ok: false, msg: e instanceof Error ? e.message : String(e) });
        return;
      } finally {
        setChecking(false);
      }
    }
    await updateSettings(s, token || undefined);
    setToken('');
    setResult({ ok: true, msg: 'Saved.' });
    router.back();
  };

  const confirmReset = () => {
    const dirty = vault.dirtyCount;
    Alert.alert(
      'Reset local copy?',
      `Deletes every note on this phone and downloads them again.${dirty ? ` ${dirty} unsynced change${dirty > 1 ? 's' : ''} will be lost.` : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            await resetLocal();
            router.back();
            setTimeout(() => void sync(), 500);
          },
        },
      ],
    );
  };

  const input = [styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.panel }];
  let datePreview = '';
  try {
    datePreview = goFormatDate(new Date(), dateFormat || '2006-01-02');
  } catch {
    datePreview = '?';
  }

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={[styles.section, { color: t.text }]}>Sync</Text>
      <View style={styles.tabs}>
        {SERVICES.map((s) => (
          <Pressable
            key={s.id}
            onPress={() => setService(s.id)}
            accessibilityRole="tab"
            accessibilityState={{ selected: service === s.id }}
            style={[styles.tab, { borderColor: service === s.id ? t.accent : t.border, backgroundColor: t.panel }]}
          >
            <Text style={{ color: service === s.id ? t.accent : t.muted, fontWeight: '600' }}>{s.label}</Text>
            {settings.backend === s.id && <Text style={{ color: t.muted, fontSize: 11 }}>in use</Text>}
          </Pressable>
        ))}
      </View>
      {service !== 'github' && <CloudSection key={service} kind={service} />}
      {service === 'github' && (
        <>
          <Text style={{ color: t.muted }}>
            The repo your desktop pushes ~/KatNotes to with `katnotes sync`. The phone keeps a full copy and commits its changes there.
          </Text>
          <Label text="Repository" />
          <TextInput value={repo} onChangeText={setRepo} placeholder="owner/katnotes-notes" placeholderTextColor={t.muted} autoCapitalize="none" autoCorrect={false} style={input} />
          <Label text="Branch" />
          <TextInput value={branch} onChangeText={setBranch} placeholder="main" placeholderTextColor={t.muted} autoCapitalize="none" autoCorrect={false} style={input} />
          <Label text={hasToken ? 'Token (saved; type to replace)' : 'Token'} />
          <TextInput value={token} onChangeText={setToken} placeholder="github_pat_…" placeholderTextColor={t.muted} autoCapitalize="none" autoCorrect={false} secureTextEntry style={input} />
          <Pressable onPress={() => void Linking.openURL(TOKEN_HELP)}>
            <Text style={{ color: t.accent }}>
              Create a fine-grained token: only this repository, permission Contents → Read and write.
            </Text>
          </Pressable>
        </>
      )}

      <Text style={[styles.section, { color: t.text }]}>Journal</Text>
      <Text style={{ color: t.muted }}>Match date_format and journal_template from the desktop&apos;s config.toml.</Text>
      <Label text={`Date format (Go layout) · today: ${datePreview}`} />
      <TextInput value={dateFormat} onChangeText={setDateFormat} placeholder="2006-01-02" placeholderTextColor={t.muted} autoCapitalize="none" autoCorrect={false} style={input} />
      <Label text="New entry template ({{.Date}}, {{.Weekday}}, {{.Time}})" />
      <TextInput value={template} onChangeText={setTemplate} multiline placeholder={'# {{.Date}}\n\n'} placeholderTextColor={t.muted} style={[...input, { minHeight: 80, textAlignVertical: 'top' }]} />

      {result && <Text style={{ color: result.ok ? t.accent : t.danger, marginTop: 12 }}>{result.msg}</Text>}
      <Pressable onPress={saveAll} disabled={checking} style={[styles.primary, { backgroundColor: t.accent }]}>
        {checking ? <ActivityIndicator color={t.accentText} /> : <Text style={{ color: t.accentText, fontWeight: '600', fontSize: 16 }}>Save</Text>}
      </Pressable>

      <Text style={[styles.section, { color: t.text }]}>Local copy</Text>
      <Text style={{ color: t.muted }}>
        {vault.notes().length} notes on this phone, {vault.dirtyCount} unsynced change{vault.dirtyCount === 1 ? '' : 's'}.
      </Text>
      <Pressable onPress={confirmReset} style={[styles.danger, { borderColor: t.danger }]}>
        <Text style={{ color: t.danger, fontWeight: '600' }}>Reset local copy</Text>
      </Pressable>
    </ScrollView>
  );
}

function Label({ text }: { text: string }) {
  const t = useTheme();
  return <Text style={[styles.label, { color: t.muted }]}>{text}</Text>;
}

const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 48, gap: 4 },
  section: { fontSize: 18, fontWeight: '700', marginTop: 20, marginBottom: 4 },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  tab: { flex: 1, borderWidth: 1, borderRadius: 8, paddingVertical: 8, alignItems: 'center' },
  label: { marginTop: 10, fontSize: 13 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16 },
  primary: { marginTop: 16, borderRadius: 8, paddingVertical: 12, alignItems: 'center' },
  danger: { marginTop: 10, borderWidth: 1, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
});
