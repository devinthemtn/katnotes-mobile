// A KatNotes note: Markdown with YAML frontmatter. This is a port of the
// desktop's internal/notes (frontmatter.go, store.go load/Save/Create,
// tasks.go syncTaskFlag), so the phone reads and writes the same files the
// same way.
import { slugify } from '../katnotes/links.ts';
import { splitMeta, TASK_LINE, taskLines } from '../katnotes/tasks.ts';
import {
  emitEntry,
  emitFlowStrings,
  formatRFC3339,
  goTimeMs,
  goTimeString,
  isGoTime,
  localGoTime,
  parseNoteTime,
  parseYAMLMap,
  type GoTime,
  type ParsedMap,
  type YValue,
} from './yamlv3.ts';

export { slugify };

export type Kind = 'page' | 'journal';
export const KINDS: Kind[] = ['page', 'journal'];
export const kindDir = (k: Kind) => (k === 'journal' ? 'journal' : 'pages');

export const PINNED_KEY = 'pinned';
export const TASK_KEY = 'contains_task';
export const TODO_LINK_KEY = 'kattasks';
const KNOWN_KEYS = new Set(['title', 'tags', 'created', 'updated']);

export type Note = {
  kind: Kind;
  id: string;
  title: string;
  tags: string[];
  created: GoTime;
  updated: GoTime;
  extra: ParsedMap;
  body: string;
  snippet: string;
  // Why the frontmatter couldn't be read. The note keeps the whole file as
  // its body and is saved back as plain text, so nothing is lost.
  problem?: string;
};

export const noteKey = (n: { kind: Kind; id: string }) => `${n.kind}/${n.id}`;
export const notePath = (kind: Kind, id: string) => `${kindDir(kind)}/${id}.md`;
export const isPinned = (n: Note) => n.extra[PINNED_KEY] === true;
export const updatedMs = (n: Note) => goTimeMs(n.updated);

export const JOURNAL_ID = /^\d{4}-\d{2}-\d{2}$/;

// A real calendar date in YYYY-MM-DD form (Go's time.Parse("2006-01-02")).
export function isJournalId(id: string): boolean {
  if (!JOURNAL_ID.test(id)) return false;
  const [y, m, d] = id.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validId(kind: Kind, id: string): boolean {
  if (!id || id === '.' || id === '..' || /[/\\]/.test(id) || id.startsWith('.')) return false;
  return kind !== 'journal' || isJournalId(id);
}

// The note a vault-relative path names, or null for any other file
// (Store.List: *.md directly in pages/ or journal/, no dotfiles, journal
// names must be dates).
export function pathToNote(path: string): { kind: Kind; id: string } | null {
  const m = path.match(/^(pages|journal)\/([^/]+)\.md$/);
  if (!m) return null;
  const kind: Kind = m[1] === 'journal' ? 'journal' : 'page';
  const id = m[2];
  return validId(kind, id) ? { kind, id } : null;
}

// ---- frontmatter split (splitFrontmatter) ----

export function splitFrontmatter(text: string): { header: string; body: string } | null {
  const s = text.startsWith('﻿') ? text.slice(1) : text;
  if (!s.startsWith('---\n') && !s.startsWith('---\r\n')) return null;
  const rest = s.slice(s.indexOf('\n') + 1);
  let pos = 0;
  for (;;) {
    const nl = rest.indexOf('\n', pos);
    const line = nl < 0 ? rest.slice(pos) : rest.slice(pos, nl);
    if (line.replace(/\r+$/, '') === '---') {
      return { header: rest.slice(0, pos), body: nl < 0 ? '' : rest.slice(nl + 1) };
    }
    if (nl < 0) return null;
    pos = nl + 1;
  }
}

// ---- value helpers (Go's fmt.Sprint and toTags) ----

function sprint(v: YValue): string {
  if (v === null) return '<nil>';
  if (isGoTime(v)) return goTimeString(v);
  if (Array.isArray(v)) return '[' + v.map(sprint).join(' ') + ']';
  if (typeof v === 'object') {
    const keys = Object.keys(v).sort();
    return 'map[' + keys.map((k) => `${k}:${sprint(v[k])}`).join(' ') + ']';
  }
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NaN';
    if (v === Infinity) return '+Inf';
    if (v === -Infinity) return '-Inf';
  }
  return String(v);
}

// NormalizeTags: lowercase, trim, strip a leading #, de-duplicate, keep order.
export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    let t = raw.trim();
    if (t.startsWith('#')) t = t.slice(1);
    t = t.trim().toLowerCase();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function toTags(v: YValue): string[] {
  let raw: string[] = [];
  if (Array.isArray(v)) raw = v.filter((x) => x !== null).map(sprint);
  else if (typeof v === 'string') raw = v.split(/[, ]/).filter(Boolean);
  else if (v !== null) raw = [sprint(v)];
  return normalizeTags(raw);
}

function toTime(v: YValue): GoTime | null {
  if (isGoTime(v)) return v;
  if (typeof v === 'string') return parseNoteTime(v);
  return null;
}

// ---- loading ----

export function titleFromBody(body: string): string {
  for (let line of body.split('\n')) {
    line = line.trim();
    if (line.startsWith('# ')) return line.slice(2).trim();
    if (line !== '') return '';
  }
  return '';
}

export function snippet(body: string): string {
  for (let line of body.split('\n')) {
    line = line.trim();
    if (line === '' || line.startsWith('#')) continue;
    const r = Array.from(line);
    return r.length > 120 ? r.slice(0, 117).join('') + '...' : line;
  }
  return '';
}

// Read a note file. mtime stands in for missing created/updated dates, as
// the desktop uses the file's modification time.
export function parseNote(kind: Kind, id: string, text: string, mtime: Date): Note {
  const n: Note = {
    kind,
    id,
    title: '',
    tags: [],
    created: null as unknown as GoTime,
    updated: null as unknown as GoTime,
    extra: {},
    body: text,
    snippet: '',
  };
  const fm = splitFrontmatter(text);
  if (fm) {
    n.body = fm.body;
    try {
      const m = parseYAMLMap(fm.header);
      for (const [k, v] of Object.entries(m)) {
        switch (k) {
          case 'title':
            if (v !== null) n.title = sprint(v);
            break;
          case 'tags':
            n.tags = toTags(v);
            break;
          case 'created':
          case 'updated': {
            const t = toTime(v);
            if (t) n[k] = t;
            else n.extra[k] = v;
            break;
          }
          default:
            n.extra[k] = v;
        }
      }
    } catch (e) {
      // Broken frontmatter: keep the whole file as the body.
      n.body = text;
      n.extra = {};
      n.tags = [];
      n.title = '';
      n.created = null as unknown as GoTime;
      n.updated = null as unknown as GoTime;
      n.problem = 'frontmatter: ' + (e instanceof Error ? e.message : String(e));
      for (const line of text.split('\n')) {
        const l = line.trim();
        if (l.startsWith('# ')) {
          n.title = l.slice(2).trim();
          break;
        }
      }
    }
  }
  if (!n.title) n.title = titleFromBody(n.body);
  if (!n.title) n.title = id;
  if (!n.created) n.created = localGoTime(mtime);
  if (!n.updated) n.updated = localGoTime(mtime);
  n.snippet = snippet(n.body);
  return n;
}

// ---- saving ----

// syncTaskFlag: contains_task while the body has a task outside code
// fences, kattasks while a task is linked to todo.txt ({kt:<6 hex>}).
export function syncTaskFlags(n: Note) {
  const lines = n.body.split('\n');
  const idx = taskLines(n.body);
  const linked = idx.some((i) => {
    const text = lines[i].replace(/\r$/, '').replace(TASK_LINE, '').trim();
    const kt = splitMeta(text).pairs.find((p) => p.key === 'kt')?.value ?? '';
    return /^[0-9a-f]{6}$/.test(kt);
  });
  setFlag(n, TASK_KEY, idx.length > 0);
  setFlag(n, TODO_LINK_KEY, linked);
}

function setFlag(n: Note, key: string, on: boolean) {
  if (on) n.extra[key] = true;
  else delete n.extra[key];
}

// The file contents for a note (encodeNote). Known keys first, then the
// rest sorted by name.
export function encodeNote(n: Note): string {
  const lines = [
    ...emitEntry('title', n.title, 0),
    'tags: ' + emitFlowStrings(n.tags),
    ...emitEntry('created', formatRFC3339(n.created), 0),
    ...emitEntry('updated', formatRFC3339(n.updated), 0),
  ];
  const keys = Object.keys(n.extra)
    .filter((k) => !KNOWN_KEYS.has(k)) // never write a key twice
    .sort();
  for (const k of keys) lines.push(...emitEntry(k, n.extra[k], 0));
  return '---\n' + lines.join('\n') + '\n---\n' + n.body;
}

// Store.Save: normalize tags, stamp updated (and created if missing), set
// the task flags, and return the file contents. A note with broken
// frontmatter is written back exactly as its body (the whole file).
export function saveNote(n: Note, now: Date): string {
  if (n.problem) return n.body;
  n.tags = normalizeTags(n.tags);
  const t = localGoTime(now);
  if (!n.created) n.created = t;
  n.updated = t;
  if (n.body !== '' && !n.body.endsWith('\n')) n.body += '\n';
  syncTaskFlags(n);
  n.snippet = snippet(n.body);
  return encodeNote(n);
}

// Store.Create for a page: the id is the slugified title.
export function newPage(title: string, tags: string[], body: string, now: Date): Note {
  title = title.trim();
  const t = localGoTime(now);
  return {
    kind: 'page',
    id: slugify(title),
    title,
    tags: normalizeTags(tags),
    created: t,
    updated: t,
    extra: {},
    body: body || `# ${title}\n\n`,
    snippet: '',
  };
}

export type JournalSettings = {
  dateFormat: string; // Go layout, katnotes' date_format
  template: string; // katnotes' journal_template
};

export const DEFAULT_JOURNAL: JournalSettings = { dateFormat: '2006-01-02', template: '# {{.Date}}\n\n' };

export function journalId(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Go's time.Format for the date parts of a layout.
export function goFormatDate(d: Date, layout: string): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const tokens: [string, () => string][] = [
    ['January', () => MONTHS[d.getMonth()]],
    ['Monday', () => DAYS[d.getDay()]],
    ['2006', () => String(d.getFullYear())],
    ['Jan', () => MONTHS[d.getMonth()].slice(0, 3)],
    ['Mon', () => DAYS[d.getDay()].slice(0, 3)],
    ['01', () => p(d.getMonth() + 1)],
    ['02', () => p(d.getDate())],
    ['_2', () => String(d.getDate()).padStart(2, ' ')],
    ['15', () => p(d.getHours())],
    ['04', () => p(d.getMinutes())],
    ['05', () => p(d.getSeconds())],
    ['06', () => p(d.getFullYear() % 100)],
    ['1', () => String(d.getMonth() + 1)],
    ['2', () => String(d.getDate())],
  ];
  let out = '';
  let i = 0;
  outer: while (i < layout.length) {
    for (const [tok, f] of tokens) {
      if (layout.startsWith(tok, i)) {
        out += f();
        i += tok.length;
        continue outer;
      }
    }
    out += layout[i++];
  }
  return out;
}

// Store.createJournal with the default kind of template: {{.Date}},
// {{.Title}}, {{.ID}}, {{.Weekday}} and {{.Time}} are filled in.
export function newJournal(day: Date, now: Date, s: JournalSettings = DEFAULT_JOURNAL): Note {
  const date = goFormatDate(day, s.dateFormat || DEFAULT_JOURNAL.dateFormat);
  const vars: Record<string, string> = {
    Title: date,
    Date: date,
    ID: journalId(day),
    Weekday: DAYS[day.getDay()],
    Time: goFormatDate(now, '15:04'),
  };
  const rendered = (s.template ?? '').replace(/\{\{\s*\.(\w+)\s*\}\}/g, (_m, k: string) => vars[k] ?? '');
  // Frontmatter in the template: its tags join the entry's, other keys are
  // copied; the entry's own title, created and updated win.
  const tpl = parseNote('journal', journalId(day), rendered, now);
  const extra = { ...tpl.extra };
  for (const k of ['created', 'updated', TASK_KEY, TODO_LINK_KEY]) delete extra[k];
  const t = localGoTime(now);
  return {
    kind: 'journal',
    id: journalId(day),
    title: date,
    tags: tpl.problem ? [] : tpl.tags,
    created: t,
    updated: t,
    extra: tpl.problem ? {} : extra,
    body: tpl.problem ? rendered : tpl.body,
    snippet: '',
  };
}
