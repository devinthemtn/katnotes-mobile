import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterNewline, cycleHeading, insertBlock, insertLink, linkContext, toggleTaskLine, wrap, type Edit } from '../src/ui/editorOps.ts';

// Show an edit with "|" at the cursor.
const show = (e: Edit | null) => (e ? e.text.slice(0, e.sel.start) + '|' + e.text.slice(e.sel.start) : null);
const at = (s: string) => ({ text: s.replace('|', ''), sel: { start: s.indexOf('|'), end: s.indexOf('|') } });

test('heading cycles', () => {
  let e: Edit = at('a\nti|tle\nb');
  e = cycleHeading(e.text, e.sel);
  assert.equal(show(e), 'a\n# ti|tle\nb');
  e = cycleHeading(e.text, e.sel);
  e = cycleHeading(e.text, e.sel);
  assert.equal(show(e), 'a\n### ti|tle\nb');
  e = cycleHeading(e.text, e.sel);
  assert.equal(show(e), 'a\nti|tle\nb');
});

test('wrap selection or cursor', () => {
  assert.deepEqual(wrap('say hi', { start: 4, end: 6 }, '**'), { text: 'say **hi**', sel: { start: 6, end: 8 } });
  assert.equal(show(wrap('x', { start: 1, end: 1 }, '**')), 'x**|**');
});

test('task toggle uses the desktop rules', () => {
  const a = at('buy mi|lk');
  assert.equal(show(toggleTaskLine(a.text, a.sel)), '- [ ] buy mi|lk');
  const b = at('- [ ] buy mi|lk');
  assert.match(toggleTaskLine(b.text, b.sel).text, /^- \[x\] buy milk \{done:\d{4}-\d{2}-\d{2}\}$/);
});

test('enter continues lists and tasks', () => {
  const prev = '- [x] one';
  assert.equal(show(afterNewline(prev, prev + '\n', { start: 10, end: 10 })), '- [x] one\n- [ ] |');
  assert.equal(show(afterNewline('1. a', '1. a\n', { start: 5, end: 5 })), '1. a\n2. |');
  // Enter on an empty item leaves the list.
  assert.equal(show(afterNewline('- a\n- ', '- a\n- \n', { start: 7, end: 7 })), '- a\n|');
  assert.equal(afterNewline('plain', 'plain\n', { start: 6, end: 6 }), null);
  assert.equal(afterNewline('ab', 'aXb', { start: 2, end: 2 }), null);
});

test('[[ link picker', () => {
  const e = at('see [[du|');
  const ctx = linkContext(e.text, e.sel.start)!;
  assert.deepEqual(ctx, { q: 'du', start: 4 });
  assert.equal(show(insertLink(e.text, e.sel.start, ctx.start, '[Dune](../pages/dune.md)')), 'see [Dune](../pages/dune.md)|');
  assert.equal(linkContext('`[[x', 4), null);
});

test('images go on their own line', () => {
  const e = at('ab|cd');
  assert.equal(show(insertBlock(e.text, e.sel, '![](../assets/x.png)')), 'ab\n![](../assets/x.png)|\ncd');
});
