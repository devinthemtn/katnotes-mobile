// Note preview: the same marked setup and decorations as the desktop GUI
// (App.svelte's `preview`), producing a full HTML page for a WebView.
//
// The desktop sanitizes with DOMPurify. Here the page instead carries a
// Content-Security-Policy that only lets our own nonce'd script run, so a
// <script> or onclick= in a note's HTML does nothing.
import { Marked } from 'marked';
import { decorateAtTags } from '../katnotes/attags.ts';
import { calloutCSS, calloutExtension } from '../katnotes/callouts.ts';
import { highlightExtension } from '../katnotes/highlight.ts';
import { decorateLinks } from '../katnotes/links.ts';
import { checkboxHTML, decorateTasks } from '../katnotes/tasks.ts';

const md = new Marked({ gfm: true, breaks: false }, { renderer: { checkbox: checkboxHTML } }, highlightExtension, calloutExtension);

// The body HTML for a note: Markdown, then tasks, note links and @tags.
export function renderBody(body: string, kind: string, exists: (kind: string, id: string) => boolean): string {
  const html = md.parse(body, { async: false }) as string;
  return decorateAtTags(decorateLinks(decorateTasks(html), kind, exists));
}

// Messages the page posts back (see SCRIPT).
export type PreviewMessage =
  | { type: 'task'; n: number }
  | { type: 'note'; kind: string; id: string }
  | { type: 'url'; href: string }
  | { type: 'tag'; tag: string }
  | { type: 'scroll'; y: number };

const SCRIPT = `
(function () {
  var post = function (m) { window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    var box = t.closest('input.task');
    if (box) { e.preventDefault(); post({ type: 'task', n: Number(box.getAttribute('data-task')) }); return; }
    var tag = t.closest('.at-tag');
    if (tag) { e.preventDefault(); post({ type: 'tag', tag: tag.getAttribute('data-at') }); return; }
    var a = t.closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.classList.contains('note-link')) post({ type: 'note', kind: a.getAttribute('data-kind'), id: a.getAttribute('data-id') });
    else if (/^(https?:|mailto:)/i.test(a.getAttribute('href') || '')) post({ type: 'url', href: a.getAttribute('href') });
    else if ((a.getAttribute('href') || '').charAt(0) === '#') {
      var el = document.getElementById(decodeURIComponent(a.getAttribute('href').slice(1)));
      if (el) el.scrollIntoView();
    }
  }, true);
  // Replace the content without reloading, keeping the scroll position.
  window.__setBody = function (html) {
    var y = window.scrollY;
    document.getElementById('content').innerHTML = html;
    window.scrollTo(0, y);
  };
})();
`;

export type Palette = {
  bg: string;
  text: string;
  muted: string;
  border: string;
  panel: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  danger: string;
  warning: string;
  highlight: string;
  highlightBg: string;
  codeBg: string;
};

export const LIGHT: Palette = {
  bg: '#ffffff', text: '#1f2328', muted: '#6e7781', border: '#d0d7de', panel: '#ffffff',
  accent: '#0969da', accentSoft: '#ddf4ff', accentText: '#ffffff', danger: '#cf222e', warning: '#9a6700',
  highlight: '#1f2328', highlightBg: '#fff8c5', codeBg: '#f6f8fa',
};

export const DARK: Palette = {
  bg: '#0d1117', text: '#e6edf3', muted: '#8d96a0', border: '#30363d', panel: '#161b22',
  accent: '#4493f8', accentSoft: '#1f2a3a', accentText: '#0d1117', danger: '#f85149', warning: '#d29922',
  highlight: '#e6edf3', highlightBg: '#5c4a00', codeBg: '#161b22',
};

export function css(p: Palette, dark: boolean): string {
  return `
:root { --bg:${p.bg}; --text:${p.text}; --muted:${p.muted}; --border:${p.border}; --panel:${p.panel};
  --accent:${p.accent}; --accent-soft:${p.accentSoft}; --accent-text:${p.accentText}; --danger:${p.danger};
  --warning:${p.warning}; --highlight:${p.highlight}; --highlight-bg:${p.highlightBg}; --code-bg:${p.codeBg}; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; padding: 12px 16px 48px; background: var(--bg); color: var(--text);
  font: 16px/1.55 system-ui, -apple-system, Roboto, sans-serif; word-wrap: break-word; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.1em 0 .5em; }
h1 { font-size: 1.6em; } h2 { font-size: 1.35em; } h3 { font-size: 1.15em; }
#content > :first-child { margin-top: 0; }
a { color: var(--accent); }
img { max-width: 100%; height: auto; border-radius: 4px; }
code { background: var(--code-bg); border-radius: 4px; padding: 0 4px; font-family: ui-monospace, monospace; font-size: .9em; }
pre { background: var(--code-bg); border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; overflow-x: auto; }
pre code { padding: 0; background: none; }
blockquote { margin: 1em 0; padding: 0 12px; border-left: 4px solid var(--border); color: var(--muted); }
table { border-collapse: collapse; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--border); padding: 4px 8px; }
hr { border: none; border-top: 1px solid var(--border); }
ul, ol { padding-left: 1.6em; }
.callout { border-left: 4px solid var(--callout-color, var(--accent)); background: color-mix(in srgb, var(--callout-color, var(--accent)) 9%, transparent); border-radius: 0 6px 6px 0; margin: 1em 0; padding: 8px 14px; }
.callout > :first-child { margin-top: 0; }
.callout > :last-child { margin-bottom: 0; }
.callout-title { color: var(--callout-color, var(--accent)); font-weight: 600; display: flex; gap: 6px; align-items: baseline; }
.callout-icon { font-style: normal; }
${calloutCSS(dark)}
mark.hl { background: var(--highlight-bg); color: var(--highlight); padding: 0 2px; border-radius: 3px; }
.at-tag { background: var(--accent-soft); color: var(--accent); border-radius: 4px; padding: 0 3px; white-space: nowrap; }
input.task { appearance: none; -webkit-appearance: none; width: 20px; height: 20px; margin: 0 8px 0 0; padding: 0;
  border: 1.5px solid var(--muted); border-radius: 5px; background: var(--panel); vertical-align: -4px; position: relative; }
input.task:checked { background: var(--accent); border-color: var(--accent); }
input.task:checked::after { content: ""; position: absolute; left: 6px; top: 2px; width: 5px; height: 10px;
  border: solid var(--accent-text); border-width: 0 2px 2px 0; transform: rotate(45deg); }
li:has(> input.task) { list-style: none; margin-left: -1.4em; }
li:has(> input.task:checked) { color: var(--muted); text-decoration: line-through; }
a.note-link { color: var(--accent); text-decoration: none; border-bottom: 1px solid var(--accent-soft); }
a.note-link.missing { color: var(--muted); border-bottom: 1px dashed var(--muted); }
.task-meta { display: inline-flex; flex-wrap: wrap; gap: 4px; margin-left: 6px; vertical-align: 1px; text-decoration: none; }
.meta-chip { font-size: .75em; line-height: 1.5; padding: 0 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; }
.meta-chip.overdue { color: var(--danger); border-color: var(--danger); }
.meta-chip.due-today { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.meta-chip.pri-high { color: var(--danger); border-color: var(--danger); font-weight: 600; }
.meta-chip.pri-med { color: var(--warning); border-color: var(--warning); }
.meta-chip.not-started { font-style: italic; }
`;
}

// A complete preview page. Images like "../assets/x.png" load from the
// local mirror because the WebView's base URL is the note's folder.
export function previewPage(bodyHtml: string, dark: boolean, nonce: string): string {
  const p = dark ? DARK : LIGHT;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data: https: http:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>${css(p, dark)}</style>
</head><body><div id="content">${bodyHtml}</div>
<script nonce="${nonce}">${SCRIPT}</script>
</body></html>`;
}
