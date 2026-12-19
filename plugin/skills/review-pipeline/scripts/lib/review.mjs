// Runs the review-pipeline checks, numbers the findings, renders the report
// as Markdown, and drafts an issue from one finding.

import { AREAS, CHECKS } from './config.mjs';
import * as safety from './checks/safety.mjs';
import * as freshness from './checks/freshness.mjs';
import * as efficiency from './checks/efficiency.mjs';
import * as quality from './checks/quality.mjs';

export const RUNNERS = {
  secrets: safety.secrets,
  'workflow-permissions': safety.workflowPermissions,
  hooks: safety.hooks,
  permissions: safety.permissions,
  dependencies: freshness.dependencies,
  runtime: freshness.runtime,
  'ci-actions': freshness.ciActions,
  'mcp-pins': freshness.mcpPins,
  'ci-runs': efficiency.ciRuns,
  'release-steps': efficiency.releaseSteps,
  'context-cost': efficiency.contextCost,
  'script-tests': quality.scriptTests,
  'inline-scripts': quality.inlineScripts,
  duplicates: quality.duplicates,
  'conventions-audit': quality.conventionsAudit,
  'refactor-audit': quality.refactorAudit,
};

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };

/**
 * Runs every check that is not skipped, or only the ids in `only`.
 * A check that throws is reported as not run, with the error, never as passed.
 * Returns { results, findings } where each finding carries an id F1, F2, ….
 */
export async function runReview(ctx, { only } = {}) {
  const results = [];
  for (const check of CHECKS) {
    if (only && !only.includes(check.id) && !only.includes(check.area)) continue;
    const base = { id: check.id, area: check.area, title: check.title };
    const skip = ctx.config.skipReason(check);
    if (skip) {
      results.push({ ...base, status: 'skipped', reason: skip, measured: [], findings: [], gaps: [] });
      continue;
    }
    try {
      results.push({ ...base, ...(await RUNNERS[check.id](ctx)) });
    } catch (err) {
      results.push({ ...base, status: 'not-run', reason: `the check failed: ${err?.message ?? err}`, measured: [], findings: [], gaps: [] });
    }
  }
  let n = 0;
  const findings = [];
  for (const area of AREAS) {
    for (const r of results.filter((x) => x.area === area.id)) {
      r.findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
      for (const f of r.findings) {
        f.id = `F${++n}`;
        findings.push({ ...f, check: r.id, area: r.area });
      }
    }
  }
  return { results, findings };
}

/** Renders the review as Markdown: a summary table, one section per area, then what could not run. */
export function renderMarkdown(review, { repo, date }) {
  const out = [`# Pipeline review: ${repo} (${date})`, ''];
  out.push('| Area | Checks run | Findings | Not run | Skipped |', '|---|---|---|---|---|');
  for (const a of AREAS) {
    const rs = review.results.filter((r) => r.area === a.id);
    if (!rs.length) continue;
    const ran = rs.filter((r) => r.status === 'pass' || r.status === 'findings').length;
    const nf = rs.reduce((s, r) => s + r.findings.length, 0);
    out.push(`| ${a.title} | ${ran} | ${nf} | ${rs.filter((r) => r.status === 'not-run').length} | ${rs.filter((r) => r.status === 'skipped').length} |`);
  }
  for (const a of AREAS) {
    const rs = review.results.filter((r) => r.area === a.id && (r.status === 'pass' || r.status === 'findings'));
    if (!rs.length) continue;
    out.push('', `## ${a.title}`);
    for (const r of rs) {
      out.push('', `### ${r.title} (\`${r.id}\`): ${r.findings.length ? `${r.findings.length} finding(s)` : 'no finding'}`, '');
      for (const m of r.measured) out.push(`- Measured: ${m}`);
      for (const f of r.findings) {
        out.push('', `**${f.id}** [${f.severity}] ${f.summary}`);
        for (const e of f.evidence) out.push(`  - Evidence: ${e}`);
        out.push(`  - Proposed action: ${f.action}`);
      }
    }
  }
  const notRunList = review.results.filter((r) => r.status === 'not-run');
  const skipped = review.results.filter((r) => r.status === 'skipped');
  const gaps = review.results.filter((r) => r.gaps?.length && (r.status === 'pass' || r.status === 'findings'));
  out.push('', '## Checks that could not run', '');
  if (!notRunList.length) out.push('Every check that is not skipped ran.');
  for (const r of notRunList) out.push(`- \`${r.id}\` (${r.area}): ${r.reason}`);
  if (skipped.length) {
    out.push('', '## Skipped by configuration', '');
    for (const r of skipped) out.push(`- \`${r.id}\`: ${r.reason}`);
  }
  if (gaps.length) {
    out.push('', '## Limits of the checks that ran', '');
    for (const r of gaps) for (const g of r.gaps) out.push(`- \`${r.id}\`: ${g}`);
  }
  return out.join('\n') + '\n';
}

/** Drafts an issue from one finding: { title, body }. */
export function draftIssue(finding, { repo, date }) {
  const title = finding.summary.length > 120 ? `${finding.summary.slice(0, 117)}...` : finding.summary;
  const body = [
    '## Outcome',
    '',
    `${finding.action}`,
    '',
    '## Motivation',
    '',
    `The pipeline review of ${repo} on ${date} reported this finding (${finding.id}, check \`${finding.check}\`, area ${finding.area}, severity ${finding.severity}):`,
    '',
    `> ${finding.summary}`,
    '',
    'Evidence:',
    '',
    ...finding.evidence.map((e) => `- ${e}`),
    '',
    '## Acceptance Criteria',
    '',
    `- [ ] A new run of the pipeline review (\`--only ${finding.check}\`) no longer reports this finding, or the issue records why it is accepted.`,
    '',
  ].join('\n');
  return { title, body };
}
