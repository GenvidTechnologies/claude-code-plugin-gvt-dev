#!/usr/bin/env node
// Release metrics of a Claude Code plugin at a git tag (GenvidTechnologies/claude-code-plugin-gvt-dev#1196).
//
// Usage:
//   node plugin-metrics.mjs <tag> [options]
//
// Options:
//   --repo <dir>          The plugin's git repository (default: the current folder).
//   --previous <tag>      The tag to compare with (default: the next lower vX.Y.Z tag). `none` for no comparison.
//   --plugin-root <path>  The plugin root inside the repository (default: the folder of .claude-plugin/plugin.json at the tag).
//   --sibling <dir>       A checkout of another plugin, for the near-duplicate check. Repeatable.
//   --plugin-names <a,b>  The other plugin names to count in shipped text (default: the siblings' names
//                         and gvt-dev, gvt-wiki, gvt-fleet, gvt-construct3, less this plugin's own name).
//   --github <owner/repo> The issue tracker of metric 5 (default: from the origin remote).
//   --backlog-file <f>    Read the issues of metric 5 from a JSON file instead of GitHub.
//   --no-backlog          Skip metric 5.
//   --no-hooks            Do not run the SessionStart hooks.
//   --idle-days <n>       Idle days after which an open issue counts as stale (default 90).
//   --similarity <x>      Near-duplicate threshold, 0 to 1 (default 0.8).
//   --json                Print JSON instead of Markdown.
//   --out-dir <dir>       Also write <tag>.json and <tag>.md there.
//
// The tag is checked out into a temporary folder through a temporary index, so
// the repository's index and working tree are not touched.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  backlogMetrics, changeMix, classify, collectPins, compareHeadlines, headline, isOpenAt,
  nearDuplicates, pinChanges, pluginReferences, proseCodeMetrics, PROSE_KINDS,
  renderMarkdown, weightMetrics, wordDiffCounts,
} from './lib/metrics.mjs';

const DEFAULT_PLUGINS = ['gvt-dev', 'gvt-wiki', 'gvt-fleet', 'gvt-construct3'];
const TEXT_EXT = /\.(md|mjs|cjs|js|ts|sh|ps1|py|json|txt|ya?ml)$/;

export function parseArgs(argv) {
  const o = { siblings: [], backlog: true, hooks: true, idleDays: 90, similarity: 0.8, json: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '--repo': o.repo = val(); break;
      case '--previous': o.previous = val(); break;
      case '--plugin-root': o.pluginRoot = val(); break;
      case '--sibling': o.siblings.push(val()); break;
      case '--plugin-names': o.pluginNames = val().split(',').map((s) => s.trim()).filter(Boolean); break;
      case '--github': o.github = val(); break;
      case '--backlog-file': o.backlogFile = val(); break;
      case '--no-backlog': o.backlog = false; break;
      case '--no-hooks': o.hooks = false; break;
      case '--idle-days': o.idleDays = Number(val()); break;
      case '--similarity': o.similarity = Number(val()); break;
      case '--json': o.json = true; break;
      case '--out-dir': o.outDir = val(); break;
      case '-h': case '--help': o.help = true; break;
      default:
        if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
        rest.push(a);
    }
  }
  if (rest.length > 1) throw new Error('give one tag');
  o.tag = rest[0];
  if (!Number.isFinite(o.idleDays) || o.idleDays < 0) throw new Error('--idle-days needs a number');
  if (!(o.similarity > 0 && o.similarity <= 1)) throw new Error('--similarity needs a number in (0, 1]');
  return o;
}

function git(repo, args, opts = {}) {
  return execFileSync('git', args, { cwd: repo, maxBuffer: 1 << 30, encoding: 'utf8', ...opts });
}

function refDate(repo, ref) {
  const tagged = git(repo, ['for-each-ref', '--format=%(creatordate:iso-strict)', `refs/tags/${ref}`]).trim();
  return new Date(tagged || git(repo, ['log', '-1', '--format=%cI', ref]).trim()).toISOString();
}

function semver(t) {
  const m = t.match(/^v(\d+)\.(\d+)\.(\d+)$/);
  return m ? [+m[1], +m[2], +m[3]] : null;
}

export function previousTag(tags, tag) {
  const cur = semver(tag);
  if (!cur) return null;
  const lower = tags.map((t) => [t, semver(t)]).filter(([, v]) => v)
    .filter(([, v]) => v[0] < cur[0] || (v[0] === cur[0] && (v[1] < cur[1] || (v[1] === cur[1] && v[2] < cur[2]))))
    .sort(([, a], [, b]) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
  return lower.length ? lower[0][0] : null;
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

// The folder that holds .claude-plugin/plugin.json, preferring the shallowest
// one outside an evals harness. '' is the repository root.
export function findPluginRoot(paths) {
  const roots = paths
    .filter((f) => /(^|\/)\.claude-plugin\/plugin\.json$/.test(f) && !/(^|\/)[^/]*evals?[^/]*\//.test(f))
    .map((f) => f.replace(/\.claude-plugin\/plugin\.json$/, '').replace(/\/$/, ''))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length);
  return roots.length ? roots[0] : null;
}

function readTree(dir, root) {
  const abs = root ? path.join(dir, root) : dir;
  return walk(abs).filter((rel) => TEXT_EXT.test(rel)).map((rel) => ({ rel, text: fs.readFileSync(path.join(abs, rel), 'utf8') }));
}

function readJson(files, rel) {
  const f = files.find((x) => x.rel === rel);
  if (!f) return null;
  try {
    return JSON.parse(f.text);
  } catch {
    return null;
  }
}

// Checks out `ref` into `dest` through a temporary index.
function materialize(repo, ref, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dest, '..', `${path.basename(dest)}.index`) };
  git(repo, ['read-tree', ref], { env });
  git(repo, ['checkout-index', '-a', `--prefix=${dest.split(path.sep).join('/')}/`], { env });
}

function runSessionStart(pluginDir, files) {
  const hooks = readJson(files, 'hooks/hooks.json');
  const out = [];
  for (const group of hooks?.hooks?.SessionStart || []) {
    for (const h of group.hooks || []) {
      if (h.type !== 'command') continue;
      const root = pluginDir.split(path.sep).join('/');
      const command = h.command.replaceAll('${CLAUDE_PLUGIN_ROOT}', root);
      const r = spawnSync(command, {
        shell: true,
        cwd: pluginDir,
        input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'plugin-metrics', cwd: pluginDir }),
        env: { ...process.env, CLAUDE_PLUGIN_ROOT: root },
        encoding: 'utf8',
        timeout: 15000,
      });
      let output = r.stdout || '';
      try {
        const j = JSON.parse(output);
        if (typeof j?.hookSpecificOutput?.additionalContext === 'string') output = j.hookSpecificOutput.additionalContext;
      } catch { /* plain text output is added to the context as is */ }
      // A hook can print its own path. The temporary checkout's path differs
      // by machine, so it is measured as the placeholder it stands for.
      for (const p of [pluginDir, root, pluginDir.split(path.sep).join('\\')]) output = output.split(p).join('${CLAUDE_PLUGIN_ROOT}');
      const error = r.error ? r.error.message : r.status !== 0 ? `exit ${r.status}: ${(r.stderr || '').trim().slice(0, 200)}` : undefined;
      out.push({ command: h.command, output, ...(error ? { error } : {}) });
    }
  }
  return out;
}

function snapshot(repo, ref, tmp, opts) {
  const dir = path.join(tmp, ref.replace(/[^\w.-]/g, '_'));
  materialize(repo, ref, dir);
  const root = opts.pluginRoot ?? findPluginRoot(walk(dir));
  if (root == null) throw new Error(`no .claude-plugin/plugin.json at ${ref}`);
  const files = readTree(dir, root);
  const pluginJson = readJson(files, '.claude-plugin/plugin.json') || {};
  return {
    ref,
    root,
    dir: root ? path.join(dir, root) : dir,
    files,
    name: pluginJson.name || path.basename(path.resolve(repo)),
    version: pluginJson.version || null,
    pins: collectPins({ packageJson: readJson(files, 'package.json'), pluginJson, mcpJson: readJson(files, '.mcp.json') }),
    date: refDate(repo, ref),
  };
}

function originRepo(repo) {
  try {
    const url = git(repo, ['remote', 'get-url', 'origin'], { stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const m = url.match(/github\.com[:/]([^/]+\/[^/.]+?)(\.git)?$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function ghCli(args, input) {
  return execFileSync('gh', args, { maxBuffer: 1 << 30, encoding: 'utf8', input });
}

// Every issue of the repository, with comments and activity events for the
// issues open at `end`, which are the only ones whose last activity is used.
// The last 50 comments and events are read. For a past `end`, an issue with
// more than 50 later ones loses its earlier activity, and its idle time is
// overstated. `gh` is injected for the tests.
export function fetchIssues(repo, end, gh = ghCli) {
  const issues = JSON.parse(gh(['issue', 'list', '--repo', repo, '--state', 'all', '-L', '100000',
    '--json', 'number,title,body,state,createdAt,closedAt']));
  const [owner, name] = repo.split('/');
  const open = issues.filter((i) => isOpenAt(i, end));
  const byNumber = new Map(issues.map((i) => [i.number, i]));
  for (let k = 0; k < open.length; k += 40) {
    const batch = open.slice(k, k + 40);
    const fields = batch.map((i) => `i${i.number}: issue(number: ${i.number}) {
      comments(last: 50) { nodes { createdAt body } }
      timelineItems(last: 50, itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT, REFERENCED_EVENT]) {
        nodes { __typename ... on CrossReferencedEvent { createdAt } ... on ConnectedEvent { createdAt } ... on ReferencedEvent { createdAt } }
      }
    }`).join('\n');
    const query = `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields} } }`;
    const data = JSON.parse(gh(['api', 'graphql', '--input', '-'], JSON.stringify({ query })));
    for (const [key, v] of Object.entries(data.data.repository)) {
      const i = byNumber.get(Number(key.slice(1)));
      if (!i || !v) continue;
      i.comments = v.comments.nodes;
      i.timeline = v.timelineItems.nodes.map((n) => ({ type: n.__typename, createdAt: n.createdAt }));
    }
  }
  return issues;
}

export function run(o) {
  const repo = path.resolve(o.repo || '.');
  if (!o.tag) throw new Error('usage: node plugin-metrics.mjs <tag> [options]; see the header of the script');
  const unavailable = [];
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'plugin-metrics-'));
  try {
    const cur = snapshot(repo, o.tag, tmp, o);
    const tags = git(repo, ['tag', '--list']).split('\n').map((s) => s.trim()).filter(Boolean);
    const prevRef = o.previous === 'none' ? null : o.previous || previousTag(tags, o.tag);
    const prev = prevRef ? snapshot(repo, prevRef, tmp, o) : null;

    const sessionStart = (s) => (o.hooks ? runSessionStart(s.dir, s.files) : null);
    const curHooks = sessionStart(cur);
    for (const h of curHooks || []) if (h.error) unavailable.push(`SessionStart \`${h.command}\` failed: ${h.error}`);
    if (!o.hooks) unavailable.push('SessionStart hook output: hooks not run (--no-hooks).');

    const siblings = o.siblings.map((d) => {
      const abs = path.resolve(d);
      const rel = path.relative(repo, abs);
      if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error(`--sibling ${d} is inside the measured repository`);
      const root = findPluginRoot(walk(abs));
      if (root == null) throw new Error(`no .claude-plugin/plugin.json under ${d}`);
      const files = readTree(abs, root);
      let commit = null;
      try {
        commit = git(abs, ['rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      } catch { /* not a git checkout: the files are measured as they are */ }
      return { name: readJson(files, '.claude-plugin/plugin.json')?.name || path.basename(abs), commit, files };
    });
    const names = (o.pluginNames || [...new Set([...siblings.map((s) => s.name), ...DEFAULT_PLUGINS])])
      .filter((n) => n !== cur.name);

    const proseSet = (s) => new Set(s.files.filter((f) => PROSE_KINDS.includes(classify(f.rel))).map((f) => (s.root ? `${s.root}/${f.rel}` : f.rel)));
    let wordDiff = null;
    if (prev) {
      const keep = new Set([...proseSet(cur), ...proseSet(prev)]);
      const diff = git(repo, ['diff', '--no-color', '--no-ext-diff', '-M', '--word-diff=porcelain',
        '--word-diff-regex=[^[:space:]]+', prev.ref, cur.ref, '--', '*.md']);
      wordDiff = wordDiffCounts(diff, (p) => keep.has(p));
    }

    let nearDup = null;
    if (siblings.length) {
      nearDup = siblings.flatMap((s) => nearDuplicates(cur.files, s.files, { threshold: o.similarity })
        .map((p) => ({ ...p, sibling: s.name })));
    } else {
      unavailable.push('Near-duplicate files: no --sibling checkout given.');
    }

    let backlog = null;
    if (o.backlog) {
      try {
        const ghRepo = o.github || originRepo(repo);
        const issues = o.backlogFile
          ? JSON.parse(fs.readFileSync(o.backlogFile, 'utf8'))
          : ghRepo ? fetchIssues(ghRepo, cur.date) : null;
        if (!issues) throw new Error('no GitHub repository: pass --github <owner/repo>');
        backlog = backlogMetrics(issues, { start: prev?.date ?? null, end: cur.date, idleDays: o.idleDays });
      } catch (e) {
        unavailable.push(`Backlog: ${String(e.message).split('\n')[0]}`);
      }
    } else {
      unavailable.push('Backlog: not measured (--no-backlog).');
    }

    const metrics = {
      weight: weightMetrics(cur.files, { sessionStart: curHooks }),
      proseCode: { ...proseCodeMetrics(cur.files), wordDiff },
      changeMix: changeMix(cur.files.find((f) => f.rel === 'CHANGELOG.md')?.text || '', cur.version),
      coupling: {
        references: pluginReferences(cur.files, names),
        nearDuplicates: nearDup,
        siblings: siblings.map((s) => ({ name: s.name, commit: s.commit })),
        threshold: o.similarity,
        pinChanges: prev ? pinChanges(prev.pins, cur.pins) : null,
        pins: cur.pins,
      },
      backlog,
    };
    let prevHeadline = null;
    if (prev) {
      const prevHooks = sessionStart(prev);
      prevHeadline = headline({
        weight: weightMetrics(prev.files, { sessionStart: prevHooks }),
        proseCode: proseCodeMetrics(prev.files),
        coupling: {
          references: pluginReferences(prev.files, names),
          nearDuplicates: siblings.length ? siblings.flatMap((s) => nearDuplicates(prev.files, s.files, { threshold: o.similarity })) : null,
        },
        backlog: backlog && backlog.openAtStart != null ? { openAtEnd: backlog.openAtStart } : null,
      });
    }
    return {
      schema: 1,
      tag: cur.ref,
      tagDate: cur.date,
      plugin: { name: cur.name, version: cur.version, root: cur.root },
      previous: prev ? { tag: prev.ref, tagDate: prev.date, version: prev.version } : null,
      platform: process.platform,
      generatedAt: new Date().toISOString(),
      metrics,
      comparison: compareHeadlines(headline(metrics), prevHeadline),
      unavailable,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`plugin-metrics: ${e.message}`);
    process.exit(64);
  }
  if (o.help || !o.tag) {
    console.error('usage: node plugin-metrics.mjs <tag> [--repo <dir>] [--previous <tag>|none] [--sibling <dir>]... [--github <owner/repo>] [--backlog-file <f>] [--no-backlog] [--no-hooks] [--json] [--out-dir <dir>]');
    process.exit(o.help ? 0 : 64);
  }
  let r;
  try {
    r = run(o);
  } catch (e) {
    console.error(`plugin-metrics: ${e.message}`);
    process.exit(1);
  }
  const md = renderMarkdown(r);
  if (o.outDir) {
    fs.mkdirSync(o.outDir, { recursive: true });
    fs.writeFileSync(path.join(o.outDir, `${r.tag}.json`), `${JSON.stringify(r, null, 2)}\n`);
    fs.writeFileSync(path.join(o.outDir, `${r.tag}.md`), `${md}\n`);
  }
  process.stdout.write(o.json ? `${JSON.stringify(r, null, 2)}\n` : `${md}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
