// Pure functions of the release metrics script (plugin-metrics.mjs).
//
// Every function here takes data in hand (file contents, issue records,
// dates) and returns plain objects, so the tests need no git and no network.
// The CLI does the reading. The metric numbers match the list in
// GenvidTechnologies/claude-code-plugin-gvt-dev#1196:
//   1 weight, 2 prose versus code, 3 change mix, 4 coupling, 5 backlog.

const DAY = 864e5;

// ---------------------------------------------------------------- counting

export function countWords(text) {
  const m = String(text).match(/\S+/g);
  return m ? m.length : 0;
}

// Tokens are estimated as characters / 4, rounded up. No tokenizer is
// bundled, so every token figure in the output is an estimate.
export function estimateTokens(text) {
  return Math.ceil(String(text).length / 4);
}

export function countLines(text) {
  const s = String(text).replace(/\r\n/g, '\n');
  if (!s) return 0;
  return s.endsWith('\n') ? s.split('\n').length - 1 : s.split('\n').length;
}

// ---------------------------------------------------------- classification

const CODE_EXT = /\.(mjs|cjs|js|ts|sh|ps1|py)$/;

export function isTestPath(rel) {
  return /(^|\/)(test|tests|__tests__)\//.test(rel) || /\.test\.[cm]?[jt]s$/.test(rel);
}

// Classifies a path relative to the plugin root. Returns null for a file the
// metrics ignore (node_modules, lock files, images, JSON).
export function classify(rel) {
  if (rel.split('/').includes('node_modules')) return null;
  if (rel.endsWith('.md')) {
    if (/^skills\/[^/]+\/SKILL\.md$/.test(rel)) return 'skill';
    if (/^agents\/[^/]+\.md$/.test(rel)) return 'agent';
    if (rel === 'CONVENTIONS.md') return 'conventions';
    if (rel === 'CHANGELOG.md') return 'changelog';
    if (isTestPath(rel)) return 'test-fixture';
    if (/^skills\//.test(rel)) return 'skill-ref';
    if (/^docs\//.test(rel)) return 'doc';
    return 'other-prose';
  }
  if (CODE_EXT.test(rel)) {
    if (isTestPath(rel)) return 'test';
    if (/^hooks\//.test(rel)) return 'hook';
    return 'script';
  }
  return null;
}

export const PROSE_KINDS = ['skill', 'skill-ref', 'agent', 'conventions', 'doc', 'other-prose'];
export const CODE_KINDS = ['script', 'hook', 'test'];

// ------------------------------------------------------------ frontmatter

// Returns the `description` of a skill or agent file's YAML frontmatter, or
// null. Handles a plain or quoted scalar, a plain scalar continued on
// indented lines, and a folded or literal block (`>`, `>-`, `|`, `|-`).
export function parseDescription(text) {
  const s = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const fm = s.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  if (!fm) return null;
  const lines = fm[1].split('\n');
  const i = lines.findIndex((l) => /^description:/.test(l));
  if (i < 0) return null;
  const first = lines[i].replace(/^description:\s*/, '');
  const cont = [];
  for (let j = i + 1; j < lines.length && (/^\s+\S/.test(lines[j]) || lines[j] === ''); j++) cont.push(lines[j]);
  while (cont.length && cont[cont.length - 1] === '') cont.pop();
  if (/^[>|][+-]?\s*$/.test(first)) {
    const body = cont.map((l) => l.trim());
    return first.startsWith('|') ? body.join('\n') : body.join(' ').replace(/\s+/g, ' ').trim();
  }
  let value = [first, ...cont.map((l) => l.trim())].join(' ').trim();
  const q = value.match(/^(['"])([\s\S]*)\1$/);
  if (q) value = q[2];
  return value;
}

// ---------------------------------------------------------- metric 1 and 2

// files: [{ rel, text }] for every file under the plugin root at one tag.
// sessionStart: [{ command, output, error? }] from running the hooks, or null
// when they were not run.
export function weightMetrics(files, { sessionStart = null, largest = 10 } = {}) {
  const components = [];
  const totals = {};
  for (const k of PROSE_KINDS) totals[k] = { files: 0, words: 0, tokens: 0 };
  let descChars = 0;
  let descEntries = 0;
  for (const f of files) {
    const kind = classify(f.rel);
    if (!PROSE_KINDS.includes(kind)) continue;
    const words = countWords(f.text);
    const tokens = estimateTokens(f.text);
    components.push({ path: f.rel, kind, words, tokens });
    totals[kind].files++;
    totals[kind].words += words;
    totals[kind].tokens += tokens;
    if (kind === 'skill' || kind === 'agent') {
      const d = parseDescription(f.text);
      if (d != null) {
        descChars += d.length;
        descEntries++;
      }
    }
  }
  components.sort((a, b) => b.words - a.words || a.path.localeCompare(b.path));
  const hooks = sessionStart?.map((h) => ({
    command: h.command,
    chars: h.output.length,
    tokens: estimateTokens(h.output),
    ...(h.error ? { error: h.error } : {}),
  })) ?? null;
  return {
    components,
    totals,
    largest: components.filter((c) => c.kind !== 'other-prose').slice(0, largest),
    alwaysLoaded: {
      descriptions: { entries: descEntries, chars: descChars, tokens: Math.ceil(descChars / 4) },
      sessionStart: hooks,
      sessionStartTokens: hooks ? hooks.reduce((a, h) => a + h.tokens, 0) : null,
    },
  };
}

export function proseCodeMetrics(files) {
  const prose = { files: 0, words: 0 };
  const code = {};
  for (const k of CODE_KINDS) code[k] = { files: 0, lines: 0 };
  for (const f of files) {
    const kind = classify(f.rel);
    if (PROSE_KINDS.includes(kind)) {
      prose.files++;
      prose.words += countWords(f.text);
    } else if (CODE_KINDS.includes(kind)) {
      code[kind].files++;
      code[kind].lines += countLines(f.text);
    }
  }
  const codeLines = CODE_KINDS.reduce((a, k) => a + code[k].lines, 0);
  return {
    proseWords: prose.words,
    proseFiles: prose.files,
    code,
    codeLines,
    wordsPerCodeLine: codeLines ? +(prose.words / codeLines).toFixed(2) : null,
  };
}

// Counts the words added and removed in a `git diff --word-diff=porcelain`
// output, keeping only the files `keep(path)` accepts (the new path, or the
// old path for a deleted file).
export function wordDiffCounts(diff, keep = () => true) {
  let added = 0;
  let removed = 0;
  let take = false;
  let inHunk = false;
  for (const line of String(diff).split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.*) b\/(.*)$/);
      take = !!m && (keep(m[2]) || keep(m[1]));
      inHunk = false;
      continue;
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (!take || !inHunk) continue;
    if (line.startsWith('+')) added += countWords(line.slice(1));
    else if (line.startsWith('-')) removed += countWords(line.slice(1));
  }
  return { added, removed, net: added - removed };
}

// ---------------------------------------------------------------- metric 3

// Counts the entries of one version's CHANGELOG section by kind heading.
// An entry is a top-level `- ` bullet. An entry under no `###` heading is
// `Unclassified`. A guard or workaround entry is filed under its kind and
// opens with `guardMarker` (bold or not), and is counted in `guards` too.
export function changeMix(changelog, version, { guardMarker = 'Guard:' } = {}) {
  const lines = String(changelog).replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return { version, found: false, entries: 0, byKind: {}, guards: 0, classified: false };
  const byKind = {};
  let kind = 'Unclassified';
  let entries = 0;
  let guards = 0;
  const marker = guardMarker.toLowerCase();
  for (let i = start + 1; i < lines.length && !lines[i].startsWith('## '); i++) {
    const l = lines[i];
    const h = l.match(/^###\s+(.+?)\s*$/);
    if (h) {
      kind = h[1];
      continue;
    }
    if (!/^- /.test(l)) continue;
    entries++;
    byKind[kind] = (byKind[kind] || 0) + 1;
    if (l.slice(2).replace(/^\*\*/, '').trimStart().toLowerCase().startsWith(marker)) guards++;
  }
  return {
    version,
    found: true,
    entries,
    byKind,
    guards,
    classified: entries > 0 && !byKind.Unclassified,
  };
}

// ---------------------------------------------------------------- metric 4

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Counts mentions of each other plugin name in the shipped text files.
// The CHANGELOG is history, not instructions, so it is not counted.
export function pluginReferences(files, names) {
  const out = {};
  for (const name of names) {
    const re = new RegExp(`(?<![\\w-])${escapeRe(name)}(?![\\w-])`, 'g');
    let files_ = 0;
    let mentions = 0;
    for (const f of files) {
      if (f.rel === 'CHANGELOG.md' || f.rel.split('/').includes('node_modules')) continue;
      const n = (String(f.text).match(re) || []).length;
      if (n) {
        files_++;
        mentions += n;
      }
    }
    out[name] = { files: files_, mentions };
  }
  return out;
}

function lineBag(text) {
  const bag = new Map();
  let n = 0;
  for (const raw of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    bag.set(l, (bag.get(l) || 0) + 1);
    n++;
  }
  return { bag, n };
}

// Dice similarity of the multisets of non-blank, trimmed lines: 1 for files
// that differ only in indentation, blank lines and line ends.
export function lineSimilarity(a, b) {
  const A = typeof a === 'string' ? lineBag(a) : a;
  const B = typeof b === 'string' ? lineBag(b) : b;
  if (!A.n && !B.n) return 1;
  let common = 0;
  for (const [l, c] of A.bag) common += Math.min(c, B.bag.get(l) || 0);
  return (2 * common) / (A.n + B.n);
}

function ext(rel) {
  const m = rel.match(/\.[^./]+$/);
  return m ? m[0] : '';
}

// Pairs of files of this plugin and of a sibling plugin with a line
// similarity of at least `threshold`. Files under `minLines` non-blank lines
// are skipped, and only files of the same extension are compared.
export function nearDuplicates(own, sibling, { threshold = 0.8, minLines = 10 } = {}) {
  const prep = (files) => files
    .filter((f) => /\.(md|mjs|cjs|js|ts|sh|ps1|py|json)$/.test(f.rel) && !f.rel.split('/').includes('node_modules'))
    .map((f) => ({ rel: f.rel, ext: ext(f.rel), ...lineBag(f.text) }))
    .filter((f) => f.n >= minLines);
  const A = prep(own);
  const B = prep(sibling);
  const pairs = [];
  for (const a of A) {
    for (const b of B) {
      if (a.ext !== b.ext) continue;
      if (Math.min(a.n, b.n) / Math.max(a.n, b.n) < threshold) continue;
      const s = lineSimilarity(a, b);
      if (s >= threshold) pairs.push({ path: a.rel, siblingPath: b.rel, similarity: +s.toFixed(3), lines: a.n, identical: s === 1 });
    }
  }
  return pairs.sort((x, y) => y.similarity - x.similarity || x.path.localeCompare(y.path));
}

// Pins: the dependency versions of package.json and the MCP server entries
// of plugin.json or .mcp.json. Returns a flat { key: value } map.
export function collectPins({ packageJson = null, pluginJson = null, mcpJson = null } = {}) {
  const pins = {};
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [k, v] of Object.entries(packageJson?.[field] || {})) pins[`npm:${k}`] = v;
  }
  const servers = { ...(mcpJson?.mcpServers || {}), ...(pluginJson?.mcpServers || {}) };
  for (const [k, v] of Object.entries(servers)) pins[`mcp:${k}`] = JSON.stringify(v);
  return pins;
}

export function pinChanges(before, after) {
  const out = [];
  for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const a = before?.[k];
    const b = after?.[k];
    if (a === b) continue;
    out.push({ pin: k, from: a ?? null, to: b ?? null });
  }
  return out.sort((x, y) => x.pin.localeCompare(y.pin));
}

// ---------------------------------------------------------------- metric 5

// The last-activity definition follows GenvidTechnologies/claude-code-plugin-gvt-fleet#316:
// a last-activity date that a label, project-field or body edit made during
// triage or grooming does not refresh, for example the last comment, linked
// pull request or cross-reference. A comment that triage posts does not count.
export const TRIAGE_COMMENT = /^\s*Triage verification note/;
export const ACTIVITY_EVENTS = ['CrossReferencedEvent', 'ConnectedEvent', 'ReferencedEvent'];

// issue: { createdAt, comments?: [{ createdAt, body }], timeline?: [{ type, createdAt }] }
// Returns the ISO date of the last activity at or before `asOf`.
export function lastActivity(issue, asOf) {
  const end = Date.parse(asOf);
  let last = Date.parse(issue.createdAt);
  for (const c of issue.comments || []) {
    const t = Date.parse(c.createdAt);
    if (t > end || TRIAGE_COMMENT.test(c.body || '')) continue;
    if (t > last) last = t;
  }
  for (const e of issue.timeline || []) {
    const t = Date.parse(e.createdAt);
    if (t > end || !ACTIVITY_EVENTS.includes(e.type)) continue;
    if (t > last) last = t;
  }
  return new Date(last).toISOString();
}

export const AGE_BUCKETS = [[0, 7], [8, 30], [31, 90], [91, 180], [181, Infinity]];

function bucketLabel([lo, hi]) {
  return hi === Infinity ? `${lo}+` : `${lo}-${hi}`;
}

function buckets(days) {
  const out = {};
  for (const b of AGE_BUCKETS) out[bucketLabel(b)] = 0;
  for (const d of days) {
    const b = AGE_BUCKETS.find(([lo, hi]) => d >= lo && d <= hi) || AGE_BUCKETS[AGE_BUCKETS.length - 1];
    out[bucketLabel(b)]++;
  }
  return out;
}

export function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function isOpenAt(issue, at) {
  const t = Date.parse(at);
  return Date.parse(issue.createdAt) <= t && (!issue.closedAt || Date.parse(issue.closedAt) > t);
}

// The default retro marker matches the lines retro-filed issues carry today,
// in either word order ("Found in the retro of #N", "Filed from a
// /gvt-dev:run-retro", "A worker's retro filed a follow-up issue"). It is a
// text match, so the share is an estimate.
export const RETRO_PATTERN = /\b(found|filed)\b[^\n]{0,40}\bretro\b|\bretro\b[^\n]{0,40}\b(found|filed)\b/i;

// issues: every issue of the repository (not pull requests), with comments
// and timeline for those open at `end`. The window is (start, end].
export function backlogMetrics(issues, { start = null, end, idleDays = 90, retroPattern = RETRO_PATTERN } = {}) {
  const s = start ? Date.parse(start) : -Infinity;
  const e = Date.parse(end);
  const inWindow = (d) => d && Date.parse(d) > s && Date.parse(d) <= e;
  const opened = issues.filter((i) => inWindow(i.createdAt));
  const closed = issues.filter((i) => inWindow(i.closedAt));
  const fromRetro = opened.filter((i) => retroPattern.test(`${i.title || ''}\n${i.body || ''}`));
  const open = issues.filter((i) => isOpenAt(i, end));
  const ages = open.map((i) => Math.floor((e - Date.parse(i.createdAt)) / DAY));
  const idle = open.map((i) => Math.floor((e - Date.parse(lastActivity(i, end))) / DAY));
  return {
    window: { start, end },
    opened: opened.length,
    closed: closed.length,
    openedFromRetro: fromRetro.length,
    retroShare: opened.length ? +(fromRetro.length / opened.length).toFixed(3) : null,
    openAtStart: start ? issues.filter((i) => isOpenAt(i, start)).length : null,
    openAtEnd: open.length,
    medianAgeDays: median(ages),
    ageDays: buckets(ages),
    idleDays: buckets(idle),
    staleThresholdDays: idleDays,
    stale: idle.filter((d) => d > idleDays).length,
  };
}

// ----------------------------------------------------------------- summary

// The headline numbers that the release record compares with the previous
// release. Each value is a number or null.
export function headline(m) {
  const t = m.weight?.totals || {};
  const pc = m.proseCode || {};
  const dup = m.coupling?.nearDuplicates;
  const refs = m.coupling?.references;
  return {
    'Skill words': t.skill?.words ?? null,
    'Skill reference words': t['skill-ref']?.words ?? null,
    'Agent words': t.agent?.words ?? null,
    'CONVENTIONS.md words': t.conventions?.words ?? null,
    'docs/ words': t.doc?.words ?? null,
    'Prose words': pc.proseWords ?? null,
    'Script lines': pc.code?.script?.lines ?? null,
    'Hook lines': pc.code?.hook?.lines ?? null,
    'Test lines': pc.code?.test?.lines ?? null,
    'Description tokens (est.)': m.weight?.alwaysLoaded?.descriptions?.tokens ?? null,
    'SessionStart tokens (est.)': m.weight?.alwaysLoaded?.sessionStartTokens ?? null,
    'Other-plugin mentions': refs ? Object.values(refs).reduce((a, r) => a + r.mentions, 0) : null,
    'Near-duplicate files': dup ? dup.length : null,
    'Open issues at tag': m.backlog?.openAtEnd ?? null,
  };
}

export function compareHeadlines(cur, prev) {
  return Object.keys(cur).map((k) => {
    const a = prev?.[k] ?? null;
    const b = cur[k];
    return { metric: k, previous: a, current: b, change: a != null && b != null ? b - a : null };
  });
}

// ---------------------------------------------------------------- markdown

const fmt = (v) => (v == null ? 'n/a' : typeof v === 'number' ? v.toLocaleString('en-US') : String(v));
const signed = (v) => (v == null ? 'n/a' : v > 0 ? `+${fmt(v)}` : fmt(v));

function table(head, rows) {
  return [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.map(fmt).join(' | ')} |`),
  ].join('\n');
}

export function renderMarkdown(r) {
  const out = [];
  out.push(`# Release metrics: ${r.plugin.name} ${r.tag}`);
  out.push('');
  out.push(`Tag ${r.tag} (${r.tagDate}), plugin root \`${r.plugin.root || '.'}\`, version ${r.plugin.version}. Previous: ${r.previous ? `${r.previous.tag} (${r.previous.tagDate})` : 'none'}. Tokens are estimated as characters / 4.`);
  out.push('');
  out.push('## Headline');
  out.push('');
  out.push(table(['Metric', r.previous?.tag || 'Previous', r.tag, 'Change'],
    r.comparison.map((c) => [c.metric, c.previous, c.current, signed(c.change)])));
  out.push('');
  const w = r.metrics.weight;
  out.push('## 1. Weight');
  out.push('');
  out.push(table(['Kind', 'Files', 'Words', 'Tokens (est.)'],
    PROSE_KINDS.map((k) => [k, w.totals[k].files, w.totals[k].words, w.totals[k].tokens])));
  out.push('');
  out.push('Largest components:');
  out.push('');
  out.push(table(['File', 'Kind', 'Words', 'Tokens (est.)'], w.largest.map((c) => [`\`${c.path}\``, c.kind, c.words, c.tokens])));
  out.push('');
  const d = w.alwaysLoaded.descriptions;
  out.push(`Always loaded: ${fmt(d.entries)} descriptions, ${fmt(d.chars)} characters, about ${fmt(d.tokens)} tokens.`);
  if (w.alwaysLoaded.sessionStart) {
    for (const h of w.alwaysLoaded.sessionStart) {
      out.push(`SessionStart \`${h.command}\` on ${r.platform}: ${fmt(h.chars)} characters, about ${fmt(h.tokens)} tokens${h.error ? ` (error: ${h.error})` : ''}.`);
    }
    if (!w.alwaysLoaded.sessionStart.length) out.push('No SessionStart hook.');
  } else {
    out.push('SessionStart hooks were not run.');
  }
  out.push('');
  const pc = r.metrics.proseCode;
  out.push('## 2. Prose versus code');
  out.push('');
  out.push(table(['Prose words', 'Script lines', 'Hook lines', 'Test lines', 'Prose words per code line'],
    [[pc.proseWords, pc.code.script.lines, pc.code.hook.lines, pc.code.test.lines, pc.wordsPerCodeLine]]));
  out.push('');
  if (pc.wordDiff) out.push(`Since ${r.previous.tag}: ${signed(pc.wordDiff.added)} words added, ${fmt(pc.wordDiff.removed)} removed, net ${signed(pc.wordDiff.net)}.`);
  else out.push('Words added and removed: no previous tag.');
  out.push('');
  const cm = r.metrics.changeMix;
  out.push('## 3. Change mix');
  out.push('');
  if (!cm.found) out.push(`The CHANGELOG has no section for ${cm.version}.`);
  else {
    out.push(table(['Kind', 'Entries'], Object.entries(cm.byKind)));
    out.push('');
    out.push(`${fmt(cm.entries)} entries, ${fmt(cm.guards)} marked as guards or workarounds.${cm.classified ? '' : ' Some entries are under no kind heading, so the mix is incomplete.'}`);
  }
  out.push('');
  const c = r.metrics.coupling;
  out.push('## 4. Coupling');
  out.push('');
  out.push(table(['Plugin', 'Files', 'Mentions'], Object.entries(c.references).map(([n, v]) => [n, v.files, v.mentions])));
  out.push('');
  if (c.nearDuplicates == null) out.push('Near-duplicates: no sibling plugin given.');
  else if (!c.nearDuplicates.length) out.push(`Near-duplicates: none at similarity ${c.threshold} or more.`);
  else {
    const against = (c.siblings || []).map((x) => `${x.name}${x.commit ? ` at ${x.commit.slice(0, 12)}` : ''}`).join(', ');
    out.push(`Near-duplicate files (line similarity ${c.threshold} or more${against ? `, against ${against}` : ''}):`);
    out.push('');
    out.push(table(['File', 'Sibling file', 'Similarity', 'Lines'],
      c.nearDuplicates.map((p) => [`\`${p.path}\``, `${p.sibling}: \`${p.siblingPath}\``, p.similarity, p.lines])));
  }
  out.push('');
  if (c.pinChanges == null) out.push('Pins: no previous tag.');
  else if (!c.pinChanges.length) out.push('Pins: none changed.');
  else out.push(table(['Pin', 'From', 'To'], c.pinChanges.map((p) => [`\`${p.pin}\``, p.from, p.to])));
  out.push('');
  const b = r.metrics.backlog;
  out.push('## 5. Backlog');
  out.push('');
  if (!b) out.push('Not measured.');
  else {
    out.push(table(['Opened', 'Closed', 'From a retro', 'Open at start', 'Open at tag', 'Median age (days)', `Idle over ${b.staleThresholdDays} days`],
      [[b.opened, b.closed, `${fmt(b.openedFromRetro)}${b.retroShare != null ? ` (${Math.round(b.retroShare * 100)}%)` : ''}`, b.openAtStart, b.openAtEnd, b.medianAgeDays, b.stale]]));
    out.push('');
    out.push(table(['Days', ...Object.keys(b.ageDays)], [['Age', ...Object.values(b.ageDays)], ['Idle', ...Object.values(b.idleDays)]]));
  }
  out.push('');
  if (r.unavailable.length) {
    out.push('## Not measured');
    out.push('');
    for (const u of r.unavailable) out.push(`- ${u}`);
    out.push('');
  }
  return out.join('\n');
}
