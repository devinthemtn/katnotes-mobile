// @tags in note text (@home, @alice, @errands/shop) are shown as chips in
// the preview; clicking one searches for it. Only text is decorated: code,
// code blocks and links (so e-mail addresses) are left alone, and an @ has
// to start a word, so "a@b" isn't a tag. A tag ends before trailing "-" or
// "/", so "@home." and "@home/" tag "home".
const AT_TAG = /(^|[\s(\[>"'*_~,;:])@([\p{L}\p{N}_](?:[\p{L}\p{N}_\-/]*[\p{L}\p{N}_])?)/gu;

// Elements whose text is never decorated.
const SKIP = new Set(['a', 'code', 'pre', 'script', 'style', 'textarea']);

export function decorateAtTags(html: string): string {
  let skip = 0;
  return html
    .split(/(<[^>]*>)/)
    .map((part) => {
      if (part.startsWith('<')) {
        const m = /^<(\/?)([a-zA-Z0-9]+)/.exec(part);
        if (m && SKIP.has(m[2].toLowerCase()) && !part.endsWith('/>')) skip = Math.max(0, skip + (m[1] ? -1 : 1));
        return part;
      }
      if (skip || !part.includes('@')) return part;
      return part.replace(AT_TAG, (_m, lead: string, tag: string) =>
        `${lead}<span class="at-tag" data-at="${tag}">@${tag}</span>`);
    })
    .join('');
}
