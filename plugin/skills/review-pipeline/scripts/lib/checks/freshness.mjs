// Freshness area: dependencies against their latest releases, runtime
// versions, CI actions, and plugin and MCP server versions.
//
// Every registry or network read goes through ctx.run, so a test stubs it.
// A failed read is a gap in the result or a not-run check, never a pass.

import { join } from 'node:path';
import { finding, installedPlugins, lines, majorOf, notRun, ownPlugins, readJsonOrNull, withFindings, workflowFiles } from '../util.mjs';

const FIXTURE_DIR = /(?:^|\/)(?:fixtures?|__fixtures__|test|tests)\//;
const OTHER_MANIFESTS = /(?:^|\/)(?:requirements\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(?:\.kts)?|composer\.json)$/;

/** Runs npm with one command string through the shell, so npm.cmd resolves on Windows. */
const npm = (ctx, args, cwd) => ctx.run(`npm ${args}`, [], { shell: true, cwd });

export async function dependencies(ctx) {
  const tracked = ctx.tracked() ?? [];
  // A test fixture's manifest is data, not a dependency of the project.
  const manifests = tracked.filter((f) => /(?:^|\/)package\.json$/.test(f) && !f.includes('node_modules/') && !FIXTURE_DIR.test(f));
  const others = tracked.filter((f) => OTHER_MANIFESTS.test(f) && !FIXTURE_DIR.test(f));
  const gaps = others.length ? [`Only npm manifests are checked; not checked: ${others.join(', ')}`] : [];
  if (!manifests.length) return others.length ? notRun(`no npm manifest; other manifests are not supported: ${others.join(', ')}`) : notRun('no dependency manifest is tracked');
  const maxBehind = ctx.config.threshold('dependencies', 'maxMajorBehind');
  const measured = [];
  const findings = [];
  for (const m of manifests) {
    const dir = m.includes('/') ? m.slice(0, m.lastIndexOf('/')) : '.';
    const pkg = await ctx.readJson(m);
    const declared = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
    if (!Object.keys(declared).length) {
      measured.push(`${m}: no dependency`);
      continue;
    }
    // npm outdated exits 1 when it finds outdated packages, so read stdout first.
    const r = npm(ctx, 'outdated --json', join(ctx.repoRoot, dir));
    let report;
    try {
      // An empty output is "nothing outdated" only when npm succeeded.
      report = r.stdout.trim() ? JSON.parse(r.stdout) : r.ok ? {} : null;
    } catch {
      report = null;
    }
    if (!report || report.error) {
      gaps.push(`${m}: npm outdated failed (${(report?.error?.summary ?? r.error ?? r.stderr ?? '').trim().split('\n')[0] || `exit ${r.code}`})`);
      continue;
    }
    let behindMinor = 0;
    for (const [name, info] of Object.entries(report)) {
      const entry = Array.isArray(info) ? info[0] : info;
      const current = entry.current ?? declared[name];
      const behind = majorOf(entry.latest) - majorOf(current);
      if (behind > maxBehind) {
        findings.push(
          finding('medium', `${name} is ${behind} major version(s) behind in ${m}`, [`${m}: ${name} at ${current}, latest ${entry.latest}`], `Plan an upgrade of ${name} to ${entry.latest}, with its migration notes.`),
        );
      } else {
        behindMinor++;
      }
    }
    measured.push(`${m}: ${Object.keys(declared).length} declared, ${Object.keys(report).length} outdated (${behindMinor} within the major-version threshold)`);
  }
  return withFindings(measured, findings, gaps);
}

/** Node versions declared by the repository: [{ where, value }]. */
async function declaredNodeVersions(ctx) {
  const out = [];
  for (const f of ['.nvmrc', '.node-version']) {
    const t = await ctx.read(f);
    if (t !== null && t.trim()) out.push({ where: f, value: t.trim() });
  }
  const tools = await ctx.read('.tool-versions');
  const m = tools?.match(/^nodejs\s+(\S+)/m);
  if (m) out.push({ where: '.tool-versions', value: m[1] });
  for (const f of (ctx.tracked() ?? []).filter((x) => /(?:^|\/)package\.json$/.test(x) && !x.includes('node_modules/'))) {
    const pkg = await ctx.readJson(f);
    if (pkg?.engines?.node) out.push({ where: `${f} engines.node`, value: pkg.engines.node });
  }
  for (const f of workflowFiles(ctx.tracked())) {
    lines((await ctx.read(f)) ?? '').forEach((l, i) => {
      const w = l.match(/node-version:\s*['"]?([^'"\s#]+)/);
      if (w) out.push({ where: `${f}:${i + 1} node-version`, value: w[1] });
    });
  }
  return out;
}

export async function runtime(ctx) {
  const declared = await declaredNodeVersions(ctx);
  if (!declared.length) return notRun('the repository declares no Node version (.nvmrc, .node-version, .tool-versions, engines.node, or a CI node-version)');
  const measured = declared.map((d) => `${d.where}: ${d.value}`);
  const gaps = [];
  const findings = [];
  const majors = [...new Set(declared.map((d) => majorOf(d.value)).filter((n) => !Number.isNaN(n)))];
  if (majors.length > 1) {
    findings.push(finding('medium', `The declared Node versions disagree (majors ${majors.join(', ')})`, measured, 'Declare one Node version, for example in .nvmrc, and make the CI and engines.node follow it.'));
  }
  // The latest LTS line, from the Node.js release index.
  const r = ctx.run('curl', ['-sfL', '--max-time', '20', 'https://nodejs.org/dist/index.json']);
  let lts;
  try {
    lts = JSON.parse(r.stdout).find((rel) => rel.lts);
  } catch {
    lts = undefined;
  }
  if (!lts) {
    gaps.push('The latest Node LTS release could not be read from nodejs.org, so the declared versions are not compared with it.');
  } else {
    measured.push(`latest Node LTS: ${lts.version} (${lts.lts})`);
    const ltsMajor = majorOf(lts.version);
    const oldest = Math.min(...majors);
    if (oldest < ltsMajor) {
      findings.push(finding('low', `A declared Node version (major ${oldest}) is older than the latest LTS (major ${ltsMajor})`, measured, `Plan the move to Node ${ltsMajor}; check its end-of-life date for the urgency.`));
    }
  }
  return withFindings(measured, findings, gaps);
}

const MOVING_REF = /^(?:main|master|latest|dev|develop|HEAD)$/;

export async function ciActions(ctx) {
  const wf = workflowFiles(ctx.tracked());
  if (!wf.length) return notRun('no CI workflow is tracked under .github/workflows');
  const uses = new Map(); // "owner/repo@ref" -> [locations]
  for (const f of wf) {
    lines((await ctx.read(f)) ?? '').forEach((l, i) => {
      const m = l.match(/^\s*-?\s*uses:\s*['"]?([^'"\s#]+)/);
      if (!m || m[1].startsWith('./') || m[1].startsWith('docker://')) return;
      const key = m[1];
      if (!uses.has(key)) uses.set(key, []);
      uses.get(key).push(`${f}:${i + 1}`);
    });
  }
  const measured = [`${uses.size} distinct actions or reusable workflows referenced`];
  const findings = [];
  const gaps = [];
  const latestByRepo = new Map();
  for (const [ref, where] of uses) {
    const at = ref.lastIndexOf('@');
    const target = at === -1 ? ref : ref.slice(0, at);
    const version = at === -1 ? '' : ref.slice(at + 1);
    const repo = target.split('/').slice(0, 2).join('/');
    if (!version || MOVING_REF.test(version)) {
      findings.push(finding('medium', `${target} is not pinned to a version`, where.map((w) => `${w}: uses ${ref}`), 'Pin the action to a release tag or a commit SHA.'));
      continue;
    }
    if (/^[0-9a-f]{40}$/.test(version)) {
      measured.push(`${ref}: pinned to a commit SHA; its release is not compared`);
      continue;
    }
    if (!latestByRepo.has(repo)) {
      const r = ctx.run('gh', ['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name']);
      latestByRepo.set(repo, r.ok ? r.stdout.trim() : null);
    }
    const latest = latestByRepo.get(repo);
    if (!latest) {
      gaps.push(`${repo}: the latest release could not be read (gh api failed, or the repository has no release)`);
      continue;
    }
    measured.push(`${ref}: latest release ${latest}`);
    if (majorOf(version) < majorOf(latest)) {
      findings.push(finding('low', `${target} is at ${version}; the latest release is ${latest}`, where.map((w) => `${w}: uses ${ref}`), `Update ${target} to ${latest} after reading its release notes.`));
    }
  }
  return withFindings(measured, findings, gaps);
}

/** MCP servers declared in a JSON object with an `mcpServers` map. */
function mcpServerPins(json, source) {
  const out = [];
  for (const [name, s] of Object.entries(json?.mcpServers ?? {})) {
    const argv = [s.command, ...(s.args ?? [])].filter(Boolean).map(String);
    const runner = argv.findIndex((a) => /(?:^|[\\/])(?:npx|bunx|uvx|pnpx)(?:\.cmd)?$/.test(a));
    if (runner === -1) {
      out.push({ source, name, package: null, version: null, command: argv.join(' ') });
      continue;
    }
    const pkgArg = argv.slice(runner + 1).find((a) => !a.startsWith('-'));
    const m = pkgArg?.match(/^(@?[^@\s]+)(?:@(.+))?$/);
    out.push({ source, name, package: m?.[1] ?? pkgArg, version: m?.[2] ?? null, command: argv.join(' ') });
  }
  return out;
}

export async function mcpPins(ctx) {
  const measured = [];
  const findings = [];
  const gaps = [];
  // MCP servers that the repository declares.
  const sources = (ctx.tracked() ?? []).filter((f) => /(?:^|\/)\.mcp\.json$/.test(f) || /(?:^|\/)\.claude-plugin\/plugin\.json$/.test(f));
  const pins = [];
  for (const f of sources) pins.push(...mcpServerPins(await ctx.readJson(f), f));
  for (const p of pins) {
    if (!p.package) {
      measured.push(`${p.source}: MCP server ${p.name} runs ${p.command}; not an npm package, so its version is not compared`);
      continue;
    }
    if (!p.version || p.version === 'latest') {
      findings.push(finding('medium', `MCP server ${p.name} runs ${p.package} with no pinned version`, [`${p.source}: ${p.command}`], `Pin ${p.package} to an exact version.`));
      continue;
    }
    const r = npm(ctx, `view ${p.package} version`, ctx.repoRoot);
    const latest = r.ok ? r.stdout.trim().split(/\s+/).pop() : null;
    if (!latest) {
      gaps.push(`${p.package}: the latest version could not be read (npm view failed)`);
      continue;
    }
    measured.push(`${p.source}: MCP server ${p.name} pins ${p.package}@${p.version}; latest ${latest}`);
    if (latest !== p.version) {
      findings.push(finding('low', `MCP server ${p.name} pins ${p.package}@${p.version}; the latest is ${latest}`, [`${p.source}: ${p.command}`], `Bump the pin to ${latest} and reconcile the tool lists that name its tools (gvt-dev:reconcile-mcp-pin).`));
    }
  }
  // Installed plugins against the version their local marketplace catalog names.
  const installed = await installedPlugins(ctx.home, ctx.repoRoot);
  const own = new Set((await ownPlugins(ctx)).map((p) => p.name));
  if (installed === null) gaps.push('~/.claude/plugins/installed_plugins.json could not be read, so installed plugins are not compared');
  for (const p of installed ?? []) {
    const catalog = await readJsonOrNull(join(ctx.home, '.claude', 'plugins', 'marketplaces', p.marketplace ?? '', '.claude-plugin', 'marketplace.json'));
    const entry = catalog?.plugins?.find((x) => x.name === p.name);
    const ref = entry?.source?.ref ?? entry?.version;
    if (!ref) {
      measured.push(`plugin ${p.name}@${p.marketplace}: installed ${p.version}; the catalog names no version`);
      continue;
    }
    const catalogVersion = String(ref).replace(/^v/, '');
    measured.push(`plugin ${p.name}@${p.marketplace}: installed ${p.version}, catalog ${catalogVersion}${own.has(p.name) ? ' (this repository is its source)' : ''}`);
    if (catalogVersion !== p.version && !own.has(p.name)) {
      findings.push(finding('low', `Plugin ${p.name} is at ${p.version}; its catalog names ${catalogVersion}`, [`installed_plugins.json: ${p.name}@${p.marketplace} ${p.version} (${p.scope} scope)`], `Run /plugin update ${p.name}@${p.marketplace}.`));
    }
  }
  if (installed?.length) gaps.push('The marketplace catalogs are the local copies as of their last update; run /plugin marketplace update to refresh them.');
  if (!pins.length && !installed?.length) return notRun('no MCP server is declared and no installed plugin applies to this repository');
  return withFindings(measured, findings, gaps);
}
