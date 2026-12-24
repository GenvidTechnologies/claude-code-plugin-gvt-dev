// Runs the steps of commands.validate in parallel and reports every failure.
//
// Usage, from Git Bash or a POSIX shell, in any folder of the repository:
//   node .github/scripts/validate-parallel.mjs
//
// The steps come from .gvt-agent.json, so this script has no step list of its own.
// The `npm ci` step runs first, alone. The others run at most MAX_JOBS at a time.
// Exit 0: every step passed. Exit 1: a step failed. Exit 2: the chain has a form
// that this script cannot split.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MAX_JOBS = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)));

// Test files that start a whole audit in most tests. node --test runs the tests of
// one file one after another, so each of these files runs as SHARDS processes.
// They hold no nested test: a name pattern on a subtest would select its parent too.
export const SPLIT = {
  dir: 'plugin/skills/audit-conventions/scripts/test',
  files: ['hygiene-wiring.test.mjs', 'path-overrides-wiring.test.mjs'],
};
export const SHARDS = 3;

// Selects the test titles whose length modulo SHARDS is `rest`. Each title has
// one length, so it is in exactly one shard. node also matches the pattern against
// its root test, as `<root>` and as an empty name, and a match there selects every
// test of the file, so the pattern excludes both.
export const shardPattern = (rest) => `^(?!$|<root>$)(?:.{${SHARDS}})*.{${rest}}$`;

// Splits the && chain. Throws on another shell operator between commands, because
// the pieces would then not be independent commands.
export function parseChain(chain) {
  if (/\|\||;|(^|[^&])&([^&]|$)|["'`]/.test(chain)) {
    throw new Error('commands.validate holds a quote or an operator other than && and cannot be split');
  }
  const steps = chain.split('&&').map((s) => s.trim());
  if (steps.some((s) => !s)) throw new Error('commands.validate holds an empty step');
  const isSetup = (s) => s.startsWith('npm ci ');
  return { setup: steps.filter(isSetup), steps: steps.filter((s) => !isSetup(s)) };
}

// Replaces the glob step over SPLIT.dir with the shards of the slow files and one
// step for the other files. Any other step stays as it is.
export function expandStep(step, listFiles) {
  if (step !== `node --test ${SPLIT.dir}/*.test.mjs`) return [step];
  const files = listFiles(SPLIT.dir);
  for (const f of SPLIT.files) if (!files.includes(f)) throw new Error(`${f} is not in ${SPLIT.dir}`);
  const shards = SPLIT.files.flatMap((f) =>
    Array.from({ length: SHARDS }, (_, r) => `node --test --test-name-pattern='${shardPattern(r)}' ${SPLIT.dir}/${f}`));
  const others = files.filter((f) => !SPLIT.files.includes(f)).map((f) => `${SPLIT.dir}/${f}`);
  return [...shards, `node --test ${others.join(' ')}`];
}

// Reads `tests N` and `fail N` from a node --test report. null when there is none.
export function testCounts(log) {
  const last = (key) => [...log.matchAll(new RegExp(`^\\S+ ${key} (\\d+)\\r?$`, 'gm'))].at(-1);
  const tests = last('tests');
  const fail = last('fail');
  return tests && fail ? { tests: Number(tests[1]), fail: Number(fail[1]) } : null;
}

// Runs every job, at most `max` at a time. A failed job does not stop the others.
export async function runPool(jobs, max, run) {
  const results = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await run(jobs[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(max, jobs.length) }, worker));
  return results;
}

// On Windows, node resolves a bare `bash` to WSL, so use the bash beside git.
function bashPath() {
  if (process.platform !== 'win32') return 'bash';
  const r = spawnSync('git', ['--exec-path'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('git --exec-path failed, so Git Bash cannot be found');
  return resolve(r.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe');
}

function runStep(bash, step) {
  return new Promise((done) => {
    const start = Date.now();
    const chunks = [];
    const child = spawn(bash, ['-c', step], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));
    const end = (code, extra = '') => done({
      step, code, seconds: (Date.now() - start) / 1000, log: Buffer.concat(chunks).toString('utf8') + extra,
    });
    child.on('error', (e) => end(-1, String(e)));
    child.on('close', (code) => end(code ?? -1));
  });
}

async function main() {
  const { readdirSync } = await import('node:fs');
  const config = JSON.parse(readFileSync(join(ROOT, '.gvt-agent.json'), 'utf8'));
  let chain, steps, bash;
  try {
    chain = parseChain(config.commands.validate);
    const list = (dir) => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.test.mjs')).sort();
    steps = chain.steps.flatMap((s) => expandStep(s, list));
    bash = bashPath();
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  const logs = mkdtempSync(join(tmpdir(), 'validate-parallel-'));
  const start = Date.now();
  let n = 0;
  const report = (r) => {
    const file = join(logs, `${++n}.log`);
    writeFileSync(file, r.log);
    const c = testCounts(r.log);
    const counts = c ? ` tests ${c.tests}, fail ${c.fail}` : '';
    const name = r.step.length > 110 ? `${r.step.slice(0, 107)}...` : r.step;
    console.log(`${r.code === 0 ? 'ok  ' : 'FAIL'} ${r.seconds.toFixed(1)}s${counts} :: ${name}`);
    if (r.code !== 0) console.log(`     exit ${r.code}, log: ${file}\n${r.log.trimEnd().split('\n').slice(-40).join('\n')}`);
    return r;
  };
  for (const s of chain.setup) if (report(await runStep(bash, s)).code !== 0) return 1;
  const results = await runPool(steps, MAX_JOBS, async (s) => report(await runStep(bash, s)));
  const failed = results.filter((r) => r.code !== 0).length;
  const tests = results.reduce((t, r) => t + (testCounts(r.log)?.tests ?? 0), 0);
  console.log(`${results.length} steps, ${failed} failed, ${tests} tests, ${((Date.now() - start) / 1000).toFixed(0)}s. Logs: ${logs}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
