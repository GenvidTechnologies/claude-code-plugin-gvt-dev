// Efficiency area: CI duration and failure rate, the steps to ship a
// release, and the context the agent tooling loads in each session.

import { join } from 'node:path';
import { codeFences, estimateTokens, finding, frontmatterDescription, installedPlugins, lines, median, notRun, ownPlugins, readJsonOrNull, readOrNull, walkFiles, withFindings } from '../util.mjs';

export async function ciRuns(ctx) {
  const limit = ctx.config.threshold('ci-runs', 'limit');
  const r = ctx.run('gh', ['run', 'list', '-L', String(limit), '--json', 'conclusion,status,createdAt,updatedAt,workflowName']);
  if (!r.ok) return notRun(`gh run list failed: ${(r.stderr || r.error || `exit ${r.code}`).trim().split('\n')[0]}`);
  let runs;
  try {
    runs = JSON.parse(r.stdout);
  } catch {
    return notRun('gh run list printed no JSON');
  }
  const done = runs.filter((x) => x.status === 'completed' && !['cancelled', 'skipped', 'neutral'].includes(x.conclusion));
  if (!done.length) return notRun('the repository has no completed CI run');
  const minutes = (x) => (Date.parse(x.updatedAt) - Date.parse(x.createdAt)) / 60000;
  const failed = done.filter((x) => x.conclusion !== 'success');
  const rate = failed.length / done.length;
  const med = median(done.map(minutes));
  const measured = [`last ${runs.length} runs, ${done.length} completed: failure rate ${(rate * 100).toFixed(1)}%, median duration ${med.toFixed(1)} min`];
  const byWorkflow = new Map();
  for (const x of done) {
    if (!byWorkflow.has(x.workflowName)) byWorkflow.set(x.workflowName, []);
    byWorkflow.get(x.workflowName).push(x);
  }
  for (const [name, xs] of byWorkflow) {
    const f = xs.filter((x) => x.conclusion !== 'success').length;
    measured.push(`${name}: ${xs.length} runs, ${f} failed, median ${median(xs.map(minutes)).toFixed(1)} min`);
  }
  const findings = [];
  const maxRate = ctx.config.threshold('ci-runs', 'maxFailureRate');
  const maxMin = ctx.config.threshold('ci-runs', 'maxMedianMinutes');
  if (rate > maxRate) findings.push(finding('medium', `CI failure rate ${(rate * 100).toFixed(1)}% is above ${(maxRate * 100).toFixed(0)}%`, measured, 'Read the failed runs, and fix or quarantine the checks that fail most.'));
  if (med > maxMin) findings.push(finding('medium', `CI median duration ${med.toFixed(1)} min is above ${maxMin} min`, measured, 'Find the slowest jobs and cache, split or run them in parallel.'));
  return withFindings(measured, findings, ['A run duration is updatedAt minus createdAt, so it includes the time in the queue.']);
}

const RELEASE_DOC_CANDIDATES = ['RELEASING.md', 'RELEASE.md', 'docs/RELEASING.md', 'docs/releasing.md', 'docs/release.md'];

/** Counts numbered headings and top-level numbered list items outside code fences. */
export function countSteps(text) {
  const fenced = new Set();
  for (const f of codeFences(text)) for (let i = 0; i <= f.body.length + 1; i++) fenced.add(f.startLine + i);
  let headings = 0;
  let items = 0;
  lines(text).forEach((l, i) => {
    if (fenced.has(i + 1)) return;
    if (/^#{1,6}\s+(?:Step\s+)?\d+[.):]?\s/i.test(l)) headings++;
    else if (/^\d+[.)]\s+\S/.test(l)) items++;
  });
  return { headings, items, total: headings + items };
}

export async function releaseSteps(ctx) {
  const configured = ctx.config.releaseDoc;
  let doc = configured;
  if (!doc) {
    for (const c of RELEASE_DOC_CANDIDATES) {
      if ((await ctx.read(c)) !== null) {
        doc = c;
        break;
      }
    }
  }
  if (!doc) return notRun(`no release procedure found (looked for ${RELEASE_DOC_CANDIDATES.join(', ')}); set pipelineReview.releaseDoc`);
  const text = await ctx.read(doc);
  if (text === null) return notRun(`pipelineReview.releaseDoc names ${doc}, which cannot be read`);
  const s = countSteps(text);
  const max = ctx.config.threshold('release-steps', 'maxSteps');
  const measured = [`${doc}: ${s.headings} numbered sections and ${s.items} top-level numbered steps (${s.total} in all)`];
  const findings = [];
  if (s.total > max) {
    findings.push(finding('low', `Shipping a release takes ${s.total} documented steps (threshold ${max})`, measured, 'Find the steps that a script could run, and move them into a kept, tested tool.'));
  }
  return withFindings(measured, findings, ['The count is of written steps; the time a release takes is not measured.']);
}

/** Description cost of one plugin root: { skills, agents, chars, tokens, largest }. */
export async function pluginDescriptionCost(root) {
  const files = [
    ...(await walkFiles(join(root, 'skills'), { exts: ['SKILL.md'] })).map((f) => ({ kind: 'skill', rel: `skills/${f}`, path: join(root, 'skills', f) })),
    ...(await walkFiles(join(root, 'agents'), { exts: ['.md'] })).filter((f) => !f.includes('/')).map((f) => ({ kind: 'agent', rel: `agents/${f}`, path: join(root, 'agents', f) })),
  ];
  const out = { skills: 0, agents: 0, chars: 0, tokens: 0, largest: [] };
  for (const f of files) {
    const text = await readOrNull(f.path);
    const desc = text && frontmatterDescription(text);
    if (!desc) continue;
    out[f.kind === 'skill' ? 'skills' : 'agents']++;
    out.chars += desc.length;
    out.largest.push({ path: f.rel, tokens: estimateTokens(desc) });
  }
  out.tokens = Math.ceil(out.chars / 4);
  out.largest.sort((a, b) => b.tokens - a.tokens);
  return out;
}

function sessionStartHooks(hooksJson) {
  return (hooksJson?.hooks?.SessionStart ?? []).flatMap((g) => (g.hooks ?? []).map((h) => h.command ?? h.type));
}

export async function contextCost(ctx) {
  const measured = [];
  const gaps = [];
  const findings = [];
  // The plugins a session loads here: the repository's own plugin sources, and
  // the installed plugins that apply to it. An installed copy of a plugin whose
  // source this repository tracks is replaced by the source.
  const own = await ownPlugins(ctx);
  const roots = own.map((p) => ({ label: `${p.name} (source in ${p.root || '.'})`, root: join(ctx.repoRoot, p.root) }));
  const installed = await installedPlugins(ctx.home, ctx.repoRoot);
  if (installed === null) gaps.push('~/.claude/plugins/installed_plugins.json could not be read, so only the plugin sources in this repository are counted');
  const seen = new Set(own.map((p) => p.name));
  for (const p of installed ?? []) {
    if (seen.has(p.name)) continue;
    seen.add(p.name);
    roots.push({ label: `${p.name}@${p.version}`, root: p.installPath });
  }
  let total = 0;
  const largest = [];
  let hookCount = 0;
  for (const r of roots) {
    const c = await pluginDescriptionCost(r.root);
    total += c.tokens;
    largest.push(...c.largest.map((x) => ({ ...x, label: r.label })));
    measured.push(`${r.label}: ${c.skills} skill and ${c.agents} agent descriptions, about ${c.tokens} tokens`);
    const hooksJson = await readJsonOrNull(join(r.root, 'hooks', 'hooks.json'));
    hookCount += sessionStartHooks(hooksJson).length;
  }
  measured.push(`all loaded plugins: about ${total} tokens of descriptions in every session`);
  largest.sort((a, b) => b.tokens - a.tokens);
  for (const x of largest.slice(0, 5)) measured.push(`largest description: ${x.label} ${x.path}, about ${x.tokens} tokens`);
  const maxDesc = ctx.config.threshold('context-cost', 'maxDescriptionTokens');
  if (total > maxDesc) {
    findings.push(finding('medium', `Skill and agent descriptions load about ${total} tokens in every session (threshold ${maxDesc})`, measured.slice(-6), 'Shorten the longest descriptions, or move rarely used skills into a plugin that only some projects install.'));
  }
  // CLAUDE.md files that load at the start of a session in this repository.
  const claudeMd = (ctx.tracked() ?? []).filter((f) => f === 'CLAUDE.md' || f === '.claude/CLAUDE.md');
  let mdTokens = 0;
  for (const f of claudeMd) {
    const t = estimateTokens((await ctx.read(f)) ?? '');
    mdTokens += t;
    measured.push(`${f}: about ${t} tokens`);
  }
  const maxMd = ctx.config.threshold('context-cost', 'maxClaudeMdTokens');
  if (mdTokens > maxMd) findings.push(finding('low', `CLAUDE.md loads about ${mdTokens} tokens in every session (threshold ${maxMd})`, claudeMd.map((f) => `${f}`), 'Move the rules that apply only to some tasks into pages that CLAUDE.md links to.'));
  gaps.push(`SessionStart hook output is not measured, because measuring it runs the hook; ${hookCount} SessionStart hook(s) found in the loaded plugins.`);
  gaps.push('Token counts are estimates: one token for each four characters.');
  // Per-release history comes from a metrics command, when the project has one.
  if (ctx.config.metricsCommand) {
    const r = ctx.run(ctx.config.metricsCommand, [], { shell: true });
    if (r.ok) measured.push(...r.stdout.trim().split(/\r?\n/).slice(0, 20).map((l) => `metrics: ${l}`));
    else gaps.push(`pipelineReview.metricsCommand failed (exit ${r.code}), so no per-release history is shown`);
  } else {
    gaps.push('No per-release history is available: no metrics command is configured (pipelineReview.metricsCommand).');
  }
  return withFindings(measured, findings, gaps);
}
