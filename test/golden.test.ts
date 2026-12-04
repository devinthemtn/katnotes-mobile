// The phone must write notes byte-for-byte as the desktop does. The files in
// test/fixtures/out were produced by the real katnotes Go code
// (test/golden/main.go) from test/fixtures/in, with the clock at
// 2026-12-03T20:15:30-07:00. Run with TZ=America/Phoenix (UTC-7, no DST);
// `npm test` sets it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isPinned, newJournal, newPage, parseNote, saveNote, slugify, type Kind } from '../src/core/note.ts';

const FIX = join(import.meta.dirname, 'fixtures');
const NOW = new Date('2026-12-03T20:15:30-07:00');

test('runs in UTC-7', () => {
  assert.equal(new Date('2026-06-01T12:00:00Z').getTimezoneOffset(), 420, 'run with TZ=America/Phoenix');
});

for (const [kind, dir] of [['page', 'pages'], ['journal', 'journal']] as [Kind, string][]) {
  for (const name of readdirSync(join(FIX, 'in', dir))) {
    if (!name.endsWith('.md')) continue;
    const id = name.slice(0, -3);
    test(`golden ${dir}/${name}`, () => {
      const input = readFileSync(join(FIX, 'in', dir, name), 'utf8');
      const want = readFileSync(join(FIX, 'out', dir, name), 'utf8');
      const meta = JSON.parse(readFileSync(join(FIX, 'out', dir, id + '.json'), 'utf8'));
      // Where the input has no created date, Go used the file's mtime: take
      // it from the expected output.
      const created = want.match(/^created: "([^"]+)"$/m)?.[1];
      const mtime = created ? new Date(created) : NOW;
      const n = parseNote(kind, id, input, mtime);
      assert.equal(n.title, meta.title, 'title');
      assert.deepEqual(n.tags, meta.tags ?? [], 'tags');
      assert.equal(isPinned(n), meta.pinned, 'pinned');
      assert.equal(!!n.problem, !!meta.problem, `problem: ${n.problem} vs ${meta.problem}`);
      assert.equal(saveNote(n, NOW), want);
    });
  }
}

test('slugify matches Go', () => {
  const cases: [string, string][] = JSON.parse(readFileSync(join(FIX, 'out', 'slugs.json'), 'utf8'));
  for (const [title, slug] of cases) assert.equal(slugify(title), slug, title);
});

test('new page matches Go Create', () => {
  const n = newPage('My New Page', ['#Work', 'ideas'], '', NOW);
  assert.equal(n.id, 'my-new-page');
  assert.equal(saveNote(n, NOW), readFileSync(join(FIX, 'out', 'created-page.md'), 'utf8'));
});

test("new journal entry matches Go Today", () => {
  const n = newJournal(NOW, NOW);
  assert.equal(n.id, '2026-12-03');
  assert.equal(saveNote(n, NOW), readFileSync(join(FIX, 'out', 'created-journal.md'), 'utf8'));
});

test('golden fixtures exist', () => {
  assert.ok(existsSync(join(FIX, 'out', 'pages', 'basic.md')));
});
