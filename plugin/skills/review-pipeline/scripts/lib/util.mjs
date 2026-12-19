// Small pure helpers shared by the review-pipeline checks.

import { promises as fs } from 'node:fs';
import { join, resolve, sep } from 'node:path';

/** A check result that found nothing to report. */
export const pass = (measured = [], gaps = []) => ({ status: 'pass', measured, findings: [], gaps });
/** A check result with findings. Status is 'pass' when the list is empty. */
export const withFindings = (measured, findings, gaps = []) => ({
  status: findings.length ? 'findings' : 'pass',
  measured,
  findings,
  gaps,
});
/** A check that could not run. The reason is printed in the report. */
export const notRun = (reason) => ({ status: 'not-run', reason, measured: [], findings: [], gaps: [] });

/** One finding: what is wrong, the evidence, and the proposed action. */
export const finding = (severity, summary, evidence, action) => ({ severity, summary, evidence, action });

/** Estimated tokens for a text: one token for each four characters. */
export const estimateTokens = (text) => Math.ceil((text ?? '').length / 4);

/** The major version number in a version string or range ("^1.2.3", "v20", ">=18"). NaN when none. */
export function majorOf(version) {
  const m = String(version ?? '').match(/(\d+)(?:\.\d+)*/);
  return m ? Number(m[1]) : NaN;
}

/** Splits a text into lines, accepting CRLF. */
export const lines = (text) => text.split(/\r?\n/);

/**
 * The `description` value in a Markdown file's YAML frontmatter, or null.
 * Handles plain, quoted and block (`>` or `|`) scalars.
 */
export function frontmatterDescription(text) {
  const ls = lines(text);
  if (ls[0]?.trim() !== '---') return null;
  const end = ls.indexOf('---', 1);
  const fm = ls.slice(1, end === -1 ? undefined : end);
  const i = fm.findIndex((l) => /^description:/.test(l));
  if (i === -1) return null;
  let value = fm[i].slice('description:'.length).trim();
  if (/^[>|][+-]?$/.test(value)) {
    const body = [];
    for (let j = i + 1; j < fm.length && (/^\s/.test(fm[j]) || fm[j] === ''); j++) body.push(fm[j].trim());
    return body.join(value.startsWith('>') ? ' ' : '\n').trim();
  }
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return value;
}

/**
 * Fenced code blocks of a Markdown text: [{ lang, startLine (1-based), body: string[] }].
 */
export function codeFences(text) {
  const out = [];
  let open = null;
  lines(text).forEach((l, idx) => {
    const m = l.match(/^\s*(`{3,}|~{3,})\s*([\w+-]*)/);
    if (!open && m) {
      open = { marker: m[1], lang: m[2].toLowerCase(), startLine: idx + 1, body: [] };
    } else if (open && m && m[1][0] === open.marker[0] && m[1].length >= open.marker.length && m[2] === '') {
      out.push({ lang: open.lang, startLine: open.startLine, body: open.body });
      open = null;
    } else if (open) {
      open.body.push(l);
    }
  });
  return out;
}

/** Lists files under a folder, recursively, skipping node_modules and .git. Paths use '/'. */
export async function walkFiles(root, { exts, maxFiles = 20000 } = {}) {
  const out = [];
  async function walk(dir, rel) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= maxFiles) return;
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(dir, e.name), childRel);
      else if (e.isFile() && (!exts || exts.some((x) => e.name.endsWith(x)))) out.push(childRel);
    }
  }
  await walk(root, '');
  return out;
}

/** True when `child` is `parent` or inside it. Case-insensitive on Windows. */
export function isWithin(child, parent) {
  const norm = (p) => {
    const r = resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/** The median of a list of numbers, or NaN for an empty list. */
export function median(values) {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The CI workflow files git tracks. */
export const workflowFiles = (tracked) => (tracked ?? []).filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));

/**
 * The plugins installed for this repository, from ~/.claude/plugins/installed_plugins.json:
 * user-scope entries, and project- or local-scope entries whose project folder is
 * the repository or one of its parents. Returns [{ name, marketplace, version, installPath, scope }],
 * or null when the file cannot be read.
 */
export async function installedPlugins(home, repoRoot) {
  let data;
  try {
    data = JSON.parse(await fs.readFile(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
  } catch {
    return null;
  }
  const out = [];
  const seen = new Set();
  for (const [key, entries] of Object.entries(data.plugins ?? {})) {
    const [name, marketplace] = key.split('@');
    for (const e of Array.isArray(entries) ? entries : []) {
      const applies = e.scope === 'user' || (e.projectPath && isWithin(repoRoot, e.projectPath));
      if (!applies || !e.installPath || seen.has(`${key}|${e.installPath}`)) continue;
      seen.add(`${key}|${e.installPath}`);
      out.push({ name, marketplace, version: e.version, installPath: e.installPath, scope: e.scope });
    }
  }
  return out;
}

/** The plugins whose source this repository tracks: [{ name, root }] from <root>/.claude-plugin/plugin.json. */
export async function ownPlugins(ctx) {
  const out = [];
  for (const f of ctx.tracked() ?? []) {
    const m = f.match(/^(?:(.*)\/)?\.claude-plugin\/plugin\.json$/);
    if (!m) continue;
    const manifest = await ctx.readJson(f);
    if (manifest?.name) out.push({ name: manifest.name, root: m[1] ?? '' });
  }
  return out;
}

/** Reads a text file by absolute path, or null when it cannot be read. */
export async function readOrNull(absPath) {
  try {
    return await fs.readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

/** Reads and parses a JSON file by absolute path, or null when absent or invalid. */
export async function readJsonOrNull(absPath) {
  try {
    return JSON.parse(await fs.readFile(absPath, 'utf8'));
  } catch {
    return null;
  }
}

/** Masks a secret-like match so a report never repeats it. */
export const mask = (s) => (s.length <= 8 ? '****' : `${s.slice(0, 4)}…(${s.length} chars)`);
