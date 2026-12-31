// dsh-batch-read: read multiple files / line ranges in one tool call.
// Zero runtime dependencies; uses Node built-ins only.
import fs from 'node:fs/promises';
import path from 'node:path';

export const name = 'dsh-batch-read';
export const inject = ['tools'];

export const DEFAULTS = { maxChars: 24000, maxLinesPerItem: 200, maxItems: 32, hardMaxChars: 120000, minChars: 200 };

function isPosInt(v) { return Number.isInteger(v) && v >= 1; }

export function validateArgs(args) {
  if (args === null || typeof args !== 'object') throw new Error('read_files: arguments must be an object');
  const items = args.items;
  if (!Array.isArray(items) || items.length < 1) throw new Error('read_files: items must be a non-empty array');
  if (items.length > DEFAULTS.maxItems) throw new Error('read_files: at most ' + DEFAULTS.maxItems + ' items per call (got ' + items.length + ')');
  let maxChars = DEFAULTS.maxChars;
  if (args.maxChars !== undefined) {
    const n = Number(args.maxChars);
    if (!Number.isInteger(n) || n < DEFAULTS.minChars || n > DEFAULTS.hardMaxChars) throw new Error('read_files: maxChars must be an integer between ' + DEFAULTS.minChars + ' and ' + DEFAULTS.hardMaxChars);
    maxChars = n;
  }
  if (args.cwd !== undefined && (typeof args.cwd !== 'string' || !args.cwd.trim())) throw new Error('read_files: cwd must be a non-empty string');
  const normalized = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const label = 'items[' + i + ']';
    if (it === null || typeof it !== 'object') throw new Error('read_files: ' + label + ' must be an object');
    if (typeof it.path !== 'string' || !it.path.trim()) throw new Error('read_files: ' + label + '.path must be a non-empty string');
    const start = it.start === undefined ? 1 : it.start;
    const end = it.end === undefined ? undefined : it.end;
    if (!isPosInt(start)) throw new Error('read_files: ' + label + '.start must be a positive integer');
    if (end !== undefined && (!isPosInt(end) || end < start)) throw new Error('read_files: ' + label + '.end must be a positive integer >= start');
    normalized.push({ path: it.path, start, end, label: typeof it.label === 'string' && it.label ? it.label : undefined });
  }
  return { items: normalized, maxChars, cwd: args.cwd || process.cwd() };
}

export function splitLines(text) {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Read + format all requested items under one total character budget. */
export async function readFilesBatch(rawArgs, deps = {}) {
  const { items, maxChars, cwd } = validateArgs(rawArgs);
  const readFile = deps.readFile ?? ((p) => fs.readFile(p, 'utf8'));
  let remaining = maxChars;
  const chunks = [];
  let shown = 0;
  let anyTruncated = false;
  const append = (s) => {
    if (s.length > remaining) return false;
    chunks.push(s);
    remaining -= s.length;
    return true;
  };
  for (let index = 0; index < items.length; index++) {
    const it = items[index];
    const abs = path.isAbsolute(it.path) ? it.path : path.resolve(cwd, it.path);
    const title = it.label ? it.label + ' (' + it.path + ')' : it.path;
    let text;
    try { text = await readFile(abs); }
    catch (e) {
      const note = '=== ' + title + ' ===\nERROR: ' + (e && e.message ? e.message : String(e)) + '\n';
      if (!append(note)) { anyTruncated = true; break; }
      shown++; continue;
    }
    text = String(text);
    // Count all lines for the header without allocating an array for the entire file.
    let total = 0;
    let pos = 0;
    for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', nl + 1)) {
      if (++total < it.start) pos = nl + 1;
    }
    if (text && !text.endsWith('\n')) total++;
    if (total === 0) {
      if (!append('=== ' + title + ' ===\n(empty file)\n')) { anyTruncated = true; break; }
      shown++; continue;
    }
    if (it.start > total) {
      const note = '=== ' + title + ' (requested from line ' + it.start + ' of ' + total + '; start beyond EOF) ===\n';
      if (!append(note)) { anyTruncated = true; break; }
      shown++; anyTruncated = true; continue;
    }
    const start = Math.min(it.start, total);
    const maxByDefault = Math.min(total, start - 1 + DEFAULTS.maxLinesPerItem);
    const end = Math.min(total, it.end === undefined ? maxByDefault : it.end);
    const rangeTruncated = it.end === undefined && end < total;
    let block = '=== ' + title + ' (lines ' + start + '-' + end + ' of ' + total + ') ===\n';
    if (block.length > remaining) { anyTruncated = true; break; }
    const entryLines = [];
    let entryLen = 0;
    for (let ln = start; ln <= end; ln++) {
      const nl = text.indexOf('\n', pos);
      const stop = nl < 0 ? text.length : nl > pos && text[nl - 1] === '\r' ? nl - 1 : nl;
      const s = ln + ': ' + text.slice(pos, stop) + '\n';
      pos = nl + 1;
      entryLines.push(s);
      entryLen += s.length;
      if (block.length + entryLen > remaining) break;
    }
    if (block.length + entryLen <= remaining) {
      // 整项放得下就完整返回，不为截断提示预留而提前截断。
      block += entryLines.join('');
      chunks.push(block);
      remaining -= block.length;
      shown++;
      if (rangeTruncated) {
        anyTruncated = true;
        append('... [default limit: only lines ' + start + '-' + end + ' of ' + total + ' shown; pass start/end for later ranges]\n');
      }
      continue;
    }
    // 确认正文超预算后才截断：先贪心装行，再从尾部回退到能放下一条截断提示为止。
    anyTruncated = true;
    let avail = remaining - block.length;
    let shownCount = 0;
    for (const s of entryLines) {
      if (s.length > avail) break;
      block += s;
      avail -= s.length;
      shownCount++;
    }
    let hint = '';
    for (;;) {
      const lastLine = start + shownCount - 1;
      const shownText = shownCount > 0 ? 'shown lines ' + start + '-' + lastLine : 'shown no lines';
      const more = lastLine < end ? '; ' + (end - lastLine) + ' more line(s) in this item' : '';
      const full = '... [character budget reached: ' + shownText + more + '; remaining items skipped]\n';
      const short = '... [character budget reached]\n';
      const room = remaining - block.length;
      if (full.length <= room) { hint = full; break; }
      if (short.length <= room) { hint = short; break; }
      if (shownCount === 0) break;
      block = block.slice(0, block.length - entryLines[shownCount - 1].length);
      shownCount -= 1;
    }
    chunks.push(block);
    remaining -= block.length;
    shown++;
    if (hint) { chunks.push(hint); remaining -= hint.length; }
    break;
  }
  const skipped = items.length - shown;
  if (skipped > 0) {
    anyTruncated = true;
    const hint = '... [' + skipped + ' remaining item(s) not shown: ' + items.slice(shown).map((x) => x.path).join(', ') + ']\n';
    if (!append(hint)) append('... [' + skipped + ' remaining item(s) not shown]\n');
  }
  const body = chunks.join('');
  const summary = '[read_files: items ' + shown + '/' + items.length + ', chars returned ' + body.length + '/' + maxChars + ', truncated ' + anyTruncated + ']\n';
  const text = summary + body;
  return { text, itemsRequested: items.length, itemsShown: shown, charsReturned: body.length, maxChars, truncated: anyTruncated };
}

export function apply(ctx, config = {}) {
  const dispose = ctx.tools.register({
    name: 'read_files',
    description: 'Read multiple files or line ranges in one call. Use when you need 1-' + DEFAULTS.maxItems + ' files or excerpts; replaces repeated read calls. Returns numbered lines under a total character budget; missing files are reported per item.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          description: 'Files or ranges to read in order, 1-' + DEFAULTS.maxItems + ' items (validated at runtime).',
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              path: { type: 'string', description: 'Absolute path or path relative to cwd.' },
              start: { type: 'integer', description: '1-based first line, >= 1 (default 1; validated at runtime).' },
              end: { type: 'integer', description: '1-based last line, >= start (default start+199, clamped to file length).' },
              label: { type: 'string', description: 'Optional short label shown in the header.' },
            },
            required: ['path'],
          },
        },
        maxChars: { type: 'integer', description: 'Total character budget across all items, ' + DEFAULTS.minChars + '-' + DEFAULTS.hardMaxChars + ' (default ' + DEFAULTS.maxChars + ').' },
        cwd: { type: 'string', description: 'Base directory for relative paths (default: session working directory).' },
      },
      required: ['items'],
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { text: { type: 'string' }, itemsRequested: { type: 'number' }, itemsShown: { type: 'number' }, charsReturned: { type: 'number' }, maxChars: { type: 'number' }, truncated: { type: 'boolean' } } },
      render: (_args, value) => [{ type: 'text', text: value && typeof value.text === 'string' ? value.text : '' }],
    },
    async execute(args, exec) {
      if (args?.cwd === undefined && exec?.agent && args && typeof args === 'object' && !Array.isArray(args)) {
        const directory = ctx.get?.('workingDirectory');
        if (directory) args = { ...args, cwd: await directory.ensure(exec.agent, exec.signal) };
      }
      return readFilesBatch(args);
    },
  });
  if (ctx && typeof ctx.effect === 'function') ctx.effect(() => () => { try { dispose && dispose(); } catch {} });
}

export const __testing = { validateArgs, splitLines, readFilesBatch };
