// Keep MCP permission changes independent of the AI provider draft.
import { reactive } from 'vue';

export const MCP_PROFILES = [
  { id: 'readonly', name: '只读访问', detail: '工程、轨道、选中音符和任务' },
  { id: 'summary', name: '仅工程概览', detail: '工程概况和轨道' },
  { id: 'tasks', name: '仅任务', detail: '任务状态和进度' },
  { id: 'full', name: '完整控制', detail: '操作界面、编辑、保存和启动任务' }
];

export const MCP_ERRORS = {
  DISABLED: 'MCP 已关闭，请重新开启。',
  UNAVAILABLE: 'MCP 服务不可用，请刷新状态或重启桌面版。',
  INVALID_ACCESS: '访问范围无效，请重新选择。',
  SAVE_FAILED: '未能保存访问权限，请刷新后重试。',
  ACCESS_DENIED: '访问被拒绝，请检查当前权限。',
  CONFIRM_REQUIRED: '请先确认授予完整控制权。',
  INVALID_CONFIG: '客户端配置不可用，请刷新后重试。'
};

function validStatus(r) {
  return typeof r?.enabled === 'boolean' && typeof r.running === 'boolean'
    && MCP_PROFILES.some(p => p.id === r.profile)
    && Number.isSafeInteger(r.connections) && r.connections >= 0;
}

// Each mounted panel owns its requests. A slow status/config read must not undo a revocation.
export function createMcpSettings(api) {
  const state = reactive({
    ready: false, enabled: false, running: false, connections: 0, profile: 'readonly',
    checking: false, saving: false, requested: null, config: null, error: '', checkedAt: 0
  });
  let revision = 0;
  let closed = false;

  function fail(code) {
    state.config = null;
    state.error = Object.hasOwn(MCP_ERRORS, code) ? code : 'UNAVAILABLE';
  }

  function readStatus(r) {
    if (!validStatus(r)) {
      state.ready = false;
      return false;
    }
    const next = r.enabled && r.running;
    if (!next || state.profile !== r.profile) state.config = null;
    state.enabled = r.enabled;
    state.profile = !r.enabled && r.profile === 'full' ? 'readonly' : r.profile;
    state.running = next;
    state.connections = next ? r.connections : 0;
    state.ready = true;
    state.checkedAt = Date.now();
    return true;
  }

  async function sync(change, manual) {
    if (closed || state.saving || (!change && state.checking)) return;
    const current = ++revision;
    state.saving = !!change;
    state.requested = change?.profile ?? null;
    state.checking = !change;
    if (change) state.config = null;
    if (manual) state.error = '';
    try {
      const res = await (change ? api.setAccess(change) : api.status());
      if (current !== revision) return;
      state.requested = null;
      if (!readStatus(res) || !res.ok) {
        fail(res?.error);
        return;
      }
      if (state.error === 'UNAVAILABLE' || state.error === 'INVALID_CONFIG') state.error = '';
      if (!state.running || (state.config && !manual)) return;
      // Do not hold the permission controls while loading the client snippet.
      state.saving = false;
      state.checking = true;
      const profile = state.profile;
      const result = await api.clientConfig();
      if (current !== revision) return;
      if (!readStatus(result) || !result.ok || !state.running || profile !== state.profile
        || !result.config?.mcpServers?.fufumidi?.command) {
        fail(result?.error || 'INVALID_CONFIG');
        return;
      }
      state.config = result.config;
    } catch {
      if (current !== revision) return;
      state.ready = false;
      fail('UNAVAILABLE');
    } finally {
      if (current === revision) {
        state.requested = null;
        state.saving = state.checking = false;
      }
    }
  }

  function changeAccess(enabled, profile, confirmed = false) {
    if (state.saving || closed || (!state.ready && (enabled || !state.enabled))) return;
    const change = { enabled, profile };
    if (profile === 'full') {
      if (!enabled) change.profile = 'readonly';
      else if (confirmed === true) change.confirmed = true;
      else if (!state.enabled || state.profile !== 'full') return;
    }
    return sync(change, true);
  }

  return {
    state, changeAccess,
    refresh: (manual = false) => sync(null, manual),
    dispose() {
      closed = true;
      revision++;
      state.config = null;
    }
  };
}
