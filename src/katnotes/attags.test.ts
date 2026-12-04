import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decorateAtTags } from './attags.ts';

const chip = (t: string) => `<span class="at-tag" data-at="${t}">@${t}</span>`;

test('@tags in text become chips', () => {
  assert.equal(decorateAtTags('<p>@home call mum</p>'), `<p>${chip('home')} call mum</p>`);
  assert.equal(decorateAtTags('<li>buy milk @errands/shop, then @alice.</li>'), `<li>buy milk ${chip('errands/shop')}, then ${chip('alice')}.</li>`);
  assert.equal(decorateAtTags('<p>(@work) <em>@x</em> @café_2-b-</p>'), `<p>(${chip('work')}) <em>${chip('x')}</em> ${chip('café_2-b')}-</p>`);
});

test('not tags', () => {
  for (const html of [
    '<p>me@example.com</p>',
    '<p><a href="mailto:me@example.com">me@example.com</a></p>',
    '<p><code>@home</code></p>',
    '<pre><code>@decorator\ndef f(): pass</code></pre>',
    '<p>@ alone, @-dash, @/slash</p>',
    '<p><a href="x">see @home</a></p>',
  ]) assert.equal(decorateAtTags(html), html);
  // Text after a skipped element is decorated again.
  assert.equal(decorateAtTags('<p><code>@a</code> @b</p>'), `<p><code>@a</code> ${chip('b')}</p>`);
});
