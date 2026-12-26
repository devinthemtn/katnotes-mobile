// Hand a note to another app through Android's share sheet, as the Markdown
// file itself or as a PDF.
import { Directory, File, Paths } from 'expo-file-system';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { notePath, type Kind } from '../core/note.ts';
import { printPage } from '../render/print.ts';
import type { Vault } from '../storage/vault.ts';

export type ShareFormat = 'markdown' | 'pdf';

const KEEP_MS = 24 * 60 * 60 * 1000;

// Shared files are copies: the other app may still be reading one when a sync
// changes the note. Old ones are removed the next time something is shared.
function shareFile(name: string): File {
  const dir = new Directory(Paths.cache, 'share');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  for (const f of dir.list()) {
    if (f instanceof File && Date.now() - (f.modificationTime ?? 0) > KEEP_MS) f.delete();
  }
  return new File(dir, name);
}

export async function shareNote(vault: Vault, kind: Kind, id: string, format: ShareFormat): Promise<void> {
  const data = await vault.fs.read(notePath(kind, id));
  const note = await vault.load(kind, id);
  if (!data || !note) throw new Error('This note no longer exists.');
  if (format === 'markdown') {
    const f = shareFile(`${id}.md`);
    f.create({ overwrite: true });
    await f.write(data);
    await Sharing.shareAsync(f.uri, { mimeType: 'text/markdown', dialogTitle: note.title });
    return;
  }
  const { uri } = await Print.printToFileAsync({ html: await printPage(note, (p) => vault.fs.read(p)) });
  const f = shareFile(`${id}.pdf`);
  await new File(uri).move(f, { overwrite: true });
  await Sharing.shareAsync(f.uri, { mimeType: 'application/pdf', dialogTitle: note.title });
}
