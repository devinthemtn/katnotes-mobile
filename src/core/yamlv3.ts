// Read and write frontmatter YAML the way the desktop app (Go, gopkg.in/yaml.v3)
// does, so a note saved on the phone produces the same bytes as one saved by
// katnotes. The `yaml` package does the parsing (failsafe schema: every
// scalar stays a string), then plain scalars are resolved with yaml.v3's
// rules and values are emitted with its quoting and layout rules.
//
// Checked against output from the real Go code: test/fixtures/out.
import { isMap, isScalar, isSeq, parseDocument, type Node as YNode, Scalar } from 'yaml';

// A timestamp as yaml.v3 hands it to Go: its wall-clock fields in its own
// offset. offsetMin null means UTC (written "Z").
export type GoTime = {
  kind: 'time';
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  frac: string; // fraction-of-second digits, without trailing zeros
  offsetMin: number | null;
};

export type YValue = null | boolean | number | bigint | string | GoTime | YValue[] | { [k: string]: YValue };

export const isGoTime = (v: unknown): v is GoTime =>
  typeof v === 'object' && v !== null && (v as GoTime).kind === 'time' && !Array.isArray(v);

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

// Go's time.RFC3339 (fraction dropped) or RFC3339Nano (fraction kept).
export function formatRFC3339(t: GoTime, nano = false): string {
  let s = `${pad(t.y, 4)}-${pad(t.mo)}-${pad(t.d)}T${pad(t.h)}:${pad(t.mi)}:${pad(t.s)}`;
  if (nano && t.frac) s += '.' + t.frac;
  if (t.offsetMin === null) return s + 'Z';
  const sign = t.offsetMin < 0 ? '-' : '+';
  const a = Math.abs(t.offsetMin);
  return `${s}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

// What fmt.Sprint prints for a time.Time, e.g. "2026-01-02 00:00:00 +0000 UTC".
export function goTimeString(t: GoTime): string {
  let s = `${pad(t.y, 4)}-${pad(t.mo)}-${pad(t.d)} ${pad(t.h)}:${pad(t.mi)}:${pad(t.s)}`;
  if (t.frac) s += '.' + t.frac;
  if (t.offsetMin === null) return s + ' +0000 UTC';
  const sign = t.offsetMin < 0 ? '-' : '+';
  const a = Math.abs(t.offsetMin);
  const z = `${sign}${pad(Math.floor(a / 60))}${pad(a % 60)}`;
  return `${s} ${z} ${z}`;
}

// Milliseconds since the epoch, for sorting.
export function goTimeMs(t: GoTime): number {
  const ms = Date.UTC(t.y, t.mo - 1, t.d, t.h, t.mi, t.s, Number((t.frac + '000').slice(0, 3)));
  return ms - (t.offsetMin ?? 0) * 60000;
}

// A JS Date as a GoTime in the device's local zone, truncated to the second
// (Go's s.now()).
export function localGoTime(date: Date): GoTime {
  return {
    kind: 'time',
    y: date.getFullYear(),
    mo: date.getMonth() + 1,
    d: date.getDate(),
    h: date.getHours(),
    mi: date.getMinutes(),
    s: date.getSeconds(),
    frac: '',
    offsetMin: -date.getTimezoneOffset(),
  };
}

function validDate(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): boolean {
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function mkTime(m: RegExpMatchArray, offset: string | undefined, utcIfNone: boolean, localZone: boolean): GoTime | null {
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number);
  if (!validDate(y, mo, d, h, mi, s)) return null;
  const frac = (m[7] ?? '').replace(/0+$/, '');
  let offsetMin: number | null = null;
  if (offset && offset !== 'Z' && offset !== 'z') {
    const om = offset.match(/^([+-])(\d{2}):(\d{2})$/)!;
    offsetMin = (om[1] === '-' ? -1 : 1) * (Number(om[2]) * 60 + Number(om[3]));
    if (offsetMin === 0) offsetMin = 0;
  } else if (!offset && !utcIfNone && localZone) {
    // ParseInLocation(..., time.Local): the zone in effect at that moment.
    const local = new Date(y, mo - 1, d, h, mi, s);
    offsetMin = -local.getTimezoneOffset();
  }
  return { kind: 'time', y, mo, d, h, mi, s, frac, offsetMin };
}

// yaml.v3 resolves a plain scalar to a timestamp with these layouts
// ("2006-1-2T15:4:5.999999999Z07:00", "2006-1-2t…", "2006-1-2 15:4:5.999999999",
// "2006-1-2"). Without a zone the time is UTC.
const V3_TS_ZONE = /^(\d{4})-(\d{1,2})-(\d{1,2})[Tt](\d{1,2}):(\d{1,2}):(\d{1,2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;
const V3_TS_SPACE = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/;
const V3_TS_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

function v3Timestamp(s: string): GoTime | null {
  let m = s.match(V3_TS_ZONE);
  if (m) return mkTime(m, m[8], true, false);
  m = s.match(V3_TS_SPACE);
  if (m) return mkTime(m, undefined, true, false);
  m = s.match(V3_TS_DATE);
  if (m) return mkTime(m, undefined, true, false);
  return null;
}

// katnotes' toTime for a string: RFC3339(Nano), "2006-01-02 15:04:05",
// "2006-01-02T15:04", "2006-01-02", the zoneless ones in local time.
export function parseNoteTime(s: string): GoTime | null {
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/);
  if (m) return mkTime(m, m[8], false, true);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (m) return mkTime(m, undefined, false, true);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})()$/);
  if (m) return mkTime(m, undefined, false, true);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return mkTime(m, undefined, false, true);
  return null;
}

const OLD_BOOL = new Set(['y', 'Y', 'yes', 'Yes', 'YES', 'on', 'On', 'ON', 'n', 'N', 'no', 'No', 'NO', 'off', 'Off', 'OFF']);
const BASE60_FLOAT = /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?$/;
const YAML_FLOAT = /^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$/;

// Go's strconv.ParseInt(s, 0, 64) / ParseUint, after yaml.v3 strips "_".
function goInt(s: string): bigint | null {
  const m = s.match(/^([+-]?)(0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+|0[0-7]*|[1-9][0-9]*)$/);
  if (!m) return null;
  let digits = m[2];
  let v: bigint;
  if (/^0[0-7]+$/.test(digits)) v = BigInt('0o' + digits.slice(1));
  else {
    if (/^0[oO]/.test(digits)) digits = '0o' + digits.slice(2);
    v = BigInt(digits);
  }
  if (m[1] === '-') v = -v;
  if (v > 18446744073709551615n || v < -9223372036854775808n) return null;
  return v;
}

// yaml.v3's resolve() for a plain scalar.
export function resolvePlain(s: string): YValue {
  switch (s) {
    case '':
    case '~':
    case 'null':
    case 'Null':
    case 'NULL':
      return null;
    case 'true':
    case 'True':
    case 'TRUE':
      return true;
    case 'false':
    case 'False':
    case 'FALSE':
      return false;
    case '.inf':
    case '.Inf':
    case '.INF':
    case '+.inf':
    case '+.Inf':
    case '+.INF':
      return Infinity;
    case '-.inf':
    case '-.Inf':
    case '-.INF':
      return -Infinity;
    case '.nan':
    case '.NaN':
    case '.NAN':
      return NaN;
  }
  const c = s[0];
  if (/[0-9+\-.]/.test(c)) {
    if (/^[0-9]/.test(c)) {
      const t = v3Timestamp(s);
      if (t) return t;
    }
    const plain = s.replace(/_/g, '');
    const i = goInt(plain);
    if (i !== null) return Number.isSafeInteger(Number(i)) ? Number(i) : i;
    if (YAML_FLOAT.test(plain)) {
      const f = Number(plain);
      if (!Number.isNaN(f)) return f;
    }
  }
  return s;
}

// The string a plain scalar of s would resolve to something else than s.
function needsDoubleQuotes(s: string): boolean {
  if (BASE60_FLOAT.test(s) || OLD_BOOL.has(s)) return true;
  return typeof resolvePlain(s) !== 'string';
}

// ---- parsing ----

function toValue(node: YNode | null | undefined): YValue {
  if (node == null) return null;
  if (isScalar(node)) {
    const str = String((node as Scalar).value ?? '');
    return node.type === Scalar.PLAIN || node.type === undefined ? resolvePlain(str) : str;
  }
  if (isSeq(node)) return node.items.map((it) => toValue(it as YNode));
  if (isMap(node)) {
    const out: { [k: string]: YValue } = {};
    for (const pair of node.items) {
      const k = toValue(pair.key as YNode);
      out[keyString(k)] = toValue(pair.value as YNode);
    }
    return out;
  }
  return null;
}

function keyString(k: YValue): string {
  if (k === null) return '';
  if (isGoTime(k)) return goTimeString(k);
  return String(k);
}

export type ParsedMap = { [k: string]: YValue };

// Parse a frontmatter block. Throws with a message on invalid YAML or when
// it isn't a mapping (Go's yaml.Unmarshal into map[string]any).
export function parseYAMLMap(src: string): ParsedMap {
  const doc = parseDocument(src, { schema: 'failsafe', uniqueKeys: true, prettyErrors: false, strict: true });
  if (doc.errors.length) throw new Error('yaml: ' + doc.errors[0].message.split('\n')[0]);
  const v = toValue(doc.contents as YNode | null);
  if (v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v) || isGoTime(v)) {
    throw new Error('yaml: frontmatter is not a mapping');
  }
  return v;
}

// ---- emitting (yaml.v3 encoder + emitter, indent 2) ----

function isPrintable(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  return (
    c === 0x0a ||
    (c >= 0x20 && c <= 0x7e) ||
    c === 0x85 ||
    (c >= 0xa0 && c <= 0xd7ff) ||
    (c >= 0xe000 && c <= 0xfffd && c !== 0xfeff) ||
    (c >= 0x10000 && c <= 0x10ffff)
  );
}

const isSpace = (ch: string | undefined) => ch === ' ';
const isBreak = (ch: string | undefined) => ch === '\n' || ch === '\r' || ch === '\u0085' || ch === ' ' || ch === ' ';
const isBlankZ = (ch: string | undefined) => ch === undefined || ch === ' ' || ch === '\t' || isBreak(ch);

type Analysis = {
  multiline: boolean;
  flowPlain: boolean;
  blockPlain: boolean;
  singleQuoted: boolean;
  blockAllowed: boolean;
};

// yaml_emitter_analyze_scalar.
function analyze(value: string): Analysis {
  if (value === '') {
    return { multiline: false, flowPlain: false, blockPlain: true, singleQuoted: true, blockAllowed: false };
  }
  let blockIndicators = false;
  let flowIndicators = false;
  let lineBreaks = false;
  let specialCharacters = false;
  let leadingSpace = false;
  let leadingBreak = false;
  let trailingSpace = false;
  let trailingBreak = false;
  let breakSpace = false;
  let spaceBreak = false;
  let precededByWhitespace = true;
  let previousSpace = false;
  let previousBreak = false;

  if (value.startsWith('---') || value.startsWith('...')) {
    blockIndicators = true;
    flowIndicators = true;
  }
  const chars = Array.from(value);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    const followedByWhitespace = isBlankZ(next);
    if (i === 0) {
      switch (ch) {
        case '#': case ',': case '[': case ']': case '{': case '}': case '&': case '*':
        case '!': case '|': case '>': case "'": case '"': case '%': case '@': case '`':
          flowIndicators = true;
          blockIndicators = true;
          break;
        case '?': case ':':
          flowIndicators = true;
          if (followedByWhitespace) blockIndicators = true;
          break;
        case '-':
          if (followedByWhitespace) {
            flowIndicators = true;
            blockIndicators = true;
          }
          break;
      }
    } else {
      switch (ch) {
        case ',': case '?': case '[': case ']': case '{': case '}':
          flowIndicators = true;
          break;
        case ':':
          flowIndicators = true;
          if (followedByWhitespace) blockIndicators = true;
          break;
        case '#':
          if (precededByWhitespace) {
            flowIndicators = true;
            blockIndicators = true;
          }
          break;
      }
    }
    if (!isPrintable(ch)) specialCharacters = true;
    if (isBreak(ch)) lineBreaks = true;

    if (isSpace(ch)) {
      if (i === 0) leadingSpace = true;
      if (i === chars.length - 1) trailingSpace = true;
      if (previousBreak) breakSpace = true;
      previousSpace = true;
      previousBreak = false;
    } else if (isBreak(ch)) {
      lineBreaks = true;
      if (i === 0) leadingBreak = true;
      if (i === chars.length - 1) trailingBreak = true;
      if (previousSpace) spaceBreak = true;
      previousSpace = false;
      previousBreak = true;
    } else {
      previousSpace = false;
      previousBreak = false;
    }
    precededByWhitespace = isBlankZ(ch);
  }

  const a: Analysis = { multiline: lineBreaks, flowPlain: true, blockPlain: true, singleQuoted: true, blockAllowed: true };
  if (leadingSpace || leadingBreak || trailingSpace || trailingBreak) {
    a.flowPlain = false;
    a.blockPlain = false;
  }
  if (trailingSpace) a.blockAllowed = false;
  if (breakSpace) {
    a.flowPlain = false;
    a.blockPlain = false;
    a.singleQuoted = false;
  }
  if (spaceBreak || specialCharacters) {
    a.flowPlain = false;
    a.blockPlain = false;
    a.singleQuoted = false;
    a.blockAllowed = false;
  }
  if (lineBreaks) {
    a.flowPlain = false;
    a.blockPlain = false;
  }
  if (flowIndicators) a.flowPlain = false;
  if (blockIndicators) a.blockPlain = false;
  return a;
}

function doubleQuote(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (isPrintable(ch) && ch !== '\n') out += ch;
    else {
      switch (c) {
        case 0x00: out += '\\0'; break;
        case 0x07: out += '\\a'; break;
        case 0x08: out += '\\b'; break;
        case 0x09: out += '\\t'; break;
        case 0x0a: out += '\\n'; break;
        case 0x0b: out += '\\v'; break;
        case 0x0c: out += '\\f'; break;
        case 0x0d: out += '\\r'; break;
        case 0x1b: out += '\\e'; break;
        case 0x85: out += '\\N'; break;
        case 0xa0: out += '\\_'; break;
        case 0x2028: out += '\\L'; break;
        case 0x2029: out += '\\P'; break;
        default:
          if (c <= 0xff) out += '\\x' + c.toString(16).toUpperCase().padStart(2, '0');
          else if (c <= 0xffff) out += '\\u' + c.toString(16).toUpperCase().padStart(4, '0');
          else out += '\\U' + c.toString(16).toUpperCase().padStart(8, '0');
      }
    }
  }
  return out + '"';
}

const singleQuote = (s: string) => "'" + s.replace(/'/g, "''") + "'";

// A block literal ("|", "|-", "|+", with an indentation indicator when the
// text starts with a space), its lines indented to `indent`.
function literal(s: string, indent: number): string {
  let chomp = '';
  if (!s.endsWith('\n')) chomp = '-';
  else if (s.length === 1 || s.endsWith('\n\n')) chomp = '+';
  const indicator = /^[ \n]/.test(s) ? '2' : '';
  const body = s.endsWith('\n') ? s.slice(0, -1) : s;
  const pad = ' '.repeat(indent);
  const lines = body.split('\n').map((l) => (l === '' ? '' : pad + l));
  return '|' + indicator + chomp + '\n' + lines.join('\n');
}

// A string scalar. flow: inside a flow sequence ([a, b]).
function emitString(s: string, flow: boolean, indent: number): string {
  if (s.includes('\n') && !flow) {
    const a = analyze(s);
    if (a.blockAllowed) return literal(s, indent);
    return doubleQuote(s);
  }
  if (needsDoubleQuotes(s)) return doubleQuote(s);
  const a = analyze(s);
  if (flow ? a.flowPlain : a.blockPlain) return s;
  if (a.singleQuoted && !(a.multiline && flow)) return singleQuote(s);
  return doubleQuote(s);
}

// Go's strconv.FormatFloat(f, 'g', -1, 64) for the usual cases.
function goFloat(f: number): string {
  if (Number.isNaN(f)) return '.nan';
  if (f === Infinity) return '.inf';
  if (f === -Infinity) return '-.inf';
  if (Object.is(f, -0)) return '-0';
  const exp = Math.floor(Math.log10(Math.abs(f)));
  if (f !== 0 && (exp < -4 || exp >= 21)) {
    const [m, e] = f.toExponential().split('e');
    const n = Number(e);
    return `${m}e${n < 0 ? '-' : '+'}${String(Math.abs(n)).padStart(2, '0')}`;
  }
  return String(f);
}

function emitScalar(v: YValue, flow: boolean, indent: number): string {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < 1e21 ? String(v) : goFloat(v);
  if (typeof v === 'string') return emitString(v, flow, indent);
  if (isGoTime(v)) return formatRFC3339(v, true);
  throw new Error('not a scalar');
}

const isCollection = (v: YValue): v is YValue[] | { [k: string]: YValue } =>
  typeof v === 'object' && v !== null && !isGoTime(v);

function emptyCollection(v: YValue): string | null {
  if (Array.isArray(v)) return v.length ? null : '[]';
  if (isCollection(v)) return Object.keys(v).length ? null : '{}';
  return null;
}

// Lines for a mapping at `indent` columns. Keys are sorted, as Go sorts a map.
function emitMap(m: { [k: string]: YValue }, indent: number, sort = true): string[] {
  const keys = Object.keys(m);
  if (sort) keys.sort(compareGoKeys);
  const out: string[] = [];
  for (const k of keys) out.push(...emitEntry(k, m[k], indent));
  return out;
}

// Go sorts map keys that look like numbers numerically (yaml.v3 keyList).
function compareGoKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function emitEntry(key: string, v: YValue, indent: number): string[] {
  const pad = ' '.repeat(indent);
  const k = emitString(key, false, indent);
  const empty = emptyCollection(v);
  if (empty) return [`${pad}${k}: ${empty}`];
  if (Array.isArray(v)) return [`${pad}${k}:`, ...emitSeq(v, indent + 2)];
  if (isCollection(v)) return [`${pad}${k}:`, ...emitMap(v, indent + 2)];
  return [`${pad}${k}: ${emitScalar(v, false, indent + 2)}`];
}

function emitSeq(items: YValue[], indent: number): string[] {
  const pad = ' '.repeat(indent);
  const out: string[] = [];
  for (const it of items) {
    const empty = emptyCollection(it);
    if (empty) {
      out.push(`${pad}- ${empty}`);
    } else if (Array.isArray(it)) {
      const inner = emitSeq(it, indent + 2);
      out.push(`${pad}- ${inner[0].trimStart()}`, ...inner.slice(1));
    } else if (isCollection(it)) {
      const inner = emitMap(it, indent + 2);
      out.push(`${pad}- ${inner[0].trimStart()}`, ...inner.slice(1));
    } else {
      out.push(`${pad}- ${emitScalar(it, false, indent + 2)}`);
    }
  }
  return out;
}

// A flow sequence of strings: tags: [a, b].
export function emitFlowStrings(items: string[]): string {
  return '[' + items.map((s) => emitString(s, true, 0)).join(', ') + ']';
}
