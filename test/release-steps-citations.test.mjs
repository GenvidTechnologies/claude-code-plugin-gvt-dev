// Citation test for plugin/docs/release-steps.md.
// The release skills cite its steps by number ("shared step N"), and the file
// cites its own steps as "step N". A step that is inserted, removed or
// renumbered moves every citation to a different step with no error, so each
// cited number must name a "## N." heading of the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STEPS = 'plugin/docs/release-steps.md';
const CITERS = ['plugin/skills/release-plugin/SKILL.md', 'plugin/skills/release-npm-package/SKILL.md'];

// Returns the step numbers of the "## N." headings in the text.
export function stepHeadings(text) {
  return [...text.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1]));
}

// Returns the step numbers that a citing file names as "shared step N".
// A citation can wrap across lines, so whitespace is collapsed first.
export function sharedCitations(text) {
  const flat = text.replace(/\s+/g, ' ');
  return [...flat.matchAll(/\bshared step (\d+)\b/gi)].map((m) => Number(m[1]));
}

// Returns the step numbers that the steps file names as "step N" for itself.
// "Phase 5 step 1" names a step of a skill's phase, not a shared step.
export function selfCitations(text) {
  const flat = text.replace(/\s+/g, ' ');
  return [...flat.matchAll(/(?<!Phase \d )\bstep (\d+)\b/gi)].map((m) => Number(m[1]));
}

// Returns the cited numbers that name no heading, in citation order.
export function missingSteps(headings, cited) {
  const have = new Set(headings);
  return cited.filter((n) => !have.has(n));
}

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function walkMarkdown(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMarkdown(p, out);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

test('release-steps: headings are numbered 1 to N with no gap', () => {
  const h = stepHeadings(read(STEPS));
  assert.ok(h.length > 0, `${STEPS}: no "## N." heading`);
  assert.deepEqual(h, h.map((_, i) => i + 1));
});

for (const file of CITERS) {
  test(`release-steps: every "shared step N" in ${file} names a heading`, () => {
    const cited = sharedCitations(read(file));
    assert.ok(cited.length > 0, `${file}: cites no shared step`);
    assert.deepEqual(missingSteps(stepHeadings(read(STEPS)), cited), []);
  });
}

test('release-steps: every "step N" in the steps file names a heading', () => {
  const text = read(STEPS);
  const cited = selfCitations(text);
  assert.ok(cited.length > 0, `${STEPS}: cites none of its own steps`);
  assert.deepEqual(missingSteps(stepHeadings(text), cited), []);
});

test('release-steps: every plugin file that names the steps file is checked', () => {
  const unchecked = [];
  for (const p of walkMarkdown(join(ROOT, 'plugin'), [])) {
    const rel = relative(ROOT, p).split(sep).join('/');
    // The CHANGELOG records history and is not read at the step that cites it.
    if (rel === STEPS || CITERS.includes(rel) || rel === 'plugin/CHANGELOG.md') continue;
    if (read(rel).includes('release-steps.md')) unchecked.push(rel);
  }
  assert.deepEqual(unchecked, [], `add these files to CITERS: ${unchecked.join(', ')}`);
});

test('release-steps: the scan finds a wrapped citation and reports a missing step', () => {
  const steps = '# T\n\n## 1. One\n\n## 2. Two\n';
  assert.deepEqual(stepHeadings(steps), [1, 2]);
  assert.deepEqual(sharedCitations('See shared\n   step 2, and Shared step 3.'), [2, 3]);
  assert.deepEqual(missingSteps(stepHeadings(steps), [2, 3]), [3]);
  assert.deepEqual(selfCitations('Phase 5 step 1 lands it; step 2 tags it.'), [2]);
});
