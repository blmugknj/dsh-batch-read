import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, validateArgs, splitLines, readFilesBatch, apply } from '../index.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(dir, 'fixtures', 'sample.txt');

test('validateArgs accepts valid items and defaults', () => {
  const out = validateArgs({ items: [{ path: 'a.txt' }, { path: 'b.txt', start: 2, end: 4, label: 'B' }], cwd: dir });
  assert.equal(out.items.length, 2);
  assert.equal(out.items[0].start, 1);
  assert.equal(out.maxChars, DEFAULTS.maxChars);
  assert.equal(out.cwd, dir);
});
test('validateArgs rejects bad input', () => {
  assert.throws(() => validateArgs({}), /items must be a non-empty array/);
  assert.throws(() => validateArgs({ items: [] }), /at least 1|non-empty/);
  assert.throws(() => validateArgs({ items: Array.from({ length: 33 }, (_, i) => ({ path: i + '.txt' })) }), /at most 32/);
  assert.throws(() => validateArgs({ items: [{ path: 'a', start: 0 }] }), /start must be a positive integer/);
  assert.throws(() => validateArgs({ items: [{ path: 'a', start: 5, end: 3 }] }), /end must be a positive integer >= start/);
  assert.throws(() => validateArgs({ items: [{ path: 'a' }], maxChars: 1 }), /maxChars/);
  assert.throws(() => validateArgs({ items: [{ path: 'a' }], maxChars: 100 }), /between 200/);
});
test('splitLines handles CRLF, trailing newline and empty files', () => {
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b']);
  assert.deepEqual(splitLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(splitLines('a\n\n'), ['a', '']);
});
test('readFilesBatch reads multiple files and ranges in one call', async () => {
  const out = await readFilesBatch({ items: [{ path: fixture, start: 2, end: 3, label: 'sample' }], cwd: dir });
  assert.equal(out.itemsShown, 1);
  assert.equal(out.truncated, false);
  assert.match(out.text, /sample .*lines 2-3 of 4/);
  assert.match(out.text, /2: beta/);
  assert.match(out.text, /3: gamma/);
  assert.doesNotMatch(out.text, /1: alpha/);
  assert.match(out.text, /^\[read_files: items 1\/1/);
});
test('readFilesBatch clamps end beyond EOF and reports empty files and missing files per item', async () => {
  const out = await readFilesBatch({ items: [{ path: fixture, start: 3, end: 99 }, { path: 'missing-file.bin' }], cwd: dir });
  assert.equal(out.itemsShown, 2);
  assert.match(out.text, /lines 3-4 of 4/);
  assert.match(out.text, /ERROR: .*ENOENT|ERROR:/);
  assert.equal(out.text.includes('missing-file.bin'), true);
});
test('readFilesBatch reports start beyond EOF instead of clamping to last line', async () => {
  const out = await readFilesBatch({ items: [{ path: fixture, start: 99, end: 120 }], cwd: dir });
  assert.equal(out.itemsShown, 1);
  assert.equal(out.truncated, true);
  assert.match(out.text, /requested from line 99 of 4; start beyond EOF/);
  assert.doesNotMatch(out.text, /4: delta/);
});
test('readFilesBatch respects the total character budget and reports skipped items', async () => {
  const big = 'x'.repeat(500);
  const calls = {};
  const fake = async (p) => { calls[p] = (calls[p] || 0) + 1; return big + '\n' + big + '\n'; };
  const out = await readFilesBatch({ items: [{ path: 'a' }, { path: 'b' }, { path: 'c' }], cwd: dir, maxChars: 350 }, { readFile: fake });
  assert.equal(out.truncated, true);
  assert.ok(out.text.length <= 350 + 140, 'summary overhead is small');
  assert.match(out.text, /not shown|budget reached/);
});
test('default max lines per item is bounded and marks truncated', async () => {
  const lines = Array.from({ length: 260 }, (_, i) => 'L' + (i + 1)).join('\n') + '\n';
  const out = await readFilesBatch({ items: [{ path: 'big.txt' }], maxChars: 60000 }, { readFile: async () => lines });
  assert.equal(out.truncated, true);
  assert.match(out.text, /lines 1-200 of 260/);
  assert.doesNotMatch(out.text, /201: L201/);
});
test('readFilesBatch never exceeds maxChars on errors, empty files or long headers', async () => {
  const missing = async (p) => { throw new Error('ENOENT: no such file or directory, open ' + p); };
  const out1 = await readFilesBatch({ items: Array.from({ length: 5 }, (_, i) => ({ path: 'missing-' + i + '.txt' })), maxChars: 200 }, { readFile: missing });
  assert.ok(out1.charsReturned <= out1.maxChars);
  assert.equal(out1.truncated, true);
  assert.ok(out1.itemsShown < 5);
  const empty = async () => '';
  const out2 = await readFilesBatch({ items: Array.from({ length: 12 }, (_, i) => ({ path: 'empty-' + i + '.txt' })), maxChars: 200 }, { readFile: empty });
  assert.ok(out2.charsReturned <= out2.maxChars);
  assert.equal(out2.truncated, true);
  const out3 = await readFilesBatch({ items: [{ path: 'x'.repeat(400) + '.txt' }], maxChars: 200 }, { readFile: async () => 'hello\n' });
  assert.ok(out3.charsReturned <= out3.maxChars);
  assert.equal(out3.truncated, true);
  assert.equal(out3.itemsShown, 0);
});
test('tool schemas stay within the DSH 0.4.0 raw JSON Schema subset', () => {
  let def = null;
  apply({ tools: { register(d) { def = d; return () => {}; } }, effect() {} }, {});
  const allowed = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples']);
  const bad = [];
  const walk = (s, p) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return;
    for (const k of Object.keys(s)) if (!allowed.has(k)) bad.push(p + '.' + k);
    if (s.properties) for (const [k, v] of Object.entries(s.properties)) walk(v, p + '.properties.' + k);
    if (s.items) walk(s.items, p + '.items');
  };
  walk(def.parameters, 'parameters');
  walk(def.output.schema, 'output.schema');
  assert.deepEqual(bad, []);
});
test('apply registers read_files with execute and disposer', async () => {
  let def = null; let disposed = 0;
  const ctx = { tools: { register(d) { def = d; return () => { disposed++; }; } }, effect(fn) { fn(); } };
  apply(ctx, {});
  assert.equal(def.name, 'read_files');
  assert.equal(typeof def.execute, 'function');
  ctx.get = key => key === 'workingDirectory' ? { ensure: async () => dir } : undefined;
  const session = await def.execute({ items: [{ path: 'fixtures/sample.txt' }] }, { agent: {} });
  assert.match(session.text, /1: alpha/);
  const out = await def.execute({ items: [{ path: 'sample.txt' }], cwd: path.dirname(fixture) }, { agent: {} });
  assert.match(out.text, /1: alpha/);
  assert.equal(typeof def.output.render, 'function');
  assert.match(def.output.render({}, out)[0].text, /alpha/);
  assert.equal(disposed, 0);
});

test('content that fits exactly is not truncated by a hint reservation', async () => {
  const x80 = 'x'.repeat(80);
  const fit = await readFilesBatch({ items: [{ path: 'a' }], maxChars: 200 }, { readFile: async () => [x80, x80].join('\n') + '\n' });
  assert.equal(fit.truncated, false);
  assert.equal(fit.charsReturned, 195);
  assert.ok(fit.text.includes('2: ' + x80), 'second line must be present');
  const x84 = 'x'.repeat(84);
  const over = await readFilesBatch({ items: [{ path: 'b' }], maxChars: 200 }, { readFile: async () => [x84, x84].join('\n') + '\n' });
  assert.equal(over.truncated, true);
  assert.ok(over.charsReturned <= 200);
  assert.match(over.text, /character budget reached/);
});

test('truncation hints say what was shown (budget and default line cap)', async () => {
  const lines = Array.from({ length: 40 }, (_, i) => 'L' + (i + 1) + ' ' + 'x'.repeat(60)).join('\n') + '\n';
  const out = await readFilesBatch({ items: [{ path: 'many.txt' }], maxChars: 400 }, { readFile: async () => lines });
  assert.equal(out.truncated, true);
  assert.ok(out.charsReturned <= out.maxChars);
  assert.match(out.text, /character budget reached/);
  const wideLines = Array.from({ length: 260 }, (_, i) => 'W' + (i + 1)).join('\n') + '\n';
  const wide = await readFilesBatch({ items: [{ path: 'wide.txt' }], maxChars: 60000 }, { readFile: async () => wideLines });
  assert.equal(wide.truncated, true);
  assert.match(wide.text, /default limit: only lines 1-200 of 260 shown/);
});
test('large CRLF ranges keep exact counts and lone CR', async () => {
  const src = 'a\r\n'.repeat(20000) + 'tail\r';
  const out = await readFilesBatch({ items: [{ path: 'a', start: 20000 }] }, { readFile: async () => src });
  assert.match(out.text, /lines 20000-20001 of 20001/);
  assert.ok(out.text.endsWith('20000: a\n20001: tail\r\n'));
});
