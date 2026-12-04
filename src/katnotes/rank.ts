// From katnotes-gui frontend/src/slash.ts: the fuzzy ranking the "[[" link
// picker uses (only these two functions; the slash commands aren't needed).

export function isSubseq(needle: string, hay: string): boolean {
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i++;
  return i === needle.length;
}

// Prefix matches first, then subsequence matches.
export function rank<T extends { name: string }>(items: T[], q: string, extra?: (t: T) => string): T[] {
  q = q.trim().toLowerCase();
  if (!q) return items;
  const prefix = items.filter((c) => c.name.startsWith(q));
  const fuzzy = items.filter(
    (c) => !prefix.includes(c) && (isSubseq(q, c.name) || (extra ? extra(c).toLowerCase().includes(q) : false))
  );
  return [...prefix, ...fuzzy];
}
