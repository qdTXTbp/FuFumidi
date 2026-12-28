import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMcpSettings, MCP_ERRORS, MCP_PROFILES } from '../src/core/mcpSettings.js';
import { formatMcpConfig } from '../src/core/mcpClientConfig.js';
import { mcpEn, mcpJa } from '../src/core/mcpI18n782.js';

const off = { ok: true, enabled: false, profile: 'readonly', running: false, connections: 0 };
const on = { ...off, enabled: true, running: true };
const config = { mcpServers: { fufumidi: { command: 'fake executable', args: ['--stdio'], env: {} } } };

function mock(initial = off) {
  const calls = [];
  let snapshot = initial;
  const api = {
    status: async () => snapshot,
    setAccess: async change => {
      calls.push(change);
      snapshot = { ...(change.enabled ? on : off), profile: change.profile };
      return snapshot;
    },
    clientConfig: async () => {
      calls.push('config');
      return { ...snapshot, config };
    }
  };
  return { ...createMcpSettings(api), api, calls };
}

test('disabled MCP never asks for a config and can remember a restricted profile', async () => {
  const panel = mock();
  assert.equal(panel.state.enabled, false);
  assert.equal(panel.state.profile, 'readonly');
  await panel.refresh();
  assert.equal(panel.state.ready, true);
  assert.deepEqual(panel.calls, []);
  await panel.changeAccess(false, 'summary');
  assert.equal(panel.state.profile, 'summary');
  assert.equal(panel.state.config, null);
  await panel.changeAccess(true, 'summary');
  assert.deepEqual(panel.state.config, config);
  await panel.refresh();
  assert.deepEqual(panel.calls, [
    { enabled: false, profile: 'summary' }, { enabled: true, profile: 'summary' }, 'config'
  ]);
});

test('full control requires an explicit grant, disabling resets it to read only', async () => {
  const panel = mock();
  await panel.refresh();
  await panel.changeAccess(true, 'full');
  assert.deepEqual(panel.calls, []);
  await panel.changeAccess(true, 'full', true);
  assert.equal(panel.state.profile, 'full');
  assert.deepEqual(panel.calls[0], { enabled: true, profile: 'full', confirmed: true });
  const pending = panel.changeAccess(false, 'full');
  assert.equal(panel.state.config, null);
  await pending;
  assert.equal(panel.state.profile, 'readonly');
  assert.deepEqual(panel.calls.at(-1), { enabled: false, profile: 'readonly' });
  await panel.changeAccess(true, 'full');
  assert.equal(panel.state.enabled, false);
});

test('the same desktop snapshot supplies generic JSON, VS Code and Codex without changing its arguments', async () => {
  const panel = mock(on);
  const app = {
    command: 'D:\\测试 安装\\FuFumidi.exe',
    args: ['D:\\数据\\MCP 测试\\stdio.cjs'],
    env: { ELECTRON_RUN_AS_NODE: '1', FUFUMIDI_MCP_PROFILE: 'mock-local-id' }
  };
  panel.api.clientConfig = async () => ({ ...on, config: { mcpServers: { fufumidi: app } } });
  await panel.refresh();
  const format = kind => formatMcpConfig(panel.state.config, kind);
  assert.deepEqual(JSON.parse(format('vscode')), { servers: { fufumidi: { type: 'stdio', ...app } } });
  assert.match(format('codex'), /^\[mcp_servers\.fufumidi\]/);
  assert.ok(format('codex').includes(JSON.stringify(app.args)));
  assert.deepEqual(JSON.parse(format('json')), { mcpServers: { fufumidi: app } });
  assert.deepEqual(panel.state.config.mcpServers.fufumidi, app);
});

test('a stale status read never overwrites a new profile or a disconnect', async () => {
  const panel = mock({ ...on, profile: 'full', connections: 3 });
  await panel.refresh();
  assert.equal(panel.state.connections, 3);
  const { promise, resolve } = Promise.withResolvers();
  panel.api.status = () => promise;
  const pending = panel.refresh();
  await panel.changeAccess(true, 'tasks');
  await panel.changeAccess(false, 'tasks');
  resolve({ ...on, profile: 'full', connections: 2 });
  await pending;
  assert.equal(panel.state.profile, 'tasks');
  assert.equal(panel.state.connections, 0);
  assert.equal(panel.state.config, null);
});

test('late configuration is discarded after revocation or leaving settings', async () => {
  for (const disconnect of [true, false]) {
    const panel = mock(on);
    const { promise, resolve } = Promise.withResolvers();
    const request = Promise.withResolvers();
    panel.api.clientConfig = () => { request.resolve(); return promise; };
    const pending = panel.refresh();
    await request.promise;
    if (disconnect) await panel.changeAccess(false, 'readonly');
    else panel.dispose();
    resolve({ ...on, config });
    await pending;
    assert.equal(panel.state.config, null);
    assert.equal(panel.state.enabled, !disconnect);
  }
});

test('failed start preserves the on/off control and retry uses the same scope', async () => {
  const panel = mock({ ...on, profile: 'tasks', ok: false, running: false, error: 'UNAVAILABLE' });
  await panel.refresh();
  assert.equal(panel.state.enabled, true);
  assert.equal(panel.state.running, false);
  assert.equal(panel.state.error, 'UNAVAILABLE');
  assert.deepEqual(panel.calls, []);
  await panel.changeAccess(true, panel.state.profile);
  assert.equal(panel.state.error, '');
  assert.deepEqual(panel.state.config, config);
});

test('retrying an already approved full profile never creates a new approval', async () => {
  const panel = mock({ ...on, profile: 'full', running: false });
  await panel.refresh();
  await panel.changeAccess(true, panel.state.profile);
  assert.deepEqual(panel.calls[0], { enabled: true, profile: 'full' });
});

test('failed permission changes restore the confirmed selection and ignore concurrent clicks', async () => {
  const panel = mock(on);
  await panel.refresh();
  const { promise, resolve } = Promise.withResolvers();
  panel.api.setAccess = () => promise;
  const pending = panel.changeAccess(true, 'summary');
  assert.equal(panel.state.requested, 'summary');
  assert.equal(panel.state.config, null);
  assert.equal(panel.changeAccess(true, 'tasks'), undefined);
  resolve({ ...on, running: false, ok: false, error: 'SAVE_FAILED' });
  await pending;
  assert.equal(panel.state.requested, null);
  assert.equal(panel.state.profile, 'readonly');
  assert.equal(panel.state.error, 'SAVE_FAILED');
  assert.equal(panel.state.config, null);
});

test('invalid, mismatched or throwing replies cannot expose prior config or raw errors', async () => {
  const panel = mock(on);
  await panel.refresh();
  panel.api.clientConfig = async () => ({ ...on, config, profile: 'tasks' });
  await panel.refresh(true);
  assert.equal(panel.state.config, null);
  assert.equal(panel.state.error, 'INVALID_CONFIG');
  panel.api.status = async () => ({ ok: false, error: 'private-data' });
  await panel.refresh(true);
  assert.equal(panel.state.error, 'UNAVAILABLE');
  assert.equal(panel.state.ready, false);
  panel.api.status = async () => { throw new Error('private-data'); };
  await panel.refresh(true);
  assert.doesNotMatch(JSON.stringify(panel.state), /private-data/);
  await panel.changeAccess(false, 'readonly');
  assert.equal(panel.state.enabled, false);
});

test('MCP access levels, controls and diagnostics are localized', () => {
  const vue = readFileSync(new URL('../src/components/McpSettings.vue', import.meta.url), 'utf8');
  const keys = [
    ...MCP_PROFILES.flatMap(p => [p.name, p.detail]), ...Object.values(MCP_ERRORS),
    ...Array.from(vue.matchAll(/\bt\('([^']+)'\)/g), m => m[1]),
    '请手动复制选中的配置。', 'AI 生成服务'
  ];
  for (const key of keys) {
    if (key === '取消') continue;
    assert.ok(mcpEn[key] && mcpJa[key], key);
  }
});
