import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  backlogMetrics, changeMix, RETRO_PATTERN, classify, collectPins, compareHeadlines, countLines, countWords,
  estimateTokens, headline, lastActivity, lineSimilarity, median, nearDuplicates, parseDescription,
  pinChanges, pluginReferences, proseCodeMetrics, renderMarkdown, weightMetrics, wordDiffCounts,
} from '../lib/metrics.mjs';

test('countWords, countLines and estimateTokens', () => {
  assert.equal(countWords('  one two\nthree\t four '), 4);
  assert.equal(countWords(''), 0);
  assert.equal(countLines('a\nb\n'), 2);
  assert.equal(countLines('a\r\nb'), 2);
  assert.equal(countLines(''), 0);
  assert.equal(estimateTokens('abcde'), 2);
});

test('classify sorts prose, code and tests by path', () => {
  assert.equal(classify('skills/x/SKILL.md'), 'skill');
  assert.equal(classify('skills/x/recovery.md'), 'skill-ref');
  assert.equal(classify('skills/x/scripts/test/fixture.md'), 'test-fixture');
  assert.equal(classify('agents/designer.md'), 'agent');
  assert.equal(classify('CONVENTIONS.md'), 'conventions');
  assert.equal(classify('CHANGELOG.md'), 'changelog');
  assert.equal(classify('docs/a.md'), 'doc');
  assert.equal(classify('skeleton/CLAUDE.md'), 'other-prose');
  assert.equal(classify('hooks/git-state-guard.mjs'), 'hook');
  assert.equal(classify('hooks/test/a.test.mjs'), 'test');
  assert.equal(classify('skills/x/scripts/a.mjs'), 'script');
  assert.equal(classify('skills/x/scripts/a.test.mjs'), 'test');
  assert.equal(classify('node_modules/x/README.md'), null);
  assert.equal(classify('package.json'), null);
});

test('parseDescription reads plain, quoted, continued and block descriptions', () => {
  assert.equal(parseDescription('---\nname: a\ndescription: Does a thing.\ntools: Read\n---\nbody'), 'Does a thing.');
  assert.equal(parseDescription('---\ndescription: "Quoted: yes"\n---\n'), 'Quoted: yes');
  assert.equal(parseDescription('---\ndescription: First line\n  second line\nmetadata:\n  x: 1\n---\n'), 'First line second line');
  assert.equal(parseDescription('---\ndescription: >-\n  Folded one\n  folded two\nmodel: x\n---\n'), 'Folded one folded two');
  assert.equal(parseDescription('---\r\ndescription: |\r\n  a\r\n  b\r\n---\r\n'), 'a\nb');
  assert.equal(parseDescription(String.fromCharCode(0xfeff) + '---\ndescription: With a BOM.\n---\n'), 'With a BOM.');
  assert.equal(parseDescription('no frontmatter'), null);
  assert.equal(parseDescription('---\nname: a\n---\n'), null);
});

const FILES = [
  { rel: 'skills/big/SKILL.md', text: '---\ndescription: Big skill.\n---\none two three four five' },
  { rel: 'skills/big/ref.md', text: 'ref words here' },
  { rel: 'agents/a.md', text: '---\ndescription: >-\n  An agent.\n---\nalpha beta' },
  { rel: 'CONVENTIONS.md', text: 'c o n' },
  { rel: 'docs/d.md', text: 'doc' },
  { rel: 'CHANGELOG.md', text: 'not counted as prose' },
  { rel: 'hooks/h.mjs', text: 'a\nb\n' },
  { rel: 'hooks/test/h.test.mjs', text: 'a\nb\nc\n' },
  { rel: 'skills/big/scripts/s.mjs', text: 'x\n' },
];

test('weightMetrics totals words per kind, ranks the largest and sums the always-loaded cost', () => {
  const w = weightMetrics(FILES, { sessionStart: [{ command: 'hook', output: '12345678' }] });
  assert.equal(w.totals.skill.files, 1);
  assert.equal(w.totals.skill.words, 10);
  assert.equal(w.totals['skill-ref'].words, 3);
  assert.equal(w.totals.agent.words, 8);
  assert.equal(w.totals.conventions.words, 3);
  assert.equal(w.totals.doc.words, 1);
  assert.equal(w.largest[0].path, 'skills/big/SKILL.md');
  assert.equal(w.alwaysLoaded.descriptions.entries, 2);
  assert.equal(w.alwaysLoaded.descriptions.chars, 'Big skill.'.length + 'An agent.'.length);
  assert.equal(w.alwaysLoaded.sessionStartTokens, 2);
  assert.equal(weightMetrics(FILES).alwaysLoaded.sessionStart, null);
});

test('proseCodeMetrics splits code lines into scripts, hooks and tests', () => {
  const pc = proseCodeMetrics(FILES);
  assert.equal(pc.proseWords, 10 + 3 + 8 + 3 + 1);
  assert.deepEqual([pc.code.script.lines, pc.code.hook.lines, pc.code.test.lines], [1, 2, 3]);
  assert.equal(pc.codeLines, 6);
  assert.equal(pc.wordsPerCodeLine, 4.17);
});

test('wordDiffCounts counts porcelain word runs of the kept files only', () => {
  const diff = [
    'diff --git a/plugin/skills/x/SKILL.md b/plugin/skills/x/SKILL.md',
    '--- a/plugin/skills/x/SKILL.md',
    '+++ b/plugin/skills/x/SKILL.md',
    '@@ -1 +1 @@',
    ' kept',
    '-old words',
    '+new more words',
    '~',
    'diff --git a/plugin/CHANGELOG.md b/plugin/CHANGELOG.md',
    '@@ -1 +1 @@',
    '+ignored entirely',
  ].join('\n');
  assert.deepEqual(wordDiffCounts(diff, (p) => p.endsWith('SKILL.md')), { added: 3, removed: 2, net: 1 });
});

test('changeMix counts entries per kind heading and marks guards', () => {
  const cl = [
    '## [Unreleased]', '', '- not this one',
    '## [2.0.0] - 2026-01-01', '',
    '### Added', '- **New skill.** Text', '  continued', '- **Guard: a new check.** Text',
    '### Fixed', '- Guard: a workaround.', '- **A fix.**',
    '## [1.0.0]', '- old',
  ].join('\n');
  const m = changeMix(cl, '2.0.0');
  assert.deepEqual(m.byKind, { Added: 2, Fixed: 2 });
  assert.equal(m.entries, 4);
  assert.equal(m.guards, 2);
  assert.equal(m.classified, true);
  const flat = changeMix('## [1.0.0]\n- one\n- two\n', '1.0.0');
  assert.deepEqual(flat.byKind, { Unclassified: 2 });
  assert.equal(flat.classified, false);
  assert.equal(changeMix(cl, '9.9.9').found, false);
});

test('pluginReferences counts whole plugin names and skips the CHANGELOG', () => {
  const r = pluginReferences([
    { rel: 'a.md', text: 'use gvt-wiki:maintain-wiki and gvt-wiki' },
    { rel: 'b.md', text: 'gvt-wikis gvt-wiki-x .gvt-agent.json' },
    { rel: 'CHANGELOG.md', text: 'gvt-wiki' },
  ], ['gvt-wiki', 'gvt-fleet']);
  assert.deepEqual(r, { 'gvt-wiki': { files: 1, mentions: 2 }, 'gvt-fleet': { files: 0, mentions: 0 } });
});

test('lineSimilarity ignores indentation, blank lines and line ends', () => {
  assert.equal(lineSimilarity('a\n  b\n\nc\n', 'a\r\nb\r\nc'), 1);
  assert.equal(lineSimilarity('a\nb', 'c\nd'), 0);
  assert.equal(lineSimilarity('a\nb\nc\nd', 'a\nb\nc\nx'), 0.75);
});

test('nearDuplicates pairs same-extension files over the threshold', () => {
  const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  const own = [
    { rel: 'hooks/guard.mjs', text: body },
    { rel: 'hooks/guard.md', text: body },
    { rel: 'tiny.mjs', text: 'a\nb' },
    { rel: 'other.mjs', text: Array.from({ length: 20 }, (_, i) => `other ${i}`).join('\n') },
  ];
  const sibling = [
    { rel: 'hooks/guard.mjs', text: `${body}\nextra line` },
    { rel: 'tiny.mjs', text: 'a\nb' },
  ];
  const pairs = nearDuplicates(own, sibling, { threshold: 0.8 });
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].path, 'hooks/guard.mjs');
  assert.equal(pairs[0].identical, false);
  assert.ok(pairs[0].similarity > 0.97);
});

test('collectPins and pinChanges report changed, added and removed pins', () => {
  const a = collectPins({ packageJson: { dependencies: { x: '1.0.0', y: '2.0.0' } }, pluginJson: { mcpServers: { s: { args: ['p@1'] } } } });
  const b = collectPins({ packageJson: { dependencies: { x: '1.1.0', z: '3.0.0' } }, mcpJson: { mcpServers: { s: { args: ['p@2'] } } } });
  assert.deepEqual(pinChanges(a, b), [
    { pin: 'mcp:s', from: '{"args":["p@1"]}', to: '{"args":["p@2"]}' },
    { pin: 'npm:x', from: '1.0.0', to: '1.1.0' },
    { pin: 'npm:y', from: '2.0.0', to: null },
    { pin: 'npm:z', from: null, to: '3.0.0' },
  ]);
});

test('lastActivity ignores triage comments, label edits and events after the date', () => {
  const issue = {
    createdAt: '2026-01-01T00:00:00Z',
    comments: [
      { createdAt: '2026-02-01T00:00:00Z', body: 'A real comment' },
      { createdAt: '2026-05-01T00:00:00Z', body: 'Triage verification note — [artifact] holds — x @ y' },
      { createdAt: '2026-09-01T00:00:00Z', body: 'after the tag' },
    ],
    timeline: [
      { type: 'CrossReferencedEvent', createdAt: '2026-03-01T00:00:00Z' },
      { type: 'LabeledEvent', createdAt: '2026-06-01T00:00:00Z' },
    ],
  };
  assert.equal(lastActivity(issue, '2026-07-01T00:00:00Z'), '2026-03-01T00:00:00.000Z');
  assert.equal(lastActivity({ createdAt: '2026-01-01T00:00:00Z' }, '2026-07-01T00:00:00Z'), '2026-01-01T00:00:00.000Z');
});

test('median of odd, even and empty lists', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
});

test('backlogMetrics counts the window, the retro share, ages and stale issues', () => {
  const end = '2026-12-01T00:00:00Z';
  const start = '2026-11-01T00:00:00Z';
  const issues = [
    // Old, open, its only later change a triage comment: stale.
    { number: 1, createdAt: '2026-01-01T00:00:00Z', comments: [{ createdAt: '2026-11-20T00:00:00Z', body: 'Triage verification note — x' }] },
    // Old, open, with a recent cross-reference: not stale.
    { number: 2, createdAt: '2026-01-01T00:00:00Z', timeline: [{ type: 'CrossReferencedEvent', createdAt: '2026-11-25T00:00:00Z' }] },
    // Opened in the window from a retro, still open.
    { number: 3, createdAt: '2026-11-10T00:00:00Z', title: 'x', body: 'Found in the retro of #2.' },
    // Opened and closed in the window.
    { number: 4, createdAt: '2026-11-05T00:00:00Z', closedAt: '2026-11-06T00:00:00Z' },
    // Opened after the tag: not counted.
    { number: 5, createdAt: '2026-12-05T00:00:00Z' },
  ];
  const b = backlogMetrics(issues, { start, end, idleDays: 90 });
  assert.equal(b.opened, 2);
  assert.equal(b.closed, 1);
  assert.equal(b.openedFromRetro, 1);
  assert.equal(b.retroShare, 0.5);
  assert.equal(b.openAtStart, 2);
  assert.equal(b.openAtEnd, 3);
  assert.equal(b.stale, 1);
  assert.deepEqual(b.ageDays, { '0-7': 0, '8-30': 1, '31-90': 0, '91-180': 0, '181+': 2 });
  assert.equal(b.medianAgeDays, 334);
});

test('headline and compareHeadlines give the change from the previous release', () => {
  const m = { weight: weightMetrics(FILES), proseCode: proseCodeMetrics(FILES), coupling: { references: { a: { files: 1, mentions: 2 } }, nearDuplicates: [] } };
  const h = headline(m);
  assert.equal(h['Skill words'], 10);
  assert.equal(h['Other-plugin mentions'], 2);
  assert.equal(h['Open issues at tag'], null);
  const c = compareHeadlines(h, { ...h, 'Skill words': 5 });
  assert.deepEqual(c.find((r) => r.metric === 'Skill words'), { metric: 'Skill words', previous: 5, current: 10, change: 5 });
  assert.equal(compareHeadlines(h, null)[0].change, null);
});

test('renderMarkdown prints a section per metric and the unmeasured fields', () => {
  const metrics = {
    weight: weightMetrics(FILES, { sessionStart: [] }),
    proseCode: { ...proseCodeMetrics(FILES), wordDiff: null },
    changeMix: changeMix('', '1.0.0'),
    coupling: { references: { 'gvt-wiki': { files: 0, mentions: 0 } }, nearDuplicates: null, threshold: 0.8, pinChanges: null },
    backlog: null,
  };
  const md = renderMarkdown({
    tag: 'v1.0.0', tagDate: '2026-01-01', plugin: { name: 'p', root: '', version: '1.0.0' }, previous: null,
    platform: 'linux', metrics, comparison: compareHeadlines(headline(metrics), null), unavailable: ['Backlog: x'],
  });
  for (const h of ['## Headline', '## 1. Weight', '## 2. Prose versus code', '## 3. Change mix', '## 4. Coupling', '## 5. Backlog', '## Not measured']) {
    assert.ok(md.includes(h), h);
  }
  assert.match(md, /\| Skill words \| n\/a \| 10 \| n\/a \|/);
});

test('RETRO_PATTERN matches a retro marker in either word order', () => {
  for (const t of ['Found in the retro of #455.', 'Filed from a `/gvt-dev:run-retro`.', "A worker's retro filed a follow-up issue", 'Found by `/gvt-dev:run-retro` on the #203 session.']) {
    assert.match(t, RETRO_PATTERN, t);
  }
  for (const t of ['`run-retro` looks back at one session.', 'Fixes the retro skill']) assert.doesNotMatch(t, RETRO_PATTERN, t);
});
