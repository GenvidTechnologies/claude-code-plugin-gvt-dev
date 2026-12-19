import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ciActions, dependencies, mcpPins, runtime } from '../lib/checks/freshness.mjs';
import { fail, fixture, ok } from './helpers.mjs';

test('dependencies reports a package a major version behind, and reads npm outdated exit 1', async () => {
  const { ctx, calls } = fixture({
    files: {
      'package.json': { dependencies: { left: '^1.0.0', minor: '^2.1.0' } },
      'test/fixtures/x/package.json': { dependencies: { ignored: '1.0.0' } },
    },
    commands: (cmd) =>
      cmd.startsWith('npm outdated')
        ? fail(1, '', JSON.stringify({ left: { current: '1.4.0', wanted: '1.4.0', latest: '3.0.0' }, minor: { current: '2.1.0', wanted: '2.3.0', latest: '2.3.0' } }))
        : undefined,
  });
  const r = await dependencies(ctx);
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].summary, /left is 2 major version\(s\) behind in package\.json/);
  assert.match(r.measured[0], /2 declared, 2 outdated \(1 within/);
  assert.equal(calls.filter((c) => c.cmd.startsWith('npm')).length, 1, 'the fixture manifest is not checked');
});

test('dependencies records a failed npm call as a gap, not a pass', async () => {
  const { ctx } = fixture({ files: { 'package.json': { dependencies: { a: '1.0.0' } } }, commands: () => fail(1, 'npm ERR! network') });
  const r = await dependencies(ctx);
  assert.equal(r.findings.length, 0);
  assert.match(r.gaps.join('\n'), /npm outdated failed/);
});

test('dependencies names the manifests it does not support', async () => {
  const { ctx } = fixture({ files: { 'requirements.txt': 'x==1\n' } });
  const r = await dependencies(ctx);
  assert.equal(r.status, 'not-run');
  assert.match(r.reason, /requirements\.txt/);
});

const nodeIndex = JSON.stringify([{ version: 'v27.0.0', lts: false }, { version: 'v26.1.0', lts: 'Lithium' }]);

test('runtime reports declared versions that disagree and lag the latest LTS', async () => {
  const { ctx } = fixture({
    files: {
      '.nvmrc': '22\n',
      'package.json': { engines: { node: '>=20' } },
      '.github/workflows/ci.yml': "      - uses: actions/setup-node@v4\n        with:\n          node-version: '22'\n",
    },
    commands: (cmd) => (cmd === 'curl' ? ok(nodeIndex) : undefined),
  });
  const r = await runtime(ctx);
  const s = r.findings.map((f) => f.summary).join('\n');
  assert.match(s, /disagree \(majors 22, 20\)/);
  assert.match(s, /major 20\) is older than the latest LTS \(major 26\)/);
  assert.ok(r.measured.some((m) => /latest Node LTS: v26\.1\.0/.test(m)));
});

test('runtime states the gap when nodejs.org cannot be read', async () => {
  const { ctx } = fixture({ files: { '.nvmrc': '26\n' } });
  const r = await runtime(ctx);
  assert.equal(r.status, 'pass');
  assert.match(r.gaps[0], /could not be read/);
});

test('runtime does not run when no version is declared', async () => {
  assert.equal((await runtime(fixture().ctx)).status, 'not-run');
});

test('ci-actions reports unpinned and outdated actions and skips SHA pins', async () => {
  const sha = 'a'.repeat(40);
  const { ctx } = fixture({
    files: {
      '.github/workflows/ci.yml': [
        'jobs:',
        '  x:',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '      - uses: someone/tool@main',
        `      - uses: pinned/action@${sha}`,
        '      - uses: ./local-action',
        '      - uses: gone/action@v1',
      ].join('\n'),
    },
    commands: (cmd, args) => {
      if (cmd !== 'gh') return undefined;
      if (args[1] === 'repos/actions/checkout/releases/latest') return ok('v6.0.0\n');
      return fail(1, 'Not Found');
    },
  });
  const r = await ciActions(ctx);
  const s = r.findings.map((f) => f.summary).join('\n');
  assert.match(s, /someone\/tool is not pinned/);
  assert.match(s, /actions\/checkout is at v4; the latest release is v6\.0\.0/);
  assert.match(r.gaps.join('\n'), /gone\/action: the latest release could not be read/);
  assert.ok(r.measured.some((m) => /commit SHA/.test(m)));
});

test('mcp-pins compares pinned MCP servers and installed plugins with their latest versions', async () => {
  const { ctx } = fixture({
    files: {
      '.mcp.json': { mcpServers: { a: { command: 'npx', args: ['-y', '@scope/server@1.0.0'] }, b: { command: 'npx', args: ['loose-server'] }, c: { command: 'python', args: ['srv.py'] } } },
      'plugin/.claude-plugin/plugin.json': { name: 'mine' },
    },
    homeFiles: {
      '.claude/plugins/installed_plugins.json': {
        version: 2,
        plugins: {
          'other@market': [{ scope: 'user', installPath: '/x/other', version: '1.0.0' }],
          'mine@market': [{ scope: 'user', installPath: '/x/mine', version: '0.1.0' }],
          'elsewhere@market': [{ scope: 'project', projectPath: '/some/other/project', installPath: '/x/e', version: '1.0.0' }],
        },
      },
      '.claude/plugins/marketplaces/market/.claude-plugin/marketplace.json': {
        plugins: [
          { name: 'other', source: { ref: 'v1.2.0' } },
          { name: 'mine', source: { ref: 'v0.2.0' } },
        ],
      },
    },
    commands: (cmd) => (cmd.startsWith('npm view @scope/server') ? ok('1.3.0\n') : undefined),
  });
  const r = await mcpPins(ctx);
  const s = r.findings.map((f) => f.summary).join('\n');
  assert.match(s, /MCP server a pins @scope\/server@1\.0\.0; the latest is 1\.3\.0/);
  assert.match(s, /MCP server b runs loose-server with no pinned version/);
  assert.match(s, /Plugin other is at 1\.0\.0; its catalog names 1\.2\.0/);
  assert.doesNotMatch(s, /Plugin mine/, 'the plugin whose source is this repository is not flagged');
  assert.doesNotMatch(r.measured.join('\n'), /elsewhere/, 'a plugin installed for another project does not apply');
  assert.ok(r.measured.some((m) => /c runs python srv\.py/.test(m)));
});

test('mcp-pins does not run with nothing to compare', async () => {
  const r = await mcpPins(fixture().ctx);
  assert.equal(r.status, 'not-run');
});
