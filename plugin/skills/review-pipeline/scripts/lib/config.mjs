// The review-pipeline areas and checks, their default thresholds, and the
// `pipelineReview` block of .gvt-agent.json that adjusts them.
//
// validateConfig is pure and returns a list of problems. The review runs it
// before any check, and audit-conventions can call the same function, so the
// block has one validator.

export const AREAS = [
  { id: 'safety', title: 'Safety' },
  { id: 'freshness', title: 'Freshness' },
  { id: 'efficiency', title: 'Efficiency' },
  { id: 'quality', title: 'Quality of the tooling' },
];

// One entry per check. `thresholds` holds the defaults that a project can
// override under pipelineReview.thresholds.<check id>.
export const CHECKS = [
  { id: 'secrets', area: 'safety', title: 'Secrets in tracked files', thresholds: {} },
  { id: 'workflow-permissions', area: 'safety', title: 'CI workflow permissions and tokens', thresholds: {} },
  { id: 'hooks', area: 'safety', title: 'Installed hooks', thresholds: {} },
  { id: 'permissions', area: 'safety', title: 'Permission allow-lists', thresholds: {} },
  { id: 'dependencies', area: 'freshness', title: 'Dependencies against their latest releases', thresholds: { maxMajorBehind: 0 } },
  { id: 'runtime', area: 'freshness', title: 'Runtime versions', thresholds: {} },
  { id: 'ci-actions', area: 'freshness', title: 'CI actions', thresholds: {} },
  { id: 'mcp-pins', area: 'freshness', title: 'Plugin and MCP server versions', thresholds: {} },
  { id: 'ci-runs', area: 'efficiency', title: 'CI duration and failure rate', thresholds: { limit: 100, maxFailureRate: 0.2, maxMedianMinutes: 15 } },
  { id: 'release-steps', area: 'efficiency', title: 'Steps to ship a release', thresholds: { maxSteps: 25 } },
  { id: 'context-cost', area: 'efficiency', title: 'Context loaded in each session', thresholds: { maxDescriptionTokens: 4000, maxClaudeMdTokens: 4000 } },
  { id: 'script-tests', area: 'quality', title: 'Tests of scripts and hooks', thresholds: {} },
  { id: 'inline-scripts', area: 'quality', title: 'Scripts kept as prose', thresholds: { maxLines: 15 } },
  { id: 'duplicates', area: 'quality', title: 'Files duplicated across repositories', thresholds: { minLines: 20, minSimilarity: 0.8 } },
  { id: 'conventions-audit', area: 'quality', title: 'Convention contract and documentation drift (audit-conventions)', thresholds: {} },
  { id: 'refactor-audit', area: 'quality', title: 'Whole-repository refactoring audit', thresholds: {} },
];

const STRING_KEYS = ['releaseDoc', 'metricsCommand', 'refactorAuditCommand', 'fileIssue'];
const KNOWN_KEYS = new Set(['skip', 'thresholds', 'compareWith', ...STRING_KEYS]);

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * Validates a pipelineReview block. Returns [] when the block is valid or
 * absent. Each problem is { key, detail }.
 */
export function validateConfig(block) {
  if (block === undefined) return [];
  const problems = [];
  const add = (key, detail) => problems.push({ key: `pipelineReview${key ? '.' + key : ''}`, detail });
  if (block === null || typeof block !== 'object' || Array.isArray(block)) {
    add('', 'must be an object');
    return problems;
  }
  for (const key of Object.keys(block)) {
    if (!KNOWN_KEYS.has(key)) add(key, `unknown key; known keys are ${[...KNOWN_KEYS].join(', ')}`);
  }
  const ids = new Set([...AREAS.map((a) => a.id), ...CHECKS.map((c) => c.id)]);
  if (block.skip !== undefined) {
    if (!isStringArray(block.skip)) add('skip', 'must be an array of area or check ids');
    else for (const id of block.skip) if (!ids.has(id)) add('skip', `"${id}" is not an area or a check id`);
  }
  if (block.thresholds !== undefined) {
    const t = block.thresholds;
    if (t === null || typeof t !== 'object' || Array.isArray(t)) {
      add('thresholds', 'must be an object keyed by check id');
    } else {
      for (const [checkId, values] of Object.entries(t)) {
        const check = CHECKS.find((c) => c.id === checkId);
        if (!check) {
          add(`thresholds.${checkId}`, 'is not a check id');
          continue;
        }
        if (values === null || typeof values !== 'object' || Array.isArray(values)) {
          add(`thresholds.${checkId}`, 'must be an object of numbers');
          continue;
        }
        for (const [name, value] of Object.entries(values)) {
          if (!(name in check.thresholds)) {
            const known = Object.keys(check.thresholds);
            add(`thresholds.${checkId}.${name}`, known.length ? `unknown threshold; known: ${known.join(', ')}` : 'this check has no thresholds');
          } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
            add(`thresholds.${checkId}.${name}`, 'must be a number of 0 or more');
          }
        }
      }
    }
  }
  if (block.compareWith !== undefined && !isStringArray(block.compareWith)) add('compareWith', 'must be an array of folder paths');
  for (const key of STRING_KEYS) {
    if (block[key] !== undefined && (typeof block[key] !== 'string' || block[key].trim() === '')) add(key, 'must be a non-empty string');
  }
  if (typeof block.fileIssue === 'string') {
    for (const ph of ['{title}', '{bodyFile}']) {
      if (!block.fileIssue.includes(ph)) add('fileIssue', `must contain the ${ph} placeholder`);
    }
  }
  return problems;
}

/**
 * Resolves a valid (or absent) block into the settings the checks read:
 * { skipped(checkId) -> reason|null, threshold(checkId, name), compareWith, ... }.
 */
export function resolveConfig(block = {}) {
  const skip = new Set(block.skip ?? []);
  return {
    skipReason(check) {
      if (skip.has(check.area)) return `area "${check.area}" is skipped in pipelineReview.skip`;
      if (skip.has(check.id)) return `check "${check.id}" is skipped in pipelineReview.skip`;
      return null;
    },
    threshold(checkId, name) {
      const override = block.thresholds?.[checkId]?.[name];
      if (override !== undefined) return override;
      return CHECKS.find((c) => c.id === checkId)?.thresholds[name];
    },
    compareWith: block.compareWith ?? [],
    releaseDoc: block.releaseDoc,
    metricsCommand: block.metricsCommand,
    refactorAuditCommand: block.refactorAuditCommand,
    fileIssue: block.fileIssue,
  };
}
