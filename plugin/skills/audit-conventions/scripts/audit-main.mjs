#!/usr/bin/env node
// Validates the consuming repo against the genvid plugin's convention
// contract. Walks installed skill/agent metadata.expects, evaluates each
// expectation against the cwd, and prints a structured report.
//
// Default mode is validate-only.
//   --fix         Compute the migration plan and print a dry-run summary.
//   --fix --apply Actually apply the plan to the filesystem.
//
// Exit codes (validate mode): 0 if all required expectations are satisfied;
// 1 if any required expectation is unmet. --fix mode has its own, separate
// semantics: 0 once the dry-run plan has printed, 1 if --apply refuses a
// dirty tree or an applied action fails. In both modes, 2 means an
// unexpected throw caught at the top level, not a validation failure. In
// validate mode, 2 also means a plugin component could not be loaded
// (unreadable, missing its frontmatter, or malformed): it is reported, then the audit exits 2 after
// printing the full report.

import { promises as fs } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { walkComponents, evaluateFile, evaluateConfig, evaluateTool, resolveKey } from '#audit-core';
import { descriptionLengthOf, MAX_DESCRIPTION_CHARS } from './lib/description-length.mjs';
import { gitRemoteUrl } from './lib/git-info.mjs';
import { loadFailureDiagnostics, auditExitCode } from './lib/load-diagnostics.mjs';
import {
  detectState,
  STATE_GREENFIELD,
  STATE_LEGACY,
  STATE_MIGRATED,
  STATE_STALE_CONFIG,
} from './lib/state-detect.mjs';
import { planGreenfield, planLegacy, planStaleConfig, planMigratedResync, hasC3Markers, applyPlan, scanDanglingReferences } from './lib/migrate.mjs';
import { detectHostDrift } from './lib/host-drift.mjs';
import { savePreviewedPlan, loadPreviewedPlan, clearPreviewedPlan, diffPlans, formatReconciliation } from './lib/reconcile.mjs';
import { legacyLocations, legacyLocationFindings } from './lib/legacy-locations.mjs';
import { scanRetiredTokens, scanBrokenLinks, scanOrphanedDocs, hygieneCorpora } from './lib/hygiene.mjs';
import {
  resolveExpectationPath,
  overrideFindings,
  resolveDocsRoot,
  resolveDeclaredPath,
  effectiveWikiDir,
} from './lib/path-overrides.mjs';
import { expectationCandidates } from './lib/expect-prefer.mjs';
import { resolveCandidate, formatCandidateTarget, formatOverrideTarget } from './lib/candidate-resolution.mjs';
import { checkReadmeInventory, inventoryNames } from './lib/readme-inventory.mjs';
import { scanPrincipleCitations } from './lib/principle-citations.mjs';
import { scanPointerAnchors } from './lib/pointer-anchors.mjs';
import { renderSummary, hygieneScanSummary } from './lib/summary.mjs';
import { PILLARS, parsePillars } from './lib/pillars.mjs';
import { detectWikiAdoption } from './lib/practice-detect.mjs';
import { formatPracticeCoverage } from './lib/pillar-report.mjs';
import { pipelineReviewConfigFindings } from './lib/pipeline-review-config.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(SCRIPT_DIR, '..', '..', '..'); // <plugin>/skills/audit-conventions/scripts -> <plugin>

const REPO_ROOT = process.cwd();
const FIX_MODE = process.argv.includes('--fix');
const APPLY_MODE = process.argv.includes('--apply');

// True only when the plugin source being walked *is* inside the repo under
// audit — i.e. a maintainer/dogfood run on the plugin repo itself, not a
// consumer running the installed cache. Author-time lints (e.g. the
// description-length cap) are actionable only in that case; emitting them in a
// consumer's audit would be un-fixable noise about the plugin's own files.
const rel = relative(REPO_ROOT, PLUGIN_ROOT);
const AUDITING_PLUGIN_SOURCE = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));

// Report-local retired-token needles for the stale-config --fix Manual-follow-up scan.
// Deliberately NOT merged into DEFAULT_RETIRED_TOKENS (lib/hygiene.mjs) — keeping it
// scoped avoids newly flagging mid-migration / C3 repos in plain audit. Keep the
// 'genvid:'/'genvid-dev:' entries (the two defaults for the components that moved to gvt-wiki are not mirrored here) in sync with DEFAULT_RETIRED_TOKENS if that changes.
const STALE_REPORT_TOKENS = ['genvid:', 'genvid-dev:', '.genvid-agent.json'];

async function main() {
  const state = await detectState(REPO_ROOT);

  if (FIX_MODE) {
    await runFix(state);
    return;
  }

  // A stale-named legacy config (.genvid-agent.json) carries the same schema
  // as .gvt-agent.json (issue #117/#118) — evaluate expectations against it
  // under its actual filename so the report shows its keys as satisfied
  // instead of flooding on a config file that (correctly) doesn't exist yet.
  let configFilename = '.gvt-agent.json';
  let cfgHasC3 = false;
  if (state === STATE_STALE_CONFIG) {
    configFilename = '.genvid-agent.json';
    try {
      const cfg = JSON.parse(await fs.readFile(join(REPO_ROOT, configFilename), 'utf8'));
      cfgHasC3 = hasC3Markers(cfg);
    } catch {
      // unreadable/invalid JSON — leave cfgHasC3 false; evaluateConfig below
      // will surface the read failure per-expectation.
    }
  }

  const components = await walkComponents(PLUGIN_ROOT);

  // Loaded here — before the expectation loop — because evaluateFile /
  // evaluateConfig below need `paths` to resolve overrides as they walk each
  // component's declared expectations. Reused (not reloaded) at the Practice
  // Coverage read further down.
  const repoConfig = await loadRepoConfig(configFilename);
  const pathOverrides = repoConfig?.paths;
  const { root: docsRoot, indexFile: docsIndex, unrepresentable: docsRootUnrepresentable } = resolveDocsRoot(pathOverrides, effectiveWikiDir(repoConfig));

  // Candidate order lives in lib/expect-prefer.mjs. Which candidate answers, and
  // the stop/pass-over rule, live in lib/candidate-resolution.mjs (ADR-0070,
  // ADR-0077). evaluateFile (audit-core) probes the one path chosen here.
  const resolveFile = async (entry) => {
    const { candidates, overridden, derived } = expectationCandidates(entry, { paths: pathOverrides, wikiDir: repoConfig?.wiki?.wikiDir });
    const r = await resolveCandidate(REPO_ROOT, entry.path, candidates);
    const viaPaths = overridden && candidates[0] !== entry.path ? candidates[0] : undefined;
    const viaDefault = derived ? candidates[0] : undefined;
    return { path: r.path, probe: r.probe, target: entry.path, candidates, described: r.candidate, found: r.found, skipped: r.skipped, viaPaths, viaDefault };
  };
  const resolveConfig = (entry) => {
    const declaredIn = entry.in ?? configFilename;
    const inFile = resolveExpectationPath(pathOverrides, declaredIn);
    return { path: join(REPO_ROOT, inFile), source: inFile, target: `${entry.key} in ${declaredIn}`, viaPaths: inFile !== declaredIn ? inFile : undefined };
  };

  // Ungated: a component that failed to load is a plugin defect in any audit,
  // including a consumer run. The loop below skips it (`expects` is null).
  const findings = [...loadFailureDiagnostics(components)];
  const declaredPaths = new Set();
  const fileEntries = [];
  for (const component of components) {
    const expects = component.expects;
    if (!expects) continue;

    for (const entry of expects.files ?? []) {
      declaredPaths.add(entry.path);
      fileEntries.push(entry);
      const where = await resolveFile(entry);
      const finding = await evaluateFile(component, entry, () => where);
      findings.push(
        where.candidates.length > 1
          ? { ...finding, candidates: where.candidates, described: where.described, describedKind: where.found.kind, skipped: where.skipped }
          : where.viaPaths !== undefined
            ? { ...finding, viaPaths: where.viaPaths }
            : where.viaDefault !== undefined
              ? { ...finding, viaDefault: where.viaDefault }
              : finding,
      );
    }
    for (const entry of expects.config ?? []) {
      const where = resolveConfig(entry);
      const finding = await evaluateConfig(component, entry, () => where);
      findings.push(where.viaPaths !== undefined ? { ...finding, viaPaths: where.viaPaths } : finding);
    }
    for (const entry of expects.tools ?? []) {
      findings.push(evaluateTool(component, entry));
    }
  }
  // Surfaces a `paths` key that doesn't match any declared expectation path
  // (typo, retired path) or an unusable override value — otherwise a mistyped
  // key is silently inert, which is the defect this wiring exists to fix.
  findings.push(...overrideFindings(pathOverrides, declaredPaths));

  // A document left at the 5.x `docs/` location the wiki default replaced
  // would otherwise go unread without a word (lib/legacy-locations.mjs).
  findings.push(...legacyLocationFindings(await legacyLocations(REPO_ROOT, repoConfig, fileEntries)));

  // The review-pipeline skill's optional block, checked with that skill's own
  // validator (lib/pipeline-review-config.mjs).
  findings.push(...(await pipelineReviewConfigFindings(repoConfig)));

  const hostDrift = await evaluateHostDrift(configFilename);
  if (hostDrift) findings.push(hostDrift);

  const conventionsDrift = await evaluateConventionsDrift(state, PLUGIN_ROOT);
  if (conventionsDrift) findings.push(conventionsDrift);

  for (const finding of evaluateDescriptionLengths(components)) findings.push(finding);
  for (const finding of evaluatePillarDeclarations(components)) findings.push(finding);

  // Author-time lint (maintainer/dogfood run only): the repo-root README's
  // Skills table / Agents list must stay in sync with plugin/skills + plugin/agents.
  if (AUDITING_PLUGIN_SOURCE) {
    const readme = await readFileOrNull(join(REPO_ROOT, 'README.md'));
    const { skill: skillNames, agent: agentNames } = inventoryNames(components);
    findings.push(...checkReadmeInventory(readme, skillNames, agentNames));

    // Also author-time-only, but `error` rather than the family's usual
    // `warning`: a consumer can't fix the plugin's own principle citations
    // (the check is confined to this repo's `plugin/` tree, so it can only
    // ever break this repo's own build, never a consumer's), and a
    // mis-pointed citation silently repoints agent guidance at the wrong
    // principle — a functional regression, not a doc-tidiness gap.
    findings.push(...(await scanPrincipleCitations(REPO_ROOT)));

    // Also `error`, but the gate carries a DIFFERENT weight here — do not read
    // the argument above as covering this call too. The principle-citation
    // scanner is confined to this repo's `plugin/` tree, so it is inherently
    // un-runnable against a consumer; this scanner's citing corpus reaches the
    // repo-root `docs/` tree, including `docs/decisions/` — a directory
    // consuming repos also have, because `create-adr` scaffolds it. Run
    // ungated, this check would impose the content-anchor convention on every
    // consumer's ADRs and fail their `commands.validate` over prose the plugin
    // does not own. The citing corpus also now reaches the repo-root `wiki/`
    // tree, which a consumer likewise has once gvt-wiki's `maintain-wiki` scaffolds one —
    // so the same exposure applies there too.
    //
    // What makes `error` safe is therefore the gate itself, not the scanner's
    // reach: AUDITING_PLUGIN_SOURCE is derived from the AUDITED repo (`relative(
    // REPO_ROOT, PLUGIN_ROOT)` above), so inside this block "repo-root
    // `docs/decisions/`" — and, since the corpus widened, "repo-root `wiki/`" —
    // can only ever mean *this* repo's own trees. Move this call outside the
    // block and the severity stops being defensible.
    findings.push(...(await scanPointerAnchors(REPO_ROOT)));
  }

  const hygiene = await loadHygieneConfig(configFilename);
  // wikiDir/rawDir come from repoConfig's `wiki` block (already loaded above
  // for wikiAdoption), not the `hygiene` block — same shared hygieneOpts
  // object passed to all three scanners below. scanRetiredTokens reads
  // wikiDir to WALK <wikiDir>/ (ADR-0015 decision 2); scanBrokenLinks reads
  // it to DECLINE bundle-resident candidates it already sees via docsRoot
  // (ADR-0053) — see each scanner's own call site in lib/hygiene.mjs. rawDir
  // folds into effectiveExcludes for whichever scanners it's nested inside.
  //
  // The docs root now defaults to <wikiDir>/ (resolveDocsRoot above), so the
  // link and orphan declines (ADR-0053) must not follow the default alone: a
  // repo with no `wiki` block has not adopted the wiki, and its <wikiDir>/ is
  // checked as plain documentation. wikiDir is therefore set only when the
  // block is present (`"wiki": {}` is enough), and rawDir already comes from
  // that block alone.
  const hasWikiBlock = repoConfig?.wiki !== undefined;
  const hygieneOpts = {
    retiredTokens: hygiene?.retiredTokens,
    excludePaths: hygiene?.excludePaths,
    paths: pathOverrides,
    docsRoot,
    docsIndex,
    decisionsDir: resolveDeclaredPath(repoConfig, 'docs/decisions/').path,
    wikiDir: hasWikiBlock ? effectiveWikiDir(repoConfig) : undefined,
    rawDir: repoConfig?.wiki?.rawDir,
  };
  findings.push(...(await scanRetiredTokens(REPO_ROOT, hygieneOpts)));
  findings.push(...(await scanBrokenLinks(REPO_ROOT, hygieneOpts)));
  findings.push(...(await scanOrphanedDocs(REPO_ROOT, hygieneOpts)));

  // Report-only lines for the Summary below — NOT pushed into `findings`
  // (that would render as extra Info bullets on this repo and desync the
  // pinned bullet-count acceptance check). One line per hygiene scanner, built
  // from the same corpora the scanners read (hygieneCorpora, lib/hygiene.mjs):
  // each states what that scanner examined, so "scanned N files and found
  // nothing" stays distinguishable from "found nothing because there was
  // nothing to scan" — the exact false-green #384 reports for a relocated
  // docs root. See hygieneScanSummary / formatScanSummary (lib/summary.mjs).
  const scanSummary = hygieneScanSummary(await hygieneCorpora(REPO_ROOT, hygieneOpts), {
    unrepresentable: docsRootUnrepresentable,
    retiredTokens: hygieneOpts.retiredTokens,
  });

  // Practice Coverage (epic #142): the plugin-side census is derived from the
  // same `components` walk used for expectations above (pillarCensus below
  // carries each entry's raw `metadata.pillar` scalar — computePluginCoverage
  // parses it itself); the consumer-side adoption verdict is currently wired
  // for the `environment` pillar only (the wiki — the only pillar with a
  // detector today, per lib/practice-detect.mjs). The whole detector result
  // goes through, so a partial verdict names its missing signals (#390).
  const wikiAdoption = await detectWikiAdoption(REPO_ROOT, repoConfig);
  const practices = { environment: wikiAdoption };

  const pillarCensus = components.map((c) => ({
    name: c.name, type: c.type, pillar: c.frontmatter?.metadata?.pillar,
  }));
  const report = formatReport(state, findings, { cfgHasC3, pillarCensus, practices, scanSummary });
  console.log(report);

  process.exit(auditExitCode(findings));
}

// ---- evaluate --------------------------------------------------------------

// Cross-checks .gvt-agent.json `repo.host` against the actual git remote and
// returns a non-fatal warning finding on mismatch (or null when there's nothing
// to flag). This is a repo-health check, not a per-component expectation — a
// stale host misleads host-specific skills (create-pr, release-*) at the start
// of a session, and repos do migrate hosts (Bitbucket → GitHub).
async function evaluateHostDrift(configFilename = '.gvt-agent.json') {
  let configuredHost;
  try {
    const raw = await fs.readFile(join(REPO_ROOT, configFilename), 'utf8');
    configuredHost = resolveKey(JSON.parse(raw), 'repo.host').value;
  } catch {
    return null; // no config / unreadable — other findings cover that
  }

  const drift = detectHostDrift({ configuredHost, remoteUrl: gitRemoteUrl(REPO_ROOT) });
  if (!drift) return null;

  return {
    kind: 'host-drift',
    ok: false,
    severity: 'warning',
    detail:
      `\`repo.host\` is \`${drift.configured}\` but the \`origin\` remote is a ` +
      `${drift.inferred} URL — set \`repo.host\` to \`${drift.inferred}\` in ` +
      `.gvt-agent.json (or update the remote).`,
  };
}

// Compares the repo-root CONVENTIONS.md against the plugin's canonical copy
// and flags drift (non-fatal — a repo-health check, not a per-component
// expectation). Only meaningful once a repo has actually migrated: a
// greenfield/legacy/stale-config repo either has no CONVENTIONS.md yet or is
// mid-migration, so drift there is covered by other findings instead. Absence
// of a repo-root CONVENTIONS.md is itself NOT flagged — this very repo has no
// root CONVENTIONS.md (only plugin/CONVENTIONS.md), and flagging it would make
// this repo's own dogfood `commands.validate` permanently noisy.
async function evaluateConventionsDrift(state, pluginRoot) {
  if (state !== STATE_MIGRATED && state !== STATE_STALE_CONFIG) return null;

  let repoContent;
  try {
    repoContent = await fs.readFile(join(REPO_ROOT, 'CONVENTIONS.md'), 'utf8');
  } catch {
    return null; // no root CONVENTIONS.md — nothing to compare, stay silent
  }

  const canonicalContent = await fs.readFile(join(pluginRoot, 'CONVENTIONS.md'), 'utf8');
  if (repoContent === canonicalContent) return null;

  return {
    kind: 'conventions-drift',
    ok: false,
    severity: 'warning',
    detail:
      "CONVENTIONS.md has drifted from the plugin's canonical copy — run " +
      '`/gvt-dev:audit-conventions --fix` to preview the resync.',
  };
}

// Author-time lint: flag any skill/agent whose rendered description exceeds the
// session listing's `skillListingMaxDescChars` cap, since over-cap descriptions
// are silently truncated in the listing. Non-fatal warnings (repo-health, not a
// contract expectation), and only in a maintainer run against the plugin source
// — a consumer can't fix the plugin's own descriptions.
function evaluateDescriptionLengths(components) {
  if (!AUDITING_PLUGIN_SOURCE) return [];
  const findings = [];
  for (const c of components) {
    const descChars = descriptionLengthOf(c.frontmatter);
    if (descChars > MAX_DESCRIPTION_CHARS) {
      findings.push({
        kind: 'desc-length',
        ok: false,
        severity: 'warning',
        detail:
          `${c.type} \`${c.name}\` description is ${descChars} chars, over the ` +
          `${MAX_DESCRIPTION_CHARS}-char \`skillListingMaxDescChars\` cap — it is ` +
          `silently truncated in the skill listing. Trim it.`,
      });
    }
  }
  return findings;
}

// Author-time lint: flag any skill/agent whose `metadata.pillar` names an id
// not in PILLARS (e.g. a typo like `enviroment`). Non-fatal warning, and only
// in a maintainer/dogfood run against the plugin source — a consumer's audit
// walks the installed cache, whose pillar declarations a consumer can't fix.
function evaluatePillarDeclarations(components) {
  if (!AUDITING_PLUGIN_SOURCE) return [];
  const validIds = new Set(PILLARS.map((p) => p.id));
  const findings = [];
  for (const c of components) {
    for (const id of parsePillars(c.frontmatter?.metadata?.pillar)) {
      if (validIds.has(id)) continue;
      findings.push({
        kind: 'pillar-unknown',
        ok: false,
        severity: 'warning',
        detail:
          `${c.type} \`${c.name}\` declares unknown pillar \`${id}\` — expected one of: ` +
          `${[...validIds].join(', ')}.`,
      });
    }
  }
  return findings;
}

// Reads the full parsed config file (graceful — missing/unreadable/invalid
// JSON all resolve to undefined). Used for cross-cutting reads (e.g. the
// `wiki` block feeding Practice Coverage's Environment adoption verdict)
// that aren't a per-component expectation.
async function loadRepoConfig(configFilename = '.gvt-agent.json') {
  try {
    const raw = await fs.readFile(join(REPO_ROOT, configFilename), 'utf8');
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

// Reads the optional `hygiene` block from the repo's config file (graceful —
// missing file, missing key, or invalid JSON all resolve to undefined so the
// hygiene scanners fall back to their own baked-in defaults). Not merged with
// the per-component config reads above since this is a repo-health check, not
// a component expectation.
async function loadHygieneConfig(configFilename = '.gvt-agent.json') {
  try {
    const raw = await fs.readFile(join(REPO_ROOT, configFilename), 'utf8');
    return JSON.parse(raw).hygiene;
  } catch {
    return undefined;
  }
}

// ---- helpers ---------------------------------------------------------------

async function readFileOrNull(path) {
  try {
    return await fs.readFile(path, 'utf8');
  } catch {
    return null;
  }
}

// ---- report ----------------------------------------------------------------

function formatReport(state, findings, { cfgHasC3 = false, pillarCensus = [], practices = {}, scanSummary = null } = {}) {
  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');
  const infos = findings.filter((f) => f.severity === 'info');

  const lines = [];
  lines.push('## Audit Results');
  lines.push('');
  lines.push(`State: ${state}`);
  lines.push('');

  if (errors.length > 0) {
    lines.push('### Errors (must fix)');
    for (const f of errors) lines.push(formatFinding(f));
    lines.push('');
  }
  if (warnings.length > 0) {
    lines.push('### Warnings');
    for (const f of warnings) lines.push(formatFinding(f));
    lines.push('');
  }
  if (infos.length > 0) {
    lines.push('### Info (optional)');
    for (const f of infos) lines.push(formatFinding(f));
    lines.push('');
  }

  const coverage = formatPracticeCoverage(pillarCensus, practices);
  if (coverage) {
    lines.push(coverage);
    lines.push('');
  }

  lines.push(...renderSummary({ findings, scanSummary }));
  if (state === STATE_LEGACY) {
    lines.push('');
    lines.push('> Run `--fix` to migrate from the legacy template-rendered setup.');
  } else if (state === STATE_GREENFIELD) {
    lines.push('');
    lines.push('> Run `--fix` to scaffold the four convention files.');
  } else if (state === STATE_STALE_CONFIG) {
    lines.push('');
    if (cfgHasC3) {
      lines.push(
        '> Legacy `.genvid-agent.json` with C3 markers detected. Run `--fix` to see the '
        + 'port-and-keep steps (it will NOT auto-rename).',
      );
    } else {
      lines.push('> Legacy `.genvid-agent.json` detected (pre-`gvt` name). Run `--fix` to rename it to `.gvt-agent.json`.');
    }
  }

  return lines.join('\n');
}

function formatFinding(f) {
  // Repo-health / author-lint findings (host-drift, conventions-drift,
  // desc-length, the hygiene scanners' retired-token/broken-link/
  // orphaned-doc/orphan-check-skipped/link-check-skipped, readme-inventory,
  // principle-citation, path-override, and legacy-location) aren't tied to a
  // component/expectation — they carry a self-contained detail string.
  const SELF_CONTAINED_KINDS = [
    'host-drift',
    'conventions-drift',
    'desc-length',
    'retired-token',
    'broken-link',
    'orphaned-doc',
    'orphan-check-skipped',
    'link-check-skipped',
    'readme-inventory',
    'principle-citation',
    'pillar-unknown',
    'path-override',
    'legacy-location',
    'component-unreadable',
    'component-malformed',
  ];
  // The pointer-anchor scanner is matched by PREFIX rather than enumerated: it
  // emits eight kinds that all share the `pointer-` prefix, all self-contained,
  // and the set grows with the ratchet. Without this the pointer findings
  // render through the component branch below with `f.component` undefined.
  if (SELF_CONTAINED_KINDS.includes(f.kind) || f.kind.startsWith('pointer-')) return `- ${f.detail}`;
  const reason = f.reason ? ` Reason: ${f.reason}` : '';
  const shown = f.candidates ? formatCandidateTarget(f) : `${formatOverrideTarget(f.target, f.viaPaths, f.viaDefault)} — ${f.detail}`;
  return `- **${f.component}** expects ${f.kind === 'tool' ? `tool \`${f.target}\` — ${f.detail}` : shown}.${reason}`;
}

// ---- --fix orchestration ---------------------------------------------------

// Scans for the stale-report retired-token needles (see STALE_REPORT_TOKENS
// above) and reduces the hits to CLAUDE.md / <docsRoot>/ files only, in the
// same { file, hint } shape formatDanglingReport expects. Report-only — no
// rewriting. Callers resolve docsRoot via resolveDocsRoot before calling, same
// as main()'s hygieneOpts; the 'docs' parameter default is only a fallback.
async function staleFollowup(docsRoot = 'docs', paths = undefined) {
  const hits = await scanRetiredTokens(REPO_ROOT, { retiredTokens: STALE_REPORT_TOKENS, docsRoot, paths });
  return hits
    .filter((h) => h.file === 'CLAUDE.md' || h.file.startsWith(`${docsRoot}/`))
    .map((h) => ({ file: h.file, hint: `line ${h.line} uses retired token '${h.token}'` }));
}

async function runFix(state) {
  // Mirrors main()'s STATE_STALE_CONFIG config-filename handling (a stale
  // `.genvid-agent.json` carries the same schema as `.gvt-agent.json`) so a
  // `paths` override in that legacy file is honored by staleFollowup below,
  // the same as it would be in a plain audit run.
  const fixConfigFilename = state === STATE_STALE_CONFIG ? '.genvid-agent.json' : '.gvt-agent.json';
  const fixRepoConfig = await loadRepoConfig(fixConfigFilename);
  const { root: fixDocsRoot } = resolveDocsRoot(fixRepoConfig?.paths, effectiveWikiDir(fixRepoConfig));

  if (APPLY_MODE && !(await workingTreeClean())) {
    console.error('## --fix --apply\n');
    console.error(`State: ${state}\n`);
    console.error('Refusing to apply with a dirty working tree. Commit or stash your changes first,');
    console.error('so the migration lands as a reviewable diff with nothing else mixed in.');
    console.error('(The --fix dry-run writes nothing to your repo and runs fine on a dirty tree — preview there first.)');
    process.exit(1);
  }

  let plan;
  if (state === STATE_GREENFIELD) {
    plan = await planGreenfield(REPO_ROOT, PLUGIN_ROOT);
  } else if (state === STATE_STALE_CONFIG) {
    plan = await planStaleConfig(REPO_ROOT, PLUGIN_ROOT);
  } else if (state === STATE_MIGRATED) {
    const entries = (await walkComponents(PLUGIN_ROOT)).flatMap((c) => c.expects?.files ?? []);
    plan = await planMigratedResync(REPO_ROOT, PLUGIN_ROOT, { config: fixRepoConfig, entries });
  } else {
    // STATE_LEGACY
    const snapshotPath = join(SCRIPT_DIR, 'legacy-manifest-snapshot.json');
    const snapshot = JSON.parse(await fs.readFile(snapshotPath, 'utf8'));
    plan = await planLegacy(REPO_ROOT, PLUGIN_ROOT, snapshot);
  }

  if (!APPLY_MODE) {
    console.log(formatPlanDryRun(plan));
    if (state === STATE_STALE_CONFIG) console.log('\n' + formatDanglingReport(await staleFollowup(fixDocsRoot, fixRepoConfig?.paths)));
    savePreviewedPlan(REPO_ROOT, plan);
    process.exit(0);
  }

  console.log(`## --fix --apply (state: ${plan.state})\n`);
  const previewed = loadPreviewedPlan(REPO_ROOT);
  const results = await applyPlan(plan, REPO_ROOT);
  console.log(formatApplyResults(results));

  if (previewed !== null) {
    const diff = diffPlans(previewed, plan);
    const reconLine = formatReconciliation(
      diff,
      previewed.actions.length,
      previewed.actions.length - diff.dropped.length,
    );
    if (reconLine) console.log('\n' + reconLine);
  } else {
    console.log('\nNo previewed plan found to reconcile against — run --fix first to preview, then --fix --apply.');
  }

  // Surface anything the plan could not clean up automatically (stale doc/text
  // references, orphaned sidecars) so the user has an explicit follow-up list.
  if (plan.state === STATE_LEGACY) {
    const warnings = await scanDanglingReferences(REPO_ROOT);
    console.log('\n' + formatDanglingReport(warnings));
  }
  if (plan.state === STATE_STALE_CONFIG) {
    console.log('\n' + formatDanglingReport(await staleFollowup(fixDocsRoot, fixRepoConfig?.paths)));
  }

  clearPreviewedPlan(REPO_ROOT);

  const failed = results.filter((r) => !r.ok);
  process.exit(failed.length > 0 ? 1 : 0);
}

async function workingTreeClean() {
  const result = spawnSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    // Not a git repo, or git unavailable — let the operation proceed but warn.
    return true;
  }
  return result.stdout.trim() === '';
}

function formatPlanDryRun(plan) {
  const lines = ['## --fix dry-run'];
  lines.push('');
  lines.push(`State: ${plan.state}`);
  lines.push('');
  lines.push(`The following ${plan.actions.length} action${plan.actions.length === 1 ? '' : 's'} would be applied:`);
  lines.push('');
  let i = 1;
  for (const action of plan.actions) {
    lines.push(`${i}. ${action.summary}`);
    i++;
  }
  lines.push('');
  lines.push('Re-run with `--fix --apply` to actually apply these changes.');
  lines.push('No changes have been written to your repo.');
  return lines.join('\n');
}

function formatApplyResults(results) {
  const lines = [];
  for (const r of results) {
    const prefix = r.ok ? '✓' : '✗';
    lines.push(`${prefix} ${r.summary}${r.error ? ` — ${r.error}` : ''}`);
  }
  const ok = results.filter((r) => r.ok).length;
  const failed = results.length - ok;
  lines.push('');
  lines.push(`Applied ${ok}/${results.length} actions${failed > 0 ? ` (${failed} failed)` : ''}.`);
  lines.push('');
  lines.push('Review the changes with `git status` / `git diff` and commit when ready.');
  return lines.join('\n');
}

function formatDanglingReport(warnings) {
  const lines = ['### Manual follow-up'];
  lines.push('');
  if (warnings.length === 0) {
    lines.push('No dangling references detected. Nothing left to clean up by hand.');
    return lines.join('\n');
  }
  lines.push('The migration could not clean these up automatically — review and fix by hand:');
  lines.push('');
  for (const w of warnings) {
    lines.push(`- \`${w.file}\` — ${w.hint}.`);
  }
  return lines.join('\n');
}

main().catch((err) => {
  // Apply can throw after the dry-run persisted a plan (e.g. applyPlan or
  // scanDanglingReferences fails) — drop the snapshot so it never lingers in
  // tmpdir or gets reconciled against by a later --apply. No-op when absent.
  clearPreviewedPlan(REPO_ROOT);
  console.error('audit failed:', err);
  process.exit(2);
});
