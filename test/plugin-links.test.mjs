// Link test for the shipped plugin's markdown.
// A skill or agent body sends its reader to other files in two ways: a relative
// markdown link (`[text](file.md)`) and a `${CLAUDE_PLUGIN_ROOT}/<path>` reference.
// The audit's broken-link scan walks only the docs root and CLAUDE.md, so a link
// under plugin/ that names no file fails nowhere else. This test requires every
// such target to exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = join(ROOT, 'plugin');
const ROOT_TOKEN = '${CLAUDE_PLUGIN_ROOT}/';

// Targets that are known not to resolve, with the reason. Key: "<file>|<target>".
export const KNOWN = new Map([
  [
    'plugin/skeleton/README.md|../examples/',
    'examples/ is at the repository root, outside plugin/, so this link does not resolve in the repo or in an install.',
  ],
]);

// A target that holds a placeholder or a glob names no single file: `<theme>`,
// `NNNN-slug.md`, `…/deleted-file`, `{id}`, `skills/*/SKILL.md`.
export function isPlaceholder(target) {
  return /[<>{}…*]|NNNN/.test(target);
}

// Returns the link and plugin-root targets of one file's text, outside fences.
// Each is { line, kind: 'link' | 'root', target }. Inline code is not stripped:
// a link whose destination is in backticks is a broken link, not an example.
export function targetsOf(text) {
  const out = [];
  let inFence = false;
  text.split('\n').forEach((ln, i) => {
    if (/^\s*(```|~~~)/.test(ln)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    for (const m of ln.matchAll(/\]\(([^)\s]+)\)/g)) {
      const t = m[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('#')) continue;
      out.push({ line: i + 1, kind: 'link', target: t });
    }
    let k = ln.indexOf(ROOT_TOKEN);
    while (k >= 0) {
      const rest = ln.slice(k + ROOT_TOKEN.length);
      const raw = rest.match(/^[^\s`'")\]]+/)?.[0];
      if (raw) out.push({ line: i + 1, kind: 'root', target: raw.replace(/[.,;:]+$/, '') });
      k = ln.indexOf(ROOT_TOKEN, k + ROOT_TOKEN.length);
    }
  });
  return out;
}

// Returns the targets of one file that name no existing file or directory.
// fileAbs is the file's absolute path; pluginAbs the plugin/ directory.
export function unresolved(fileAbs, text, pluginAbs, exists = existsSync) {
  const bad = [];
  for (const t of targetsOf(text)) {
    if (isPlaceholder(t.target)) continue;
    const path = t.target.split('#')[0];
    if (!path) continue;
    const abs = t.kind === 'link' ? resolve(dirname(fileAbs), path) : join(pluginAbs, path);
    if (!exists(abs)) bad.push(t);
  }
  return bad;
}

function walkMarkdown(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMarkdown(p, out);
    else if (e.isFile() && e.name.endsWith('.md') && e.name !== 'CHANGELOG.md') out.push(p);
  }
  return out;
}

const posix = (p) => relative(ROOT, p).split(sep).join('/');

// ---- fixture tests ----

const F = join(PLUGIN, 'skills', 'demo', 'SKILL.md');
const have = (...rels) => (abs) => rels.some((r) => abs === join(PLUGIN, ...r.split('/')));

test('plugin-links: L1 a sibling link that resolves passes', () => {
  const bad = unresolved(F, 'See [`ref.md`](ref.md).\n', PLUGIN, have('skills/demo/ref.md'));
  assert.deepEqual(bad, []);
});

test('plugin-links: L2 a link whose destination is in backticks fails', () => {
  const bad = unresolved(F, 'See [`ref.md`](`ref.md`).\n', PLUGIN, have('skills/demo/ref.md'));
  assert.equal(bad.length, 1);
  assert.equal(bad[0].target, '`ref.md`');
});

test('plugin-links: L3 a plugin-root path that names no file fails, with trailing punctuation dropped', () => {
  const text = 'Read `${CLAUDE_PLUGIN_ROOT}/docs/gone.md`. Also ${CLAUDE_PLUGIN_ROOT}/docs/here.md.\n';
  const bad = unresolved(F, text, PLUGIN, have('docs/here.md'));
  assert.deepEqual(
    bad.map((b) => b.target),
    ['docs/gone.md'],
  );
});

test('plugin-links: L4 placeholders, URLs, anchors and fenced lines are skipped', () => {
  const text = [
    '[x](NNNN-slug.md) [y](<theme>/index.md) [z](…/deleted-file)',
    '[w](https://example.com/a) [v](#section) [u](mailto:a@b.c)',
    '`node ${CLAUDE_PLUGIN_ROOT}/skills/demo/scripts/<tool>.mjs`',
    'Walk `${CLAUDE_PLUGIN_ROOT}/skills/*/SKILL.md`.',
    '```',
    '[t](missing.md) ${CLAUDE_PLUGIN_ROOT}/missing.md',
    '```',
  ].join('\n');
  assert.deepEqual(unresolved(F, text, PLUGIN, () => false), []);
});

test('plugin-links: L5 a link with an anchor resolves by its path', () => {
  const bad = unresolved(F, '[r](ref.md#part)\n', PLUGIN, have('skills/demo/ref.md'));
  assert.deepEqual(bad, []);
});

// ---- the real corpus ----

test('plugin-links: C1 every link and plugin-root path in plugin/**/*.md resolves', () => {
  const files = walkMarkdown(PLUGIN, []);
  assert.ok(files.length > 0, 'no markdown file found under plugin/');
  const problems = [];
  const seenKnown = new Set();
  let checked = 0;
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    checked += targetsOf(text).length;
    for (const b of unresolved(f, text, PLUGIN)) {
      const key = `${posix(f)}|${b.target}`;
      if (KNOWN.has(key)) {
        seenKnown.add(key);
        continue;
      }
      problems.push(`${posix(f)}:${b.line} ${b.kind} -> ${b.target}`);
    }
  }
  assert.ok(checked > 0, 'no link or plugin-root path found under plugin/');
  assert.deepEqual(problems, [], `unresolved targets:\n${problems.join('\n')}`);
  const stale = [...KNOWN.keys()].filter((k) => !seenKnown.has(k));
  assert.deepEqual(stale, [], `KNOWN entries that no longer occur or now resolve:\n${stale.join('\n')}`);
});
