// Safety area: secrets in tracked files, CI workflow permissions and tokens,
// installed hooks, and permission allow-lists.

import { join } from 'node:path';
import { finding, lines, mask, notRun, readJsonOrNull, withFindings, workflowFiles } from '../util.mjs';

// Each pattern names a well-known credential format. A match is a candidate,
// not a confirmed secret: the report says so, and masks the value.
export const SECRET_PATTERNS = [
  { name: 'private key block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { name: 'AWS access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: 'API secret key', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/ },
  {
    name: 'credential assigned a literal',
    re: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["']([^"'\s]{12,})["']/i,
    // A template, an environment reference or a placeholder is not a secret.
    ignore: (value) => /[{}$<>]|x{4,}|example|placeholder|changeme|your[_-]/i.test(value ?? ''),
  },
];

const BINARY_EXT = /\.(?:png|jpe?g|gif|ico|webp|pdf|zip|gz|tgz|woff2?|ttf|eot|mp[34]|wav|ogg|exe|dll|so|dylib|bin|lock)$/i;
const MAX_SCAN_BYTES = 1024 * 1024;

export async function secrets(ctx) {
  const tracked = ctx.tracked();
  if (!tracked) return notRun('git ls-files failed: the folder is not a git repository, or git is not installed');
  const files = tracked.filter((f) => !BINARY_EXT.test(f));
  const hits = [];
  for (const f of files) {
    const text = await ctx.read(f);
    if (text === null || text.length > MAX_SCAN_BYTES || text.includes('\0')) continue;
    lines(text).forEach((l, i) => {
      for (const p of SECRET_PATTERNS) {
        const m = l.match(p.re);
        if (!m) continue;
        if (p.ignore?.(m[1])) continue;
        hits.push({ file: f, line: i + 1, kind: p.name, sample: mask(m[1] ?? m[0]) });
        break;
      }
    });
  }
  const measured = [`${files.length} tracked text files scanned for ${SECRET_PATTERNS.length} credential patterns`];
  const findings = hits.map((h) =>
    finding(
      h.kind === 'credential assigned a literal' ? 'medium' : 'high',
      `Possible ${h.kind} in ${h.file}`,
      [`${h.file}:${h.line} matches the ${h.kind} pattern (${h.sample})`],
      'Check the value. If it is a real credential, revoke it, remove it from the file and from history, and read it from a secret store instead.',
    ),
  );
  return withFindings(measured, findings, ['Only well-known credential formats are matched; git history is not scanned.']);
}

export async function workflowPermissions(ctx) {
  const wf = workflowFiles(ctx.tracked());
  if (!wf.length) return notRun('no CI workflow is tracked under .github/workflows');
  const findings = [];
  const measured = [];
  for (const f of wf) {
    const text = (await ctx.read(f)) ?? '';
    const secretsUsed = [...new Set([...text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))];
    measured.push(`${f}: ${secretsUsed.length ? `uses secrets ${secretsUsed.join(', ')}` : 'uses no secret'}`);
    if (!/^permissions:/m.test(text)) {
      findings.push(
        finding('medium', `${f} sets no top-level permissions`, [`${f} has no top-level \`permissions:\` key, so its GITHUB_TOKEN gets the repository default`], 'Add a top-level `permissions:` block with the least access the jobs need, for example `contents: read`.'),
      );
    }
    lines(text).forEach((l, i) => {
      if (/permissions:\s*write-all/.test(l)) {
        findings.push(finding('high', `${f} grants write-all permissions`, [`${f}:${i + 1}: ${l.trim()}`], 'Replace `write-all` with the specific scopes the job needs.'));
      }
      if (/^\s*pull_request_target\s*:?/.test(l)) {
        findings.push(
          finding('high', `${f} runs on pull_request_target`, [`${f}:${i + 1}: ${l.trim()}`], 'Check that the workflow never checks out or runs code from the pull request with the privileged token; else use `pull_request`.'),
        );
      }
    });
  }
  return withFindings(measured, findings);
}

// The settings files that can install hooks and permission rules, with the
// scope each one has. The user file is read from the home folder.
function settingsSources(ctx) {
  return [
    { label: '.claude/settings.json (project, shared)', abs: join(ctx.repoRoot, '.claude', 'settings.json') },
    { label: '.claude/settings.local.json (project, local)', abs: join(ctx.repoRoot, '.claude', 'settings.local.json') },
    { label: '~/.claude/settings.json (user)', abs: join(ctx.home, '.claude', 'settings.json') },
  ];
}

const RISKY_COMMAND = [
  { re: /\b(?:curl|wget)\b[^|]*\|\s*(?:ba|z)?sh\b/, why: 'downloads a script and runs it' },
  { re: /\bnpx\s+(?:-y\s+|--yes\s+)?(?!-)([@\w./-]+)(?:\s|$)/, why: 'runs an npm package that has no pinned version', test: (m) => !/@\d/.test(m[1]) },
];

function hookEntries(hooks, source) {
  const out = [];
  for (const [event, groups] of Object.entries(hooks ?? {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of g.hooks ?? []) out.push({ source, event, matcher: g.matcher ?? '*', command: h.command ?? h.type ?? '' });
    }
  }
  return out;
}

export async function hooks(ctx) {
  const entries = [];
  for (const s of settingsSources(ctx)) {
    const json = await readJsonOrNull(s.abs);
    if (json?.hooks) entries.push(...hookEntries(json.hooks, s.label));
  }
  for (const f of (ctx.tracked() ?? []).filter((x) => /(?:^|\/)hooks\/hooks\.json$/.test(x))) {
    const json = await ctx.readJson(f);
    if (json?.hooks) entries.push(...hookEntries(json.hooks, `${f} (plugin source)`));
  }
  const gitHookFiles = (ctx.tracked() ?? []).filter((f) => /^(?:lefthook\.ya?ml|\.lefthook\.ya?ml|\.pre-commit-config\.yaml|\.husky\/[^_][^/]*)$/.test(f));
  const measured = entries.map((e) => `${e.source}: ${e.event} [${e.matcher}] runs ${e.command}`);
  for (const f of gitHookFiles) measured.push(`git hook configuration: ${f}`);
  if (!measured.length) return withFindings(['no Claude Code hook and no git hook configuration found'], []);
  const findings = [];
  for (const e of entries) {
    for (const r of RISKY_COMMAND) {
      const m = e.command.match(r.re);
      if (m && (!r.test || r.test(m))) {
        findings.push(finding('medium', `A ${e.event} hook ${r.why}`, [`${e.source}: ${e.event} [${e.matcher}] runs ${e.command}`], 'Pin the code the hook runs (a vendored script or a pinned package version).'));
      }
    }
  }
  return withFindings(measured, findings, ['Hooks of installed plugins other than this repository\'s own are not listed.']);
}

// Allow rules wide enough to run any command of a kind without a prompt.
const BROAD_RULES = [
  { re: /^Bash(?:\(\*?(?::\*)?\))?$/, severity: 'high', why: 'allows every shell command' },
  { re: /^Bash\((?:sudo|rm|curl|wget|ssh|scp)\b[^)]*\*\)$/, severity: 'medium', why: 'allows a destructive or network command with any arguments' },
  { re: /^Bash\((?:git push|gh pr merge|npm publish|gh release)\b[^)]*\*\)$/, severity: 'medium', why: 'allows a publishing command with any arguments' },
  { re: /^(?:Write|Edit)(?:\(\*\*?\))?$/, severity: 'low', why: 'allows writes to any file without a prompt' },
];

export async function permissions(ctx) {
  const measured = [];
  const findings = [];
  let found = 0;
  for (const s of settingsSources(ctx)) {
    const json = await readJsonOrNull(s.abs);
    if (!json) continue;
    found++;
    const allow = json.permissions?.allow ?? [];
    measured.push(`${s.label}: ${allow.length} allow rules, ${(json.permissions?.deny ?? []).length} deny rules`);
    const mode = json.permissions?.defaultMode;
    if (mode === 'bypassPermissions') {
      findings.push(finding('high', `${s.label} sets defaultMode bypassPermissions`, [`${s.label}: permissions.defaultMode = bypassPermissions`], 'Use a narrower mode and explicit allow rules.'));
    }
    for (const rule of allow) {
      const hit = BROAD_RULES.find((b) => b.re.test(String(rule).trim()));
      if (hit) findings.push(finding(hit.severity, `${s.label} has a broad allow rule: ${rule}`, [`${s.label}: permissions.allow contains "${rule}", which ${hit.why}`], 'Narrow the rule to the commands and arguments the work needs.'));
    }
  }
  if (!found) return withFindings(['no Claude Code settings file found'], []);
  return withFindings(measured, findings);
}
