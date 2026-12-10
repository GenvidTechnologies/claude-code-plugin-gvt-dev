import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildContext, run, RULES, PAGE } from '../windows-session-context.mjs';

const HOOKS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_ROOT = path.resolve(HOOKS_DIR, '..');
const ENTRY_SCRIPT = path.join(HOOKS_DIR, 'windows-session-context.mjs');

function captureRun(platform) {
  const out = [];
  const code = run({ platform, pluginRoot: PLUGIN_ROOT, write: (s) => out.push(s) });
  return { code, text: out.join('') };
}

test('windows-session-context: a non-Windows platform gets no context and no output', () => {
  for (const platform of ['linux', 'darwin', 'freebsd']) {
    assert.equal(buildContext({ platform, pluginRoot: PLUGIN_ROOT }), null, platform);
    const { code, text } = captureRun(platform);
    assert.equal(code, 0, platform);
    assert.equal(text, '', platform);
  }
});

test('windows-session-context: win32 writes a SessionStart payload with every rule and the page path', () => {
  const { code, text } = captureRun('win32');
  assert.equal(code, 0);
  const payload = JSON.parse(text);
  assert.equal(payload.hookSpecificOutput.hookEventName, 'SessionStart');
  const context = payload.hookSpecificOutput.additionalContext;
  for (const rule of RULES) assert.ok(context.includes(rule), `missing rule: ${rule}`);
  assert.ok(context.includes(path.join(PLUGIN_ROOT, 'docs', PAGE)));
});

test('windows-session-context: the page the context names exists', () => {
  assert.ok(existsSync(path.join(PLUGIN_ROOT, 'docs', PAGE)));
});

test('windows-session-context: the context stays small', () => {
  // It is added to every session on Windows. The install path varies, so a
  // short placeholder root keeps the measure about the text itself.
  const context = buildContext({ platform: 'win32', pluginRoot: 'R' });
  assert.ok(RULES.length <= 12, `rules: ${RULES.length}`);
  assert.ok(context.length <= 2500, `characters: ${context.length}`);
  for (const line of context.split('\n')) assert.ok(line.length <= 240, `line too long: ${line}`);
});

test('windows-session-context: python3 is the first rule', () => {
  assert.match(RULES[0], /python3/);
});

test('windows-session-context: the entry script prints context only on Windows', () => {
  const r = spawnSync(process.execPath, [ENTRY_SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT },
  });
  assert.equal(r.status, 0, r.stderr);
  if (process.platform === 'win32') {
    const payload = JSON.parse(r.stdout);
    assert.ok(payload.hookSpecificOutput.additionalContext.includes(PAGE));
  } else {
    assert.equal(r.stdout, '');
  }
});

test('windows-session-context: hooks.json wires the script as a SessionStart hook', () => {
  const hooks = JSON.parse(readFileSync(path.join(HOOKS_DIR, 'hooks.json'), 'utf8')).hooks;
  const commands = (hooks.SessionStart || []).flatMap((e) => e.hooks.map((h) => h.command));
  assert.ok(
    commands.includes('node "${CLAUDE_PLUGIN_ROOT}/hooks/windows-session-context.mjs"'),
    `SessionStart commands: ${JSON.stringify(commands)}`,
  );
});
