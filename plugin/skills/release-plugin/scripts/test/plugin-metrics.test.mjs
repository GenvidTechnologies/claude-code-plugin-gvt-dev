import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchIssues, findPluginRoot, parseArgs, previousTag } from '../plugin-metrics.mjs';

const SCRIPT = fileURLToPath(new URL('../plugin-metrics.mjs', import.meta.url));
const REPO = path.resolve(path.dirname(SCRIPT), '../../../..');

const BASE = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'pm-test-'));
after(() => fs.rmSync(BASE, { recursive: true, force: true }));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(BASE, prefix));
}

function write(root, rel, text) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

function git(cwd, ...args) {
  return gitAt(cwd, undefined, ...args);
}

// Runs git with a fixed author and committer date, which a tag takes as its date.
function gitAt(cwd, date, ...args) {
  const env = date ? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : process.env;
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false',
    '-c', 'core.hooksPath=.no-hooks', '-c', 'tag.gpgSign=false', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', env });
}

const GUARD = Array.from({ length: 30 }, (_, i) => `export const rule${i} = ${i};`).join('\n');

function fixture() {
  const repo = tmpDir('pm-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'plugin/.claude-plugin/plugin.json', JSON.stringify({ name: 'demo', version: '1.0.0' }));
  write(repo, 'plugin/package.json', JSON.stringify({ dependencies: { dep: '1.0.0' } }));
  write(repo, 'plugin/skills/one/SKILL.md', '---\nname: one\ndescription: Does one thing.\n---\nalpha beta gamma\n');
  write(repo, 'plugin/agents/helper.md', '---\nname: helper\ndescription: Helps.\n---\nuse gvt-wiki here\n');
  write(repo, 'plugin/hooks/guard.mjs', `${GUARD}\n`);
  write(repo, 'plugin/hooks/hooks.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/ctx.mjs"' }] }] } }));
  write(repo, 'plugin/hooks/ctx.mjs', "process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'ctx ' + process.env.CLAUDE_PLUGIN_ROOT } }));\n");
  write(repo, 'plugin/CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-01-01\n\n- first\n');
  write(repo, 'evals/.claude-plugin/plugin.json', JSON.stringify({ name: 'not-this-one' }));
  git(repo, 'add', '-A');
  gitAt(repo, '2026-01-01T00:00:00Z', 'commit', '-q', '-m', 'one');
  gitAt(repo, '2026-01-01T00:00:00Z', 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
  write(repo, 'plugin/.claude-plugin/plugin.json', JSON.stringify({ name: 'demo', version: '1.1.0' }));
  write(repo, 'plugin/package.json', JSON.stringify({ dependencies: { dep: '1.2.0' } }));
  write(repo, 'plugin/skills/one/SKILL.md', '---\nname: one\ndescription: Does one thing.\n---\nalpha beta delta epsilon zeta\n');
  write(repo, 'plugin/CHANGELOG.md', '# Changelog\n\n## [1.1.0] - 2026-02-01\n\n### Added\n\n- **Guard: a check.**\n\n### Fixed\n\n- a fix\n\n## [1.0.0] - 2026-01-01\n\n- first\n');
  git(repo, 'add', '-A');
  gitAt(repo, '2026-02-01T00:00:00Z', 'commit', '-q', '-m', 'two');
  gitAt(repo, '2026-02-01T00:00:00Z', 'tag', '-a', 'v1.1.0', '-m', 'v1.1.0');
  const sibling = tmpDir('pm-sib-');
  write(sibling, '.claude-plugin/plugin.json', JSON.stringify({ name: 'gvt-wiki', version: '1.0.0' }));
  write(sibling, 'hooks/guard.mjs', `${GUARD}\nexport const extra = 1;\n`);
  const backlog = path.join(sibling, '..', `${path.basename(sibling)}-issues.json`);
  fs.writeFileSync(backlog, JSON.stringify([
    { number: 1, title: 'old', body: '', state: 'OPEN', createdAt: '2020-01-01T00:00:00Z', closedAt: null },
    { number: 2, title: 'new', body: 'Found in the retro of #1.', state: 'OPEN', createdAt: '2026-03-01T00:00:00Z', closedAt: null },
    { number: 3, title: 'in window', body: "A worker's retro filed this.", state: 'CLOSED', createdAt: '2026-01-10T00:00:00Z', closedAt: '2026-01-20T00:00:00Z' },
  ]));
  return { repo, sibling, backlog };
}

function cli(args, cwd) {
  return execFileSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
}

test('parseArgs reads the options and rejects bad ones', () => {
  const o = parseArgs(['v1.0.0', '--sibling', 'a', '--sibling', 'b', '--no-backlog', '--json', '--idle-days', '30']);
  assert.equal(o.tag, 'v1.0.0');
  assert.deepEqual(o.siblings, ['a', 'b']);
  assert.equal(o.backlog, false);
  assert.equal(o.json, true);
  assert.equal(o.idleDays, 30);
  assert.throws(() => parseArgs(['--bogus']), /unknown option/);
  assert.throws(() => parseArgs(['--repo']), /needs a value/);
  assert.throws(() => parseArgs(['--similarity', '2']), /similarity/);
  assert.throws(() => parseArgs(['a', 'b']), /one tag/);
});

test('previousTag picks the next lower semver tag', () => {
  const tags = ['v1.0.0', 'v1.10.0', 'v1.9.2', 'v2.0.0', 'nightly'];
  assert.equal(previousTag(tags, 'v1.10.0'), 'v1.9.2');
  assert.equal(previousTag(tags, 'v2.0.0'), 'v1.10.0');
  assert.equal(previousTag(tags, 'v1.0.0'), null);
  assert.equal(previousTag(tags, 'nightly'), null);
});

test('findPluginRoot prefers the shallowest plugin outside an evals harness', () => {
  assert.equal(findPluginRoot(['plugin/.claude-plugin/plugin.json', 'x-evals/.claude-plugin/plugin.json']), 'plugin');
  assert.equal(findPluginRoot(['.claude-plugin/plugin.json', 'plugin/.claude-plugin/plugin.json']), '');
  assert.equal(findPluginRoot(['README.md']), null);
});

test('the CLI computes metrics 1 to 5 for a tag of a fixture repository', () => {
  const { repo, sibling, backlog } = fixture();
  const before = git(repo, 'status', '--porcelain');
  const out = path.join(repo, '..', `${path.basename(repo)}-out`);
  const r = JSON.parse(cli(['v1.1.0', '--repo', repo, '--sibling', sibling, '--backlog-file', backlog, '--json', '--out-dir', out]));
  assert.equal(r.plugin.name, 'demo');
  assert.equal(r.plugin.root, 'plugin');
  assert.equal(r.previous.tag, 'v1.0.0');
  // 1. Weight, with the SessionStart hook's additionalContext.
  assert.equal(r.metrics.weight.totals.skill.words, 13);
  assert.equal(r.metrics.weight.alwaysLoaded.descriptions.entries, 2);
  // The hook prints its plugin root, which is measured as the placeholder.
  assert.equal(r.metrics.weight.alwaysLoaded.sessionStart[0].chars, 'ctx ${CLAUDE_PLUGIN_ROOT}'.length);
  // 2. Prose versus code, and the word diff since v1.0.0.
  assert.deepEqual(r.metrics.proseCode.wordDiff, { added: 3, removed: 1, net: 2 });
  assert.equal(r.metrics.proseCode.code.hook.lines, 31);
  // 3. Change mix.
  assert.deepEqual(r.metrics.changeMix.byKind, { Added: 1, Fixed: 1 });
  assert.equal(r.metrics.changeMix.guards, 1);
  // 4. Coupling.
  assert.deepEqual(r.metrics.coupling.references['gvt-wiki'], { files: 1, mentions: 1 });
  assert.equal(r.metrics.coupling.nearDuplicates.length, 1);
  assert.equal(r.metrics.coupling.nearDuplicates[0].sibling, 'gvt-wiki');
  assert.equal(r.metrics.coupling.nearDuplicates[0].path, 'hooks/guard.mjs');
  assert.deepEqual(r.metrics.coupling.pinChanges, [{ pin: 'npm:dep', from: '1.0.0', to: '1.2.0' }]);
  // 5. Backlog.
  assert.equal(r.metrics.backlog.openAtEnd, 1);
  assert.equal(r.metrics.backlog.openAtStart, 1);
  assert.deepEqual([r.metrics.backlog.opened, r.metrics.backlog.closed, r.metrics.backlog.openedFromRetro], [1, 1, 1]);
  assert.deepEqual(r.metrics.coupling.siblings, [{ name: 'gvt-wiki', commit: null }]);
  // The comparison with the previous tag.
  const skill = r.comparison.find((c) => c.metric === 'Skill words');
  assert.deepEqual([skill.previous, skill.current, skill.change], [11, 13, 2]);
  // Both files are written, and the repository is untouched.
  assert.ok(fs.existsSync(path.join(out, 'v1.1.0.json')));
  assert.match(fs.readFileSync(path.join(out, 'v1.1.0.md'), 'utf8'), /## 5\. Backlog/);
  assert.equal(git(repo, 'status', '--porcelain'), before);
});

test('the CLI reports what it could not measure', () => {
  const { repo } = fixture();
  const md = cli(['v1.0.0', '--repo', repo, '--no-backlog', '--no-hooks'], repo);
  assert.match(md, /Previous: none/);
  assert.match(md, /## Not measured/);
  assert.match(md, /no --sibling checkout given/);
  assert.match(md, /--no-backlog/);
  assert.match(md, /hooks not run/);
});

// The acceptance criterion: the script runs on v6.5.0 and on an older tag,
// across the move of the plugin root to plugin/ in v3.0. A shallow clone has
// no tags, so the test skips there.
const hasTag = (t) => {
  try {
    execFileSync('git', ['rev-parse', '-q', '--verify', `refs/tags/${t}`], { cwd: REPO, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

for (const [tag, root] of [['v6.5.0', 'plugin'], ['v2.0.1', '']]) {
  test(`the CLI runs on this repository's ${tag}`, { skip: !hasTag(tag) && `no ${tag} tag in this clone` }, () => {
    const r = JSON.parse(cli([tag, '--repo', REPO, '--no-backlog', '--no-hooks', '--previous', 'none', '--json'], REPO));
    assert.equal(r.plugin.root, root);
    assert.ok(r.metrics.weight.totals.skill.files >= 10);
    assert.ok(r.metrics.weight.totals.skill.words > 10000);
    assert.ok(r.metrics.proseCode.codeLines > 1000);
  });
}

test('fetchIssues reads every issue, then the activity of the open ones in aliased batches', () => {
  const list = Array.from({ length: 45 }, (_, k) => ({ number: k + 1, title: '', body: '', state: 'OPEN', createdAt: '2026-01-01T00:00:00Z', closedAt: null }));
  list.push({ number: 99, title: '', body: '', state: 'CLOSED', createdAt: '2026-01-01T00:00:00Z', closedAt: '2026-01-02T00:00:00Z' });
  const queries = [];
  const gh = (args, input) => {
    if (args[0] === 'issue') {
      assert.deepEqual(args.slice(0, 5), ['issue', 'list', '--repo', 'o/r', '--state']);
      return JSON.stringify(list);
    }
    assert.deepEqual(args, ['api', 'graphql', '--input', '-']);
    const { query } = JSON.parse(input);
    queries.push(query);
    assert.match(query, /repository\(owner: "o", name: "r"\)/);
    const nums = [...query.matchAll(/i(\d+): issue\(number: \1\)/g)].map((m) => Number(m[1]));
    const repository = Object.fromEntries(nums.map((n) => [`i${n}`, {
      comments: { nodes: [{ createdAt: '2026-01-05T00:00:00Z', body: `c${n}` }] },
      timelineItems: { nodes: [{ __typename: 'CrossReferencedEvent', createdAt: '2026-01-06T00:00:00Z' }] },
    }]));
    return JSON.stringify({ data: { repository } });
  };
  const issues = fetchIssues('o/r', '2026-02-01T00:00:00Z', gh);
  assert.equal(queries.length, 2);
  assert.equal([...queries[0].matchAll(/: issue\(/g)].length, 40);
  assert.equal([...queries[1].matchAll(/: issue\(/g)].length, 5);
  assert.ok(!queries.join('').includes('i99:'), 'an issue closed at the date is not read');
  const i45 = issues.find((i) => i.number === 45);
  assert.deepEqual(i45.comments, [{ createdAt: '2026-01-05T00:00:00Z', body: 'c45' }]);
  assert.deepEqual(i45.timeline, [{ type: 'CrossReferencedEvent', createdAt: '2026-01-06T00:00:00Z' }]);
  assert.equal(issues.find((i) => i.number === 99).comments, undefined);
});

test('the CLI lists a failing SessionStart hook as not measured', () => {
  const { repo } = fixture();
  write(repo, 'plugin/hooks/ctx.mjs', "process.stderr.write('boom'); process.exit(3);\n");
  git(repo, 'commit', '-q', '-am', 'break the hook');
  git(repo, 'tag', '-a', 'v1.2.0', '-m', 'v1.2.0');
  const r = JSON.parse(cli(['v1.2.0', '--repo', repo, '--no-backlog', '--json'], repo));
  assert.match(r.metrics.weight.alwaysLoaded.sessionStart[0].error, /exit 3: boom/);
  assert.ok(r.unavailable.some((u) => /SessionStart .* failed: exit 3/.test(u)));
});

test('the CLI refuses a sibling inside the measured repository', () => {
  const { repo } = fixture();
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, 'v1.1.0', '--repo', repo, '--sibling', path.join(repo, 'plugin'), '--no-backlog'], { stdio: 'pipe' }),
    (e) => e.status === 1 && /inside the measured repository/.test(String(e.stderr)));
});

test("the word diff follows the plugin root's move to plugin/ (v2.0.1 to v3.0.0)", { skip: !(hasTag('v2.0.1') && hasTag('v3.0.0')) && 'no v2.0.1 or v3.0.0 tag in this clone' }, () => {
  const r = JSON.parse(cli(['v3.0.0', '--repo', REPO, '--previous', 'v2.0.1', '--no-backlog', '--no-hooks', '--json'], REPO));
  assert.equal(r.plugin.root, 'plugin');
  // A moved file that the diff did not map would count as all added and all removed.
  assert.ok(r.metrics.proseCode.wordDiff.removed < r.metrics.proseCode.wordDiff.added / 10, JSON.stringify(r.metrics.proseCode.wordDiff));
  assert.ok(r.metrics.proseCode.wordDiff.added > 1000);
});
