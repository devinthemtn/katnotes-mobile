// Text edits behind the editor toolbar and typing helpers, on the whole
// body text plus a selection. The list/task/link logic is the desktop's
// (vendored katnotes/*.ts); this just maps it onto a TextInput.
import { applyLink, linkQuery } from '../katnotes/links.ts';
import { continueList, makeTask } from '../katnotes/tasks.ts';

export type Sel = { start: number; end: number };
export type Edit = { text: string; sel: Sel };

export function lineAt(text: string, pos: number): { start: number; end: number; line: string } {
  const start = text.lastIndexOf('\n', pos - 1) + 1;
  let end = text.indexOf('\n', pos);
  if (end < 0) end = text.length;
  return { start, end, line: text.slice(start, end) };
}

const caret = (p: number): Sel => ({ start: p, end: p });

// Replace the line around the cursor with fn(line), keeping the cursor at
// the same distance from the line's end.
function editLine(text: string, sel: Sel, fn: (line: string) => string): Edit {
  const { start, end, line } = lineAt(text, sel.start);
  const next = fn(line);
  const fromEnd = end - sel.start;
  const out = text.slice(0, start) + next + text.slice(end);
  return { text: out, sel: caret(Math.max(start, start + next.length - fromEnd)) };
}

// "#" button: no heading → # → ## → ### → no heading.
export function cycleHeading(text: string, sel: Sel): Edit {
  return editLine(text, sel, (line) => {
    const m = line.match(/^(#{1,6}) /);
    const level = m ? m[1].length : 0;
    const rest = m ? line.slice(m[0].length) : line;
    return level >= 3 ? rest : '#'.repeat(level + 1) + ' ' + rest;
  });
}

// Bold/italic/code: wrap the selection, or insert the pair around the cursor.
export function wrap(text: string, sel: Sel, mark: string): Edit {
  const inner = text.slice(sel.start, sel.end);
  const out = text.slice(0, sel.start) + mark + inner + mark + text.slice(sel.end);
  return inner
    ? { text: out, sel: { start: sel.start + mark.length, end: sel.end + mark.length } }
    : { text: out, sel: caret(sel.start + mark.length) };
}

// Checkbox button: make the line a task, or tick/untick it (Ctrl+Enter on
// the desktop, stamping done:<date>).
export function toggleTaskLine(text: string, sel: Sel): Edit {
  return editLine(text, sel, makeTask);
}

export function insertAt(text: string, sel: Sel, s: string): Edit {
  return { text: text.slice(0, sel.start) + s + text.slice(sel.end), sel: caret(sel.start + s.length) };
}

// Insert on its own line (images).
export function insertBlock(text: string, sel: Sel, s: string): Edit {
  let ins = s;
  if (sel.start > 0 && text[sel.start - 1] !== '\n') ins = '\n' + ins;
  const after = sel.end < text.length && text[sel.end] !== '\n' ? '\n' : '';
  const e = insertAt(text, sel, ins + after);
  return { text: e.text, sel: caret(e.sel.start - after.length) };
}

// After the user typed a newline: continue a list, task or quote like the
// desktop's Enter. prev is the text before the keystroke. Returns null when
// nothing needs changing.
export function afterNewline(prev: string, next: string, sel: Sel): Edit | null {
  if (next.length !== prev.length + 1 || sel.start !== sel.end) return null;
  const at = sel.start - 1;
  if (next[at] !== '\n' || next.slice(0, at) + next.slice(at + 1) !== prev) return null;
  const { start, end, line } = lineAt(prev, at);
  const r = continueList(line, at - start);
  if (!r) return null;
  const text = prev.slice(0, start) + r.text + prev.slice(end);
  return { text, sel: caret(start + r.col) };
}

// The "[[query" the cursor is in, with its absolute start.
export function linkContext(text: string, cursor: number): { q: string; start: number } | null {
  const { start } = lineAt(text, cursor);
  const q = linkQuery(text.slice(start, cursor));
  return q ? { q: q.q, start: start + q.start } : null;
}

// Replace "[[query" (and a "]]" after the cursor) with a Markdown link.
export function insertLink(text: string, cursor: number, ctxStart: number, md: string): Edit {
  const { start, end, line } = lineAt(text, cursor);
  const r = applyLink(line, cursor - start, ctxStart - start, md);
  return { text: text.slice(0, start) + r.line + text.slice(end), sel: caret(start + r.col) };
}
