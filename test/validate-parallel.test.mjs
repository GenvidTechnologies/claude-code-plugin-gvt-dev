// Tests .github/scripts/validate-parallel.mjs, which runs the steps of
// commands.validate in parallel. The script must run every step of the chain, run
// every test once, and report a failure without stopping the other steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SHARDS, SPLIT, expandStep, parseChain, runPool, shardPattern, testCounts,
} from '../.github/scripts/validate-parallel.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHAIN = JSON.parse(readFileSync(join(ROOT, '.gvt-agent.json'), 'utf8')).commands.validate;
const list = (dir) => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.test.mjs')).sort();

test('parseChain keeps every step of the real chain and runs npm ci as setup', () => {
  const { setup, steps } = parseChain(CHAIN);
  assert.equal(setup.length, 1);
  assert.equal(setup.length + steps.length, CHAIN.split(' && ').length);
});

test('parseChain refuses a chain that it cannot split', () => {
  for (const bad of ['a || b', 'a; b', 'a & b', 'a && ', 'a "x && y"']) {
    assert.throws(() => parseChain(bad), /commands\.validate/, bad);
  }
  assert.deepEqual(parseChain('a > /dev/null && b').steps, ['a > /dev/null', 'b']);
});

test('the real chain holds the step that expandStep splits, and no test file is lost', () => {
  const expanded = parseChain(CHAIN).steps.map((s) => expandStep(s, list)).filter((e) => e.length > 1);
  assert.equal(expanded.length, 1);
  const count = (f) => expanded[0].filter((s) => s.split(' ').includes(`${SPLIT.dir}/${f}`)).length;
  for (const f of list(SPLIT.dir)) assert.equal(count(f), SPLIT.files.includes(f) ? SHARDS : 1, f);
});

test('expandStep leaves another step unchanged and refuses a missing split file', () => {
  assert.deepEqual(expandStep('node --test test/a.test.mjs', list), ['node --test test/a.test.mjs']);
  assert.throws(() => expandStep(`node --test ${SPLIT.dir}/*.test.mjs`, () => ['a.test.mjs']), /is not in/);
});

test('each title is in exactly one shard', () => {
  const patterns = Array.from({ length: SHARDS }, (_, r) => new RegExp(shardPattern(r)));
  for (let n = 1; n <= 200; n++) {
    assert.equal(patterns.filter((p) => p.test('x'.repeat(n))).length, 1, `length ${n}`);
  }
});

test('node runs each test of a file in exactly one shard', () => {
  const dir = mkdtempSync(join(tmpdir(), 'validate-parallel-test-'));
  try {
    const titles = Array.from({ length: 7 }, (_, i) => 'abcdefg'.slice(0, i + 1));
    const file = join(dir, 'fixture.test.mjs');
    writeFileSync(file, ["import { test } from 'node:test';", ...titles.map((t) => `test('${t}', () => {});`)].join('\n'));
    // A child node --test reports to this runner instead of stdout while this variable is set.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const ran = Array.from({ length: SHARDS }, (_, r) => {
      const args = ['--test', '--test-reporter=tap', `--test-name-pattern=${shardPattern(r)}`, file];
      const out = spawnSync(process.execPath, args, { encoding: 'utf8', env }).stdout;
      return [...out.matchAll(/^\s*ok \d+ - ([a-g]+)\r?$/gm)].map((m) => m[1]);
    });
    for (const names of ran) assert.ok(names.length < titles.length, `a shard ran every test: ${names}`);
    assert.deepEqual(ran.flat().sort(), titles);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a split file holds only top-level tests, which a name pattern selects one by one', () => {
  for (const f of SPLIT.files) {
    const text = readFileSync(join(ROOT, SPLIT.dir, f), 'utf8');
    assert.match(text, /^test\(/m, f);
    assert.doesNotMatch(text, /\bt\.test\(|\bdescribe\(|\bsuite\(|^[ \t]+(?:await )?test\(/m, f);
  }
});

test('testCounts reads the last totals of a report and is null without one', () => {
  assert.deepEqual(testCounts('x tests 1\nx fail 0\n\u2139 tests 12\r\n\u2139 fail 2\r\n'), { tests: 12, fail: 2 });
  assert.equal(testCounts('no report'), null);
});

test('runPool runs every job after a failure and stays under the limit', async () => {
  let active = 0;
  let peak = 0;
  const seen = await runPool([1, 0, 0, 0, 0], 2, async (code, i) => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setImmediate(r));
    active--;
    return `${i}:${code}`;
  });
  assert.deepEqual(seen, ['0:1', '1:0', '2:0', '3:0', '4:0']);
  assert.equal(peak, 2);
});
