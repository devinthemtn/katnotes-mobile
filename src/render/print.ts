// A note as a page for the PDF printer: the preview's look, always in light
// colours, with its pictures inside the page. The printer loads the HTML
// without a base folder, so "../assets/x.png" would find nothing.
import { toBase64 } from '../core/bytes.ts';
import { titleFromBody } from '../core/note.ts';
import { css, LIGHT, renderBody } from './render.ts';

const TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

const PRINT_CSS = `
@page { margin: 18mm 16mm; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { padding: 0; font-size: 11pt; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
table { display: table; }
th, td { overflow-wrap: break-word; }
img { max-height: 14cm; }
tr, img, .callout { break-inside: avoid; }
h1, h2, h3, h4 { break-after: avoid; }
.print-tags { color: var(--accent); font-size: .85em; margin: 0 0 1em; }
`;

const escapeHTML = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[1] ?? m[2]) : null;
};

// Put the pictures from assets/ into the HTML itself. One that can't be read
// leaves its description. Pictures from the web stay links.
export async function embedImages(html: string, read: (path: string) => Promise<Uint8Array | null>): Promise<string> {
  const out: string[] = [];
  const loaded = new Map<string, string | null>();
  let last = 0;
  for (const m of html.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const src = attr(m[0], 'src') ?? '';
    if (/^(https?|data):/i.test(src)) continue;
    out.push(html.slice(last, m.index));
    last = m.index + m[0].length;
    const path = assetPath(src);
    if (path && !loaded.has(path)) {
      const type = TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
      const data = type ? await read(path) : null;
      loaded.set(path, data && `data:${type};base64,${toBase64(data)}`);
    }
    const uri = path && loaded.get(path);
    const alt = attr(m[0], 'alt') ?? '';
    // alt is escaped already, being an attribute; a raw one may hold "<".
    out.push(uri ? `<img src="${uri}">` : alt.replace(/</g, '&lt;'));
  }
  out.push(html.slice(last));
  return out.join('');
}

function assetPath(src: string): string | null {
  const m = src.replace(/&amp;/g, '&').replace(/&#39;/g, "'").match(/^\.\.\/assets\/([^/?#]+)$/);
  if (!m) return null;
  try {
    const name = decodeURIComponent(m[1]);
    return name.includes('/') || name.startsWith('.') ? null : `assets/${name}`;
  } catch {
    return null;
  }
}

export async function printPage(
  note: { kind: string; title: string; tags: string[]; body: string },
  read: (path: string) => Promise<Uint8Array | null>,
): Promise<string> {
  // Who gets the PDF can't follow links to notes, so none is shown as missing.
  const body = await embedImages(renderBody(note.body, note.kind, () => true), read);
  const title = titleFromBody(note.body) === note.title ? '' : `<h1>${escapeHTML(note.title)}</h1>`;
  const tags = note.tags.length ? `<p class="print-tags">${note.tags.map((t) => '#' + escapeHTML(t)).join('&ensp;')}</p>` : '';
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'">
<title>${escapeHTML(note.title)}</title>
<style>${css(LIGHT, false)}${PRINT_CSS}</style>
</head><body>${title}${tags}<div id="content">${body}</div></body></html>`;
}
