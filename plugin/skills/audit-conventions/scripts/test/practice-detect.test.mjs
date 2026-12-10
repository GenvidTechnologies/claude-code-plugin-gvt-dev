import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, readFileSync } from 'node:fs';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  detectWikiAdoption,
  SCHEMA_EXPECTATION,
  VERDICT_ABSENT,
  VERDICT_PARTIAL,
  VERDICT_ADOPTED,
} from '../lib/practice-detect.mjs';
import { parseYaml } from '#audit-core';
import { makeDanglingLink } from './helpers/temp-repo.mjs';
import { WIKI_SCHEMA_SKILL_FRONTMATTER } from './helpers/wiki-schema-skill.mjs';

async function withTempRepo(setup) {
  const dir = await mkdtemp(join(tmpdir(), 'practice-detect-test-'));
  try {
    await setup(dir);
    return dir;
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// T9 — three verdicts
// ---------------------------------------------------------------------------

test('detectWikiAdoption: all six signals present -> adopted', async () => {
  const dir = await withTempRepo(async (d) => {
    await mkdir(join(d, 'wiki'), { recursive: true });
    await fs.writeFile(join(d, 'wiki', 'index.md'), '# Index\n');
    await fs.writeFile(join(d, 'wiki', 'log.md'), '# Log\n');
    await mkdir(join(d, 'raw'), { recursive: true });
    await mkdir(join(d, 'docs'), { recursive: true });
    await fs.writeFile(join(d, 'docs', 'wiki-schema.md'), '# Schema\n');
  });
  try {
    const { signals, verdict } = await detectWikiAdoption(dir, { wiki: {} });
    assert.equal(verdict, VERDICT_ADOPTED);
    assert.deepEqual(signals, {
      wikiDir: true,
      index: true,
      log: true,
      rawDir: true,
      schemaDoc: true,
      configBlock: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('detectWikiAdoption: nothing present, no config -> absent', async () => {
  const dir = await withTempRepo(async () => {});
  try {
    const { signals, verdict } = await detectWikiAdoption(dir, undefined);
    assert.equal(verdict, VERDICT_ABSENT);
    assert.deepEqual(signals, {
      wikiDir: false,
      index: false,
      log: false,
      rawDir: false,
      schemaDoc: false,
      configBlock: false,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// The important case: wiki/ and raw/ present, but no schema doc — a state
// gvt-wiki's `maintain-wiki` explicitly calls "normal, supported" (not every wiki adopter
// needs the schema doc scaffolded). This exists only as a fixture — no real
// repo in this project is in this state.
test('detectWikiAdoption: wiki/ + raw/ present, schema doc absent -> partial', async () => {
  const dir = await withTempRepo(async (d) => {
    await mkdir(join(d, 'wiki'), { recursive: true });
    await fs.writeFile(join(d, 'wiki', 'index.md'), '# Index\n');
    await fs.writeFile(join(d, 'wiki', 'log.md'), '# Log\n');
    await mkdir(join(d, 'raw'), { recursive: true });
    // No docs/wiki-schema.md, no config.wiki block.
  });
  try {
    const { signals, verdict } = await detectWikiAdoption(dir, undefined);
    assert.equal(verdict, VERDICT_PARTIAL);
    assert.deepEqual(signals, {
      wikiDir: true,
      index: true,
      log: true,
      rawDir: true,
      schemaDoc: false,
      configBlock: false,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// custom wikiDir/rawDir + default probing
// ---------------------------------------------------------------------------

test('detectWikiAdoption: custom wikiDir/rawDir from config are honored', async () => {
  const dir = await withTempRepo(async (d) => {
    await mkdir(join(d, 'notes'), { recursive: true });
    await fs.writeFile(join(d, 'notes', 'index.md'), '# Index\n');
    await fs.writeFile(join(d, 'notes', 'log.md'), '# Log\n');
    await mkdir(join(d, 'source'), { recursive: true });
    await mkdir(join(d, 'docs'), { recursive: true });
    await fs.writeFile(join(d, 'docs', 'wiki-schema.md'), '# Schema\n');
    // Also create default-named dirs that should NOT be probed, to prove
    // the custom names take precedence over the defaults.
    await mkdir(join(d, 'wiki'), { recursive: true });
  });
  try {
    const config = { wiki: { wikiDir: 'notes', rawDir: 'source' } };
    const { signals, verdict } = await detectWikiAdoption(dir, config);
    assert.equal(verdict, VERDICT_ADOPTED);
    assert.deepEqual(signals, {
      wikiDir: true,
      index: true,
      log: true,
      rawDir: true,
      schemaDoc: true,
      configBlock: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('detectWikiAdoption: no wiki config block -> defaults wiki/ and raw/ are still probed', async () => {
  const dir = await withTempRepo(async (d) => {
    await mkdir(join(d, 'wiki'), { recursive: true });
    await mkdir(join(d, 'raw'), { recursive: true });
  });
  try {
    const { signals, verdict } = await detectWikiAdoption(dir, undefined);
    assert.equal(verdict, VERDICT_PARTIAL);
    assert.equal(signals.wikiDir, true);
    assert.equal(signals.rawDir, true);
    assert.equal(signals.configBlock, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// #385 / ADR-0070 — the schema signal follows gvt-wiki's `maintain-wiki` resolution:
// paths['docs/wiki-schema.md'], else <wikiDir>/schema.md, else docs/wiki-schema.md.
// ---------------------------------------------------------------------------

async function wikiTiers(d, wikiDir = 'wiki') {
  await mkdir(join(d, wikiDir), { recursive: true });
  await fs.writeFile(join(d, wikiDir, 'index.md'), '# Index\n');
  await fs.writeFile(join(d, wikiDir, 'log.md'), '# Log\n');
  await mkdir(join(d, 'raw'), { recursive: true });
}

async function schemaSignal(setup, config) {
  const dir = await withTempRepo(setup);
  try {
    return await detectWikiAdoption(dir, config);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('detectWikiAdoption: schema only at <wikiDir>/schema.md -> schemaDoc true, adopted', async () => {
  const { signals, verdict } = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await fs.writeFile(join(d, 'wiki', 'schema.md'), '# Schema\n');
  }, { wiki: {} });
  assert.equal(signals.schemaDoc, true);
  assert.equal(verdict, VERDICT_ADOPTED);
});

test('detectWikiAdoption: schema at both locations -> schemaDoc true', async () => {
  const { signals } = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await fs.writeFile(join(d, 'wiki', 'schema.md'), '# Schema\n');
    await mkdir(join(d, 'docs'), { recursive: true });
    await fs.writeFile(join(d, 'docs', 'wiki-schema.md'), '# Schema\n');
  }, { wiki: {} });
  assert.equal(signals.schemaDoc, true);
});

test('detectWikiAdoption: custom wikiDir -> <wikiDir>/schema.md is probed, the default wiki/schema.md is not', async () => {
  const hit = await schemaSignal(async (d) => {
    await wikiTiers(d, 'kb');
    await fs.writeFile(join(d, 'kb', 'schema.md'), '# Schema\n');
  }, { wiki: { wikiDir: 'kb' } });
  assert.equal(hit.signals.schemaDoc, true);
  const miss = await schemaSignal(async (d) => {
    await wikiTiers(d, 'kb');
    await mkdir(join(d, 'wiki'), { recursive: true });
    await fs.writeFile(join(d, 'wiki', 'schema.md'), '# Schema\n');
  }, { wiki: { wikiDir: 'kb' } });
  assert.equal(miss.signals.schemaDoc, false);
});

test('detectWikiAdoption: a paths override naming an existing file -> schemaDoc true', async () => {
  const { signals } = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await mkdir(join(d, 'notes'), { recursive: true });
    await fs.writeFile(join(d, 'notes', 'rules.md'), '# Schema\n');
  }, { wiki: {}, paths: { 'docs/wiki-schema.md': 'notes/rules.md' } });
  assert.equal(signals.schemaDoc, true);
});

test('detectWikiAdoption: a dangling override does not fall through to <wikiDir>/schema.md', async () => {
  const { signals } = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await fs.writeFile(join(d, 'wiki', 'schema.md'), '# Schema\n');
  }, { wiki: {}, paths: { 'docs/wiki-schema.md': 'notes/missing.md' } });
  assert.equal(signals.schemaDoc, false);
});

test('detectWikiAdoption: a blank wikiDir means the default for every signal, not the repo root', async () => {
  const { signals } = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await fs.writeFile(join(d, 'wiki', 'schema.md'), '# Schema\n');
  }, { wiki: { wikiDir: '  ' } });
  assert.deepEqual(signals, { configBlock: true, wikiDir: true, index: true, log: true, rawDir: true, schemaDoc: true });
});

test('wiki-default: practice-detect strips a trailing separator from wikiDir', async () => {
  for (const wikiDir of ['kb/', 'kb\\']) {
    const { signals, verdict } = await schemaSignal(async (d) => {
      await wikiTiers(d, 'kb');
      await fs.writeFile(join(d, 'kb', 'schema.md'), '# Schema\n');
    }, { wiki: { wikiDir } });
    assert.deepEqual(
      signals,
      { configBlock: true, wikiDir: true, index: true, log: true, rawDir: true, schemaDoc: true },
      `signals for wikiDir ${JSON.stringify(wikiDir)}`,
    );
    assert.equal(verdict, VERDICT_ADOPTED, `verdict for wikiDir ${JSON.stringify(wikiDir)}`);
  }
});

// #390 — the result names each missing signal by what was probed, so the
// report can say which signal a `partial adoption` verdict lacks.
const CONFIG_BLOCK_LABEL = 'the `wiki` block in `.gvt-agent.json`';

test('detectWikiAdoption: missing lists each absent signal with the location probed, in signal order', async () => {
  const { missing, verdict } = await schemaSignal(async (d) => {
    await mkdir(join(d, 'wiki'), { recursive: true });
    await fs.writeFile(join(d, 'wiki', 'index.md'), '# Index\n');
    await mkdir(join(d, 'raw'), { recursive: true });
  }, undefined);
  assert.equal(verdict, VERDICT_PARTIAL);
  assert.deepEqual(missing, [
    { signal: 'log', label: '`wiki/log.md`' },
    { signal: 'schemaDoc', label: '`wiki/schema.md` or `docs/wiki-schema.md`' },
    { signal: 'configBlock', label: CONFIG_BLOCK_LABEL },
  ]);
});

test('detectWikiAdoption: missing is empty when adopted, and names all six signals when absent', async () => {
  const adopted = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await fs.writeFile(join(d, 'wiki', 'schema.md'), '# Schema\n');
  }, { wiki: {} });
  assert.equal(adopted.verdict, VERDICT_ADOPTED);
  assert.deepEqual(adopted.missing, []);

  const absent = await schemaSignal(async () => {}, undefined);
  assert.equal(absent.verdict, VERDICT_ABSENT);
  assert.deepEqual(absent.missing.map((m) => m.signal), ['wikiDir', 'index', 'log', 'rawDir', 'schemaDoc', 'configBlock']);
});

test('detectWikiAdoption: missing labels follow a custom wikiDir/rawDir and a schema paths override', async () => {
  const custom = await schemaSignal(async () => {}, { wiki: { wikiDir: 'kb/', rawDir: 'sources/' } });
  assert.deepEqual(custom.missing, [
    { signal: 'wikiDir', label: '`kb/`' },
    { signal: 'index', label: '`kb/index.md`' },
    { signal: 'log', label: '`kb/log.md`' },
    { signal: 'rawDir', label: '`sources/`' },
    { signal: 'schemaDoc', label: '`kb/schema.md` or `docs/wiki-schema.md`' },
  ]);

  const override = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await fs.writeFile(join(d, 'wiki', 'schema.md'), '# Schema\n');
  }, { wiki: {}, paths: { 'docs/wiki-schema.md': 'wiki/contracts/wiki-schema.md' } });
  assert.deepEqual(override.missing, [{ signal: 'schemaDoc', label: '`wiki/contracts/wiki-schema.md`' }]);
});

test('SCHEMA_EXPECTATION matches the wiki schema expectation CONVENTIONS.md defines', () => {
  // gvt-dev owns CONVENTIONS.md and gvt-wiki must agree with it, so the pin
  // reads the contract doc, not a skill that now ships from another plugin.
  const conventions = readFileSync(fileURLToPath(new URL('../../../../CONVENTIONS.md', import.meta.url)), 'utf8');
  const { path, prefer } = SCHEMA_EXPECTATION;
  const span = `\`paths['${path}']\`, else \`${prefer}\`, else \`${path}\``;
  assert.ok(conventions.includes(span), `plugin/CONVENTIONS.md does not contain: ${span}`);
});

// #671 / ADR-0077 — an error is not a wrong kind. A candidate that cannot be
// examined stops the chain (so the signal agrees with the audit's finding); a
// wrong-kind candidate that is not the last falls through.
test('detectWikiAdoption: a dangling wiki/schema.md stops the chain, so a real docs/wiki-schema.md does not count -> schemaDoc false', async () => {
  const { signals } = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await makeDanglingLink(join(d, 'wiki', 'schema.md'));
    await mkdir(join(d, 'docs'), { recursive: true });
    await fs.writeFile(join(d, 'docs', 'wiki-schema.md'), '# Schema\n');
  }, { wiki: {} });
  assert.equal(signals.schemaDoc, false);
});

test('detectWikiAdoption: a directory at wiki/schema.md falls through to a real docs/wiki-schema.md -> schemaDoc true', async () => {
  const { signals } = await schemaSignal(async (d) => {
    await wikiTiers(d);
    await mkdir(join(d, 'wiki', 'schema.md'), { recursive: true });
    await mkdir(join(d, 'docs'), { recursive: true });
    await fs.writeFile(join(d, 'docs', 'wiki-schema.md'), '# Schema\n');
  }, { wiki: {} });
  assert.equal(signals.schemaDoc, true);
});

test('practice-detect.mjs imports only node:path, ./expect-prefer.mjs, ./candidate-resolution.mjs, ./path-overrides.mjs and the audit-core presence probes (no maintain-wiki import)', () => {
  // A checkout with core.autocrlf=true has CRLF line ends; parse LF text.
  const src = readFileSync(fileURLToPath(new URL('../lib/practice-detect.mjs', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
  const specs = src.split('\n').filter((l) => l.startsWith('import ')).map((l) => l.slice(l.lastIndexOf(' from ') + 7, -2));
  assert.deepEqual(specs, ['node:path', '#audit-core', './expect-prefer.mjs', './candidate-resolution.mjs', './path-overrides.mjs']);
  const core = src.split('\n').filter((l) => l.startsWith('import ') && l.endsWith(" from '#audit-core';"));
  assert.equal(core.length, 1);
  const bindings = core[0].slice(core[0].indexOf('{') + 1, core[0].indexOf('}')).split(',').map((b) => b.trim()).sort();
  assert.deepEqual(bindings, ['dirExists', 'fileExists']);
});

// The wiring tests declare the schema expectation through a literal fixture
// skill; this pins that literal to the expectation the detector resolves.
// SCHEMA_EXPECTATION carries no `required` field, so the fixture's
// `required: false` (the expectation is optional) is pinned as a literal.
test('SCHEMA_EXPECTATION matches the wiki-fixture skill\'s declared schema expectation', () => {
  const fm = parseYaml(WIKI_SCHEMA_SKILL_FRONTMATTER);
  const files = fm.metadata.expects.files;
  assert.equal(files.length, 1);
  assert.equal(files[0].path, SCHEMA_EXPECTATION.path);
  assert.equal(files[0].prefer, SCHEMA_EXPECTATION.prefer);
  assert.equal(files[0].required, false);
});
