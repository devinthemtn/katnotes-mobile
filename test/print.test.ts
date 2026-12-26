import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utf8Encode } from '../src/core/bytes.ts';
import { embedImages, printPage } from '../src/render/print.ts';
import { renderBody } from '../src/render/render.ts';

const none = async () => null;
const page = (n: Partial<{ title: string; tags: string[]; body: string }>, read = none as (p: string) => Promise<Uint8Array | null>) =>
  printPage({ kind: 'page', title: 'T', tags: [], body: '', ...n }, read);

test('the title goes on top, once, and is escaped', async () => {
  assert.match(await page({ title: 'A <b> & "c"', body: 'text' }), /<body><h1>A &lt;b&gt; &amp; &quot;c&quot;<\/h1>/);
  const same = await page({ title: 'Plan', body: '# Plan\n\ntext' });
  assert.equal(same.match(/<h1/g)!.length, 1);
  assert.match(await page({ title: 'Plan', body: '# Other' }), /<h1>Plan<\/h1>/);
});

test('tags, tasks and links come along', async () => {
  const html = await page({ tags: ['x', '<y>'], body: '- [x] done\n\n[gone](../pages/gone.md)' });
  assert.match(html, /#x&ensp;#&lt;y&gt;/);
  assert.match(html, /class="task" data-task="0" checked/);
  assert.doesNotMatch(html, /note-link missing"/);
  assert.match(html, /@page \{ margin/);
});

test('pictures from assets/ are embedded, each read once', async () => {
  const asked: string[] = [];
  const read = async (p: string) => {
    asked.push(p);
    return p === 'assets/my cat.png' || p === "assets/it's & b.jpg" ? utf8Encode('hi') : null;
  };
  const html = await embedImages(
    renderBody("![cat](<../assets/my cat.png>)\n\n![](../assets/my%20cat.png)\n\n![b](<../assets/it's & b.jpg>)\n\n![lost > one](../assets/lost.png)", 'page', () => true),
    read,
  );
  assert.equal(html.match(/<img src="data:image\/png;base64,aGk=">/g)!.length, 2);
  assert.match(html, /data:image\/jpeg;base64,aGk=/);
  assert.match(html, /<p>lost &gt; one<\/p>/);
  assert.deepEqual(asked, ['assets/my cat.png', "assets/it's & b.jpg", 'assets/lost.png']);
});

test('web pictures stay, paths outside assets/ are never read', async () => {
  const read = async () => assert.fail('read');
  const web = '<img src="https://example.com/a.png" alt="a">';
  assert.equal(await embedImages(web, read), web);
  for (const src of ['../../settings.json', '../assets/..%2F..%2Fsettings.png', 'file:///data/x.png', '../assets/%zz.png']) {
    assert.equal(await embedImages(`<img src="${src}" alt="x">`, read), 'x');
  }
});

test('nothing in the page can run', async () => {
  const html = await page({ body: '<script>alert(1)</script>' });
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /script-src|nonce/);
});
