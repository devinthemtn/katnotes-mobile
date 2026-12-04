import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { slugify } from '@/core/note';
import { useTheme } from './theme';

export function NewPageDialog({
  visible,
  onClose,
  onCreate,
}: {
  visible: boolean;
  onClose: () => void;
  onCreate: (title: string, tags: string[]) => Promise<void>;
}) {
  const t = useTheme();
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [error, setError] = useState('');

  const submit = async () => {
    try {
      await onCreate(title, tags.split(/[,\s]+/).filter(Boolean));
      setTitle('');
      setTags('');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const input = [styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }];
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={[styles.card, { backgroundColor: t.panel, borderColor: t.border }]} onPress={() => {}}>
          <Text style={[styles.heading, { color: t.text }]}>New page</Text>
          <TextInput value={title} onChangeText={setTitle} placeholder="Title" placeholderTextColor={t.muted} style={input} autoFocus onSubmitEditing={submit} />
          {!!title.trim() && <Text style={{ color: t.muted, fontSize: 12 }}>pages/{slugify(title)}.md</Text>}
          <TextInput value={tags} onChangeText={setTags} placeholder="Tags (optional)" placeholderTextColor={t.muted} style={input} autoCapitalize="none" onSubmitEditing={submit} />
          {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
          <View style={styles.buttons}>
            <Pressable onPress={onClose} style={styles.button}>
              <Text style={{ color: t.muted, fontSize: 16 }}>Cancel</Text>
            </Pressable>
            <Pressable onPress={submit} disabled={!title.trim()} style={styles.button}>
              <Text style={{ color: title.trim() ? t.accent : t.muted, fontSize: 16, fontWeight: '600' }}>Create</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 24 },
  card: { borderRadius: 12, borderWidth: 1, padding: 16, gap: 10 },
  heading: { fontSize: 18, fontWeight: '600' },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16 },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 20, marginTop: 4 },
  button: { paddingVertical: 6 },
});
