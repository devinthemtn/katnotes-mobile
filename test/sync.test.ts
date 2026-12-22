import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utf8Encode } from '../src/core/bytes.ts';
import { discardMine, keepMine, syncVault } from '../src/storage/sync.ts';
import { FakeRemote, newVault, note } from './helpers.ts';

const NOW = () => new Date('2026-12-03T20:15:30-07:00');

async function cloned() {
  const remote = new FakeRemote();
  remote.set('pages/a.md', note('A', '# A\n\nalpha\n'));
  remote.set('pages/b.md', note('B', 'bravo\n'));
  remote.set('journal/2026-11-20.md', note('"2026-11-20"', '# 2026-11-20\n'));
  remote.set('assets/pic.png', '\x89PNG fake');
  remote.set('README.md', 'not a note');
  remote.set('pages/x.md.katbak-1', 'backup');
  remote.set('pages/sub/deep.md', 'nested');
  const { v, fs, state } = await newVault();
  const r = await syncVault(v, remote, { now: NOW });
  return { remote, v, fs, state, r };
}

test('first sync downloads notes and assets only', async () => {
  const { v, fs, r, remote } = await cloned();
  assert.equal(r.downloaded, 4);
  assert.equal(r.uploaded, 0);
  assert.deepEqual([...fs.files.keys()].sort(), ['assets/pic.png', 'journal/2026-11-20.md', 'pages/a.md', 'pages/b.md']);
  assert.equal(v.notes().length, 3);
  assert.equal(v.get('page', 'a')?.title, 'A');
  assert.equal(remote.commits.length, 0);
  assert.equal(v.dirtyCount, 0);
});

test('nothing changed: no downloads, no commit', async () => {
  const { v, remote } = await cloned();
  const fetches = remote.fetches;
  const r = await syncVault(v, remote, { now: NOW });
  assert.deepEqual(r, { downloaded: 0, deleted: 0, uploaded: 0, conflicts: [] });
  assert.equal(remote.fetches, fetches);
});

test('a phone edit is uploaded as one commit', async () => {
  const { v, remote } = await cloned();
  const a = (await v.load('page', 'a'))!;
  a.body += '\nmore from the phone\n';
  await v.save(a);
  await v.createPage('New Idea', ['x']);
  assert.equal(v.dirtyCount, 2);
  const r = await syncVault(v, remote, { now: NOW });
  assert.equal(r.uploaded, 2);
  assert.equal(remote.commits.length, 1);
  assert.match(remote.commits[0].message, /^katnotes-mobile sync 2026-12-03 20:15$/);
  assert.match(remote.text('pages/a.md')!, /more from the phone/);
  assert.match(remote.text('pages/new-idea.md')!, /^---\ntitle: New Idea\ntags: \[x\]/);
  assert.equal(v.dirtyCount, 0);
  const again = await syncVault(v, remote, { now: NOW });
  assert.equal(again.uploaded + again.downloaded, 0);
});

test('a desktop edit is downloaded, a desktop delete removes the file', async () => {
  const { v, fs, remote } = await cloned();
  remote.set('pages/b.md', note('B', 'bravo edited on desktop\n'));
  remote.del('pages/a.md');
  const r = await syncVault(v, remote, { now: NOW });
  assert.equal(r.downloaded, 1);
  assert.equal(r.deleted, 1);
  assert.match(fs.text('pages/b.md')!, /edited on desktop/);
  assert.equal(fs.text('pages/a.md'), null);
  assert.equal(v.get('page', 'a'), undefined);
});

test('a phone delete is pushed', async () => {
  const { v, remote } = await cloned();
  await v.remove('page', 'b');
  const r = await syncVault(v, remote, { now: NOW });
  assert.equal(r.uploaded, 1);
  assert.equal(remote.text('pages/b.md'), null);
  assert.equal(v.state.files['pages/b.md'], undefined);
});

test('deleted on the phone but edited on the desktop: the desktop version comes back', async () => {
  const { v, fs, remote } = await cloned();
  await v.remove('page', 'b');
  remote.set('pages/b.md', note('B', 'desktop kept working\n'));
  await syncVault(v, remote, { now: NOW });
  assert.match(fs.text('pages/b.md')!, /desktop kept working/);
  assert.match(remote.text('pages/b.md')!, /desktop kept working/);
});

test('both edited: remote wins in place, phone version kept as a conflict page', async () => {
  const { v, fs, remote } = await cloned();
  const a = (await v.load('page', 'a'))!;
  a.body = '# A\n\nphone text\n';
  await v.save(a);
  remote.set('pages/a.md', note('A', '# A\n\ndesktop text\n'));
  const r = await syncVault(v, remote, { now: NOW });
  assert.deepEqual(r.conflicts, ['pages/a-conflict-20261203-201530.md']);
  assert.match(fs.text('pages/a.md')!, /desktop text/);
  const copy = remote.text('pages/a-conflict-20261203-201530.md')!;
  assert.match(copy, /^---\ntitle: A \(conflict 20261203-201530\)\n/);
  assert.match(copy, /phone text/);
  assert.equal(v.state.conflicts.length, 1);

  // "Use phone version": the original gets the phone's body back, the copy goes.
  await keepMine(v, 0);
  await syncVault(v, remote, { now: NOW });
  assert.match(remote.text('pages/a.md')!, /phone text/);
  assert.match(remote.text('pages/a.md')!, /^---\ntitle: A\n/);
  assert.equal(remote.text('pages/a-conflict-20261203-201530.md'), null);
  assert.equal(v.state.conflicts.length, 0);
});

test('conflict on a journal entry: the copy is a page, "discard" deletes it', async () => {
  const { v, remote } = await cloned();
  const j = (await v.load('journal', '2026-11-20'))!;
  j.body += 'phone\n';
  await v.save(j);
  remote.set('journal/2026-11-20.md', note('"2026-11-20"', 'desktop\n'));
  const r = await syncVault(v, remote, { now: NOW });
  assert.deepEqual(r.conflicts, ['pages/journal-2026-11-20-conflict-20261203-201530.md']);
  await discardMine(v, 0);
  await syncVault(v, remote, { now: NOW });
  assert.equal(remote.text('pages/journal-2026-11-20-conflict-20261203-201530.md'), null);
  assert.match(remote.text('journal/2026-11-20.md')!, /desktop/);
});

test('same change on both sides is not a conflict', async () => {
  const { v, fs, remote } = await cloned();
  const same = note('B', 'identical\n');
  await v.writeFile('pages/b.md', utf8Encode(same));
  remote.set('pages/b.md', same);
  const r = await syncVault(v, remote, { now: NOW });
  assert.deepEqual(r.conflicts, []);
  assert.equal(r.uploaded, 0);
  assert.equal(fs.text('pages/b.md'), same);
  assert.equal(v.dirtyCount, 0);
});

test('the remote moving during the commit retries the sync', async () => {
  const { v, remote } = await cloned();
  const a = (await v.load('page', 'a'))!;
  a.body += 'phone\n';
  await v.save(a);
  remote.beforeCommit = () => remote.set('pages/c.md', note('C', 'desktop pushed meanwhile\n'));
  const r = await syncVault(v, remote, { now: NOW });
  assert.equal(r.uploaded, 1);
  assert.equal(v.get('page', 'c')?.title, 'C');
  assert.match(remote.text('pages/a.md')!, /phone/);
});

test('sync state survives a restart', async () => {
  const { remote, fs, state } = await cloned();
  const { v } = await newVault(fs, state);
  assert.equal(v.notes().length, 3);
  const r = await syncVault(v, remote, { now: NOW });
  assert.equal(r.downloaded, 0);
});

test('assets: slugified names, -2 on clash, same bytes reused', async () => {
  const { v } = await newVault();
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const png2 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]);
  assert.equal(await v.saveAsset('My Photo.PNG', png), 'assets/my-photo.png');
  assert.equal(await v.saveAsset('other.png', png), 'assets/my-photo.png');
  assert.equal(await v.saveAsset('My Photo.png', png2), 'assets/my-photo-2.png');
  assert.match(await v.saveAsset('', Uint8Array.from([0xff, 0xd8, 0xff, 0])), /^assets\/pasted-\d{8}-\d{6}\.jpg$/);
  await assert.rejects(v.saveAsset('notes.txt', png), /not supported/);
});

for (const id of ['github:other/repo@main', 'onedrive:f1', 'googledrive:f1']) {
  test(`switching to ${id}: nothing is deleted, same files settle, others conflict or go up`, async () => {
    const { v, fs, remote } = await cloned();
    const next = new FakeRemote(id);
    next.files.set('pages/a.md', remote.files.get('pages/a.md')!); // same
    next.set('pages/b.md', note('B', 'another bravo\n')); // different
    next.set('pages/z.md', note('Z', 'only there\n'));
    const r = await syncVault(v, next, { now: NOW });
    assert.equal(r.deleted, 0);
    assert.deepEqual(r.conflicts, ['pages/b-conflict-20261203-201530.md']);
    assert.match(fs.text('pages/b.md')!, /another bravo/);
    assert.match(next.text('pages/b-conflict-20261203-201530.md')!, /bravo/);
    assert.ok(next.text('journal/2026-11-20.md') && next.text('assets/pic.png'));
    assert.ok(fs.text('pages/z.md'));
    assert.equal(v.state.remote, id);
    const again = await syncVault(v, next, { now: NOW });
    assert.deepEqual(again, { downloaded: 0, deleted: 0, uploaded: 0, conflicts: [] });
  });
}

test('switching remotes forgets a pending delete instead of repeating it there', async () => {
  const { v, remote } = await cloned();
  await v.remove('page', 'a');
  const next = new FakeRemote('onedrive:f1');
  next.files.set('pages/a.md', remote.files.get('pages/a.md')!);
  await syncVault(v, next, { now: NOW });
  assert.ok(next.text('pages/a.md'));
  assert.equal(v.get('page', 'a')?.title, 'A');
});

test('state from before remotes had ids: kept for GitHub, not for another service', async () => {
  const one = await cloned();
  delete one.v.state.remote;
  one.remote.del('pages/a.md');
  assert.equal((await syncVault(one.v, one.remote, { now: NOW })).deleted, 1);

  const two = await cloned();
  delete two.v.state.remote;
  const drive = new FakeRemote('googledrive:f1');
  const r = await syncVault(two.v, drive, { now: NOW });
  assert.equal(r.deleted, 0);
  assert.equal(r.uploaded, 4);
});

test('an upload that stops halfway keeps what went up, with no false conflict', async () => {
  const { v } = await newVault();
  const remote = new FakeRemote('onedrive:f1');
  await v.createPage('One');
  await v.createPage('Two');
  await v.createPage('Three');
  remote.failAfter = 1;
  await assert.rejects(syncVault(v, remote, { now: NOW }), /connection lost/);
  assert.equal(v.dirtyCount, 2);
  const one = (await v.load('page', 'one'))!; // already up; edit it before the next try
  one.body += 'more\n';
  await v.save(one);
  remote.failAfter = 99;
  const r = await syncVault(v, remote, { now: NOW });
  assert.deepEqual(r.conflicts, []);
  assert.equal(r.uploaded, 3);
  assert.match(remote.text('pages/one.md')!, /more/);
});

test('a remote that lost every note stops the sync instead of emptying the phone', async () => {
  const remote = new FakeRemote();
  for (const p of ['a', 'b', 'c', 'd', 'e']) remote.set(`pages/${p}.md`, note(p, 'x\n'));
  const { v } = await newVault();
  await syncVault(v, remote, { now: NOW });
  remote.files.clear();
  await assert.rejects(syncVault(v, remote, { now: NOW }), /no notes any more/);
  assert.equal(v.notes().length, 5);
});
