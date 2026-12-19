// Quality-of-the-tooling area: tests of scripts and hooks, scripts kept as
// prose, files duplicated across repositories, and the two audits that this
// review calls instead of restating (audit-conventions, and the refactoring
// audit when the project has one).

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { codeFences, finding, installedPlugins, lines, notRun, ownPlugins, readOrNull, walkFiles, withFindings } from '../util.mjs';

const SCRIPT_EXT = ['.mjs', '.js', '.cjs', '.ts', '.sh', '.py', '.ps1'];
const isScript = (f) => SCRIPT_EXT.some((x) => f.endsWith(x)) && !/\.d\.ts$/.test(f);
const isTestPath = (f) => /(?:^|\/)(?:test|tests|__tests__|spec|fixtures?)\//.test(f) || /\.(?:test|spec)\.[cm]?[jt]s$/.test(f) || /(?:^|\/)test_[^/]+\.py$/.test(f);
const TOOL_DIR = /(?:^|\/)(?:scripts|hooks|bin|tools)\//;

export async function scriptTests(ctx) {
  const tracked = ctx.tracked();
  if (!tracked) return notRun('git ls-files failed: the folder is not a git repository, or git is not installed');
  const scripts = tracked.filter((f) => isScript(f) && TOOL_DIR.test(f) && !isTestPath(f) && !f.includes('node_modules/'));
  if (!scripts.length) return withFindings(['no script under a scripts/, hooks/, bin/ or tools/ folder'], []);
  const tests = tracked.filter((f) => isTestPath(f) && isScript(f));
  const testText = (await Promise.all(tests.map((t) => ctx.read(t)))).filter(Boolean).join('\n');
  const untested = scripts.filter((s) => {
    const stem = basename(s).replace(/\.[^.]+$/, '');
    return !testText.includes(stem);
  });
  const measured = [`${scripts.length} scripts under scripts/, hooks/, bin/ or tools/; ${tests.length} test files; ${scripts.length - untested.length} scripts named in a test`];
  const findings = untested.length
    ? [finding('low', `${untested.length} script(s) are not named in any test`, untested.slice(0, 25).concat(untested.length > 25 ? [`… and ${untested.length - 25} more`] : []), 'Add a test for each script that a skill, a hook or CI runs, or delete the scripts that nothing runs.')]
    : [];
  return withFindings(measured, findings, ['A script counts as tested when a test file names it; the check does not run the tests or measure coverage.']);
}

const SCRIPT_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'js', 'javascript', 'mjs', 'node', 'ts', 'typescript', 'python', 'py', 'powershell', 'ps1', 'pwsh']);

export async function inlineScripts(ctx) {
  const tracked = ctx.tracked();
  if (!tracked) return notRun('git ls-files failed: the folder is not a git repository, or git is not installed');
  const rawDir = ctx.repoConfig?.wiki?.rawDir;
  const docs = tracked.filter((f) => f.endsWith('.md') && !/(?:^|\/)CHANGELOG\.md$/.test(f) && !(rawDir && f.startsWith(`${rawDir.replace(/\/$/, '')}/`)));
  const max = ctx.config.threshold('inline-scripts', 'maxLines');
  const hits = [];
  for (const f of docs) {
    const text = await ctx.read(f);
    if (!text) continue;
    for (const fence of codeFences(text)) {
      if (!SCRIPT_LANGS.has(fence.lang)) continue;
      const n = fence.body.filter((l) => l.trim() && !/^\s*(?:#|\/\/)/.test(l)).length;
      if (n > max) hits.push({ f, line: fence.startLine, n, lang: fence.lang });
    }
  }
  const measured = [`${docs.length} Markdown files scanned for ${[...SCRIPT_LANGS].slice(0, 4).join(', ')}… code blocks over ${max} lines`];
  const findings = hits.map((h) =>
    finding('low', `A ${h.n}-line ${h.lang} block in ${h.f} is a script kept as prose`, [`${h.f}:${h.line}: ${h.lang} block of ${h.n} non-comment lines`], 'If an agent or a person runs this block, move it into a kept, tested script and have the doc call that script.'),
  );
  return withFindings(measured, findings, ['A long block can also be an example that nobody runs; the check cannot tell them apart.']);
}

const normalizedLines = (text) => lines(text).map((l) => l.trim()).filter(Boolean);

/** Jaccard similarity of two sets of normalized lines. */
export function similarity(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  const union = A.size + B.size - inter;
  return union ? inter / union : 0;
}

export async function duplicates(ctx) {
  // The other repositories to compare with: configured folders, and the
  // installed plugins whose source is not this repository.
  const own = new Set((await ownPlugins(ctx)).map((p) => p.name));
  const others = [];
  for (const c of ctx.config.compareWith) {
    const abs = isAbsolute(c) ? c : resolve(ctx.repoRoot, c);
    if (existsSync(abs)) others.push({ label: c, root: abs });
  }
  for (const p of (await installedPlugins(ctx.home, ctx.repoRoot)) ?? []) {
    if (!own.has(p.name)) others.push({ label: `plugin ${p.name}@${p.version}`, root: p.installPath });
  }
  if (!others.length) return notRun('nothing to compare with: no installed plugin other than this repository\'s own, and no folder in pipelineReview.compareWith');
  const minLines = ctx.config.threshold('duplicates', 'minLines');
  const minSim = ctx.config.threshold('duplicates', 'minSimilarity');
  const mine = [];
  for (const f of (ctx.tracked() ?? []).filter((x) => isScript(x) && !x.includes('node_modules/'))) {
    const text = await ctx.read(f);
    if (!text) continue;
    const norm = normalizedLines(text);
    if (norm.length >= minLines) mine.push({ f, norm, hash: createHash('sha1').update(norm.join('\n')).digest('hex') });
  }
  const findings = [];
  const measured = [`${mine.length} files of ${minLines} lines or more compared with ${others.map((o) => o.label).join(', ')}`];
  for (const o of others) {
    for (const rel of await walkFiles(o.root, { exts: SCRIPT_EXT })) {
      const text = await readOrNull(join(o.root, rel));
      if (!text) continue;
      const norm = normalizedLines(text);
      if (norm.length < minLines) continue;
      const hash = createHash('sha1').update(norm.join('\n')).digest('hex');
      for (const m of mine) {
        const sim = m.hash === hash ? 1 : similarity(m.norm, norm);
        if (sim < minSim) continue;
        findings.push(
          finding(
            'medium',
            `${m.f} is ${sim === 1 ? 'identical' : `${Math.round(sim * 100)}% similar`} to ${rel} in ${o.label}`,
            [`${m.f}: ${m.norm.length} lines`, `${o.label} ${rel}: ${norm.length} lines`, `line-set similarity ${(sim * 100).toFixed(0)}%`],
            'Keep one copy: move the shared code into a package or a single plugin that both use, or record why each repository keeps its own copy.',
          ),
        );
      }
    }
  }
  return withFindings(measured, findings, ['Similarity compares sets of trimmed lines; a file that only moved lines around reads as similar.']);
}

/** The bullets under a `### <heading>` section of the audit report. */
function sectionBullets(text, heading) {
  const out = [];
  let inside = false;
  for (const l of lines(text)) {
    if (/^###\s/.test(l)) inside = l.trim() === `### ${heading}`;
    else if (inside && l.startsWith('- ')) out.push(l.slice(2));
  }
  return out;
}

export async function conventionsAudit(ctx) {
  const script = ctx.pluginRoot && join(ctx.pluginRoot, 'skills', 'audit-conventions', 'scripts', 'audit.mjs');
  if (!script || !existsSync(script)) return notRun('the audit-conventions script was not found next to this skill');
  if (!(await readOrNull(join(ctx.repoRoot, '.gvt-agent.json')))) return notRun('the repository has no .gvt-agent.json, so the gvt-dev convention contract does not apply');
  const r = ctx.run(process.execPath, [script]);
  if (r.code === null) return notRun(`audit-conventions did not run: ${r.error}`);
  const errors = sectionBullets(r.stdout, 'Errors (must fix)');
  const warnings = sectionBullets(r.stdout, 'Warnings');
  const summary = sectionBullets(r.stdout, 'Summary');
  const measured = [`audit-conventions exit ${r.code}`, ...summary];
  const findings = [];
  if (r.code === 2) findings.push(finding('high', 'audit-conventions could not load a plugin component or failed', [`exit 2`, ...(r.stderr ? [r.stderr.trim().split('\n')[0]] : [])], 'Run audit-conventions and fix the load failure it reports.'));
  if (errors.length) findings.push(finding('medium', `audit-conventions reports ${errors.length} error(s)`, errors.slice(0, 10), 'Run /gvt-dev:audit-conventions and fix each error.'));
  if (warnings.length) findings.push(finding('low', `audit-conventions reports ${warnings.length} warning(s)`, warnings.slice(0, 10), 'Run /gvt-dev:audit-conventions and fix or accept each warning.'));
  return withFindings(measured, findings);
}

export async function refactorAudit(ctx) {
  const cmd = ctx.config.refactorAuditCommand;
  if (!cmd) {
    return notRun('no refactoring audit is available: set pipelineReview.refactorAuditCommand to the command that runs it');
  }
  const r = ctx.run(cmd, [], { shell: true });
  if (r.code === null) return notRun(`the refactoring audit did not run: ${r.error}`);
  const out = r.stdout.trim().split(/\r?\n/);
  const measured = [`${cmd}: exit ${r.code}`, ...out.slice(-10)];
  const findings = r.code === 0 ? [] : [finding('medium', 'The refactoring audit reports findings', out.slice(0, 15), 'Read the refactoring audit report and file an issue for each finding to act on.')];
  return withFindings(measured, findings);
}
