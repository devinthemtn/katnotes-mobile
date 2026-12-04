import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewPage, renderBody } from '../src/render/render.ts';

const exists = (kind: string, id: string) => kind === 'page' && id === 'dune';

test('preview renders katnotes markdown like the desktop', () => {
  const html = renderBody(
    [
      '- [ ] buy milk {due:2000-01-01 pri:high}',
      '- [x] done',
      '',
      'See [Dune](../pages/dune.md) and [Gone](../pages/gone.md), ask @spencer.',
      '',
      '> [!WARNING]',
      '> careful',
      '',
      'This is {{important}}.',
      '',
      '![pic](../assets/pic.png)',
    ].join('\n'),
    'page',
    exists,
  );
  assert.match(html, /<input type="checkbox" class="task" data-task="0">/);
  assert.match(html, /<input type="checkbox" class="task" data-task="1" checked>/);
  assert.match(html, /meta-chip meta-due[^"]* overdue/);
  assert.match(html, /<a class="note-link" data-kind="page" data-id="dune"/);
  assert.match(html, /<a class="note-link missing" data-kind="page" data-id="gone"/);
  assert.match(html, /<span class="at-tag" data-at="spencer">@spencer<\/span>/);
  assert.match(html, /<div class="callout callout-warning">/);
  assert.match(html, /<mark class="hl">\{\{important\}\}<\/mark>/);
  assert.match(html, /<img src="\.\.\/assets\/pic\.png" alt="pic">/);
});

test('journal links resolve from journal/', () => {
  const html = renderBody('[day](2026-11-19.md)', 'journal', () => true);
  assert.match(html, /data-kind="journal" data-id="2026-11-19"/);
});

test('the page only runs its own script', () => {
  const page = previewPage('<script>alert(1)</script>', false, 'abc123');
  assert.match(page, /script-src 'nonce-abc123'/);
  assert.match(page, /<script nonce="abc123">/);
});
