import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { fromBase64, gitBlobSha, sha1Hex, toBase64, utf8Decode, utf8Encode } from '../src/core/bytes.ts';

test('utf8 round trip matches Buffer', () => {
  for (const s of ['', 'hello', 'Café ☕ 日本語 𝄞 emoji 🐱', '\r\n\t\u0000']) {
    assert.deepEqual(Buffer.from(utf8Encode(s)), Buffer.from(s, 'utf8'));
    assert.equal(utf8Decode(Buffer.from(s, 'utf8')), s);
  }
});

test('base64 matches Buffer, and ignores GitHub line wrapping', () => {
  for (const n of [0, 1, 2, 3, 4, 100, 10000]) {
    const b = new Uint8Array(randomBytes(n));
    const want = Buffer.from(b).toString('base64');
    assert.equal(toBase64(b), want);
    const wrapped = want.replace(/(.{60})/g, '$1\n');
    assert.deepEqual(Buffer.from(fromBase64(wrapped)), Buffer.from(b));
  }
});

test('sha1 and git blob sha match node:crypto', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 100000]) {
    const b = new Uint8Array(randomBytes(n));
    assert.equal(sha1Hex(b), createHash('sha1').update(b).digest('hex'));
  }
  // `git hash-object` of "hello\n"
  assert.equal(gitBlobSha(utf8Encode('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});
