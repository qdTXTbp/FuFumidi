// ============================================================
// 全局热键（操作系统级）
//
// 与渲染进程里的 onKey 快捷键是两件事：
//   · onKey        —— 应用内快捷键，窗口必须有焦点；分发给 UI 层处理
//   · 本模块       —— globalShortcut 注册到**操作系统**，应用在后台/失焦/最小化时依然触发
//
// 设计原则（用户要求"自己录制"）：
//   1. **默认一个都不注册** —— 系统级热键会和其他软件抢键，必须由用户显式开启；
//   2. 用户在「设置 → 快捷键 → 全局热键」里录制组合键，逐条启用；
//   3. 注册失败（被别的程序占用）如实回报，不静默失败、不覆盖别人的键；
//   4. 改完立即生效（不需要重启应用）。
// ============================================================
'use strict';
const { globalShortcut } = require('electron');

/** 可绑定的动作。id 是渲染进程与设置文件共用的稳定标识。 */
const HOTKEY_ACTIONS = [
  { id: 'toggle', label: '播放 / 暂停', fallback: 'MediaPlayPause' },
  { id: 'next', label: '下一首', fallback: 'MediaNextTrack' },
  { id: 'prev', label: '上一首', fallback: 'MediaPreviousTrack' },
  { id: 'cycleMode', label: '切换播放模式', fallback: 'MediaStop' },
  // 歌单切换：在用户的歌单之间循环（与数字键 1~9 直达互补）
  { id: 'plPrev', label: '上一个歌单', fallback: 'Control+Alt+Left' },
  { id: 'plNext', label: '下一个歌单', fallback: 'Control+Alt+Right' },
];

/** 设置里持久化的形状：{ [actionId]: { accel: string, enabled: boolean } } */
function normalizeMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const a of HOTKEY_ACTIONS) {
    const it = raw[a.id];
    if (!it || typeof it !== 'object') continue;
    const accel = typeof it.accel === 'string' ? it.accel.trim() : '';
    if (!accel) continue;
    out[a.id] = { accel, enabled: it.enabled !== false };
  }
  return out;
}

function createHotkeys({ readSettings, writeSettings, getWindow }) {
  /** 上一次应用的结果，供 UI 展示「已生效 / 被占用」 */
  let state = { map: {}, active: {}, failed: {} };

  function send(channel, payload) {
    try {
      const win = getWindow && getWindow();
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    } catch (e) { /* 窗口还没起来就丢弃，UI 下次 apply 时会拿到状态 */ }
  }

  function readMap() {
    try {
      const s = readSettings() || {};
      return normalizeMap(s.global_hotkeys);
    } catch (e) { return {}; }
  }

  // 组合键绑定回调，不绑定旧的动作。互换两个动作时无需短暂释放系统按键。
  const bindings = new Set();
  function release(accel) {
    try {
      globalShortcut.unregister(accel);
      bindings.delete(accel);
    } catch (_) { /* 保留记录以便退出时重试。无主的回调不会触发动作。 */ }
  }
  function dispatch(accel) {
    const action = HOTKEY_ACTIONS.find(a => state.active[a.id] === accel);
    if (action) send('hotkey:action', action.id);
  }

  // 改键先注册新增组合，再持久化，最后释放不再需要的绑定。
  // 启动时按项容错。保存时若新键被占用或落盘失败，整批维持上次状态。
  function apply(nextMap, { persist = false } = {}) {
    const map = normalizeMap(nextMap || readMap());
    const active = {}, failed = {};
    const pending = new Set();
    const owners = new Map();
    let reject = false;
    for (const { id } of HOTKEY_ACTIONS) {
      const accel = map[id]?.enabled && map[id].accel;
      if (!accel) continue;
      const key = accel.toLowerCase().split('+').map(k => k === 'ctrl' ? 'control' : k).sort().join('+');
      if (owners.has(key)) {
        failed[id] = '组合键重复';
      } else {
        owners.set(key, id);
        try {
          if (!bindings.has(accel)) {
            if (!globalShortcut.register(accel, () => dispatch(accel))) throw Error('系统未能注册该组合键');
            pending.add(accel);
            bindings.add(accel);
          }
          active[id] = accel;
        } catch (e) { failed[id] = String(e?.message || e); }
      }
      // 启动时已不可用的键不妨碍用户逐项修复其他键。
      if (failed[id] && (state.active[id] || state.map[id]?.accel !== accel || !state.map[id]?.enabled)) reject = true;
    }
    if (persist && !reject) {
      try {
        const result = writeSettings({ ...readSettings(), global_hotkeys: map });
        if (result === false || result?.ok === false) throw Error('writeSettings');
      } catch (_) {
        reject = true;
        failed.settings = '无法保存全局热键设置';
      }
    }
    if (persist && reject) {
      for (const accel of pending) release(accel);
    } else {
      state = { map, active, failed };
      const used = new Set(Object.values(active));
      for (const accel of bindings.keys()) if (!used.has(accel)) release(accel);
    }
    // A successfully saved edit may coexist with an unrelated unavailable
    // startup key. Report both facts, preserving prior errors after rollback.
    const payload = {
      ...state, ok: !Object.keys(failed).length, committed: persist && !reject,
      failed: reject ? { ...state.failed, ...failed } : failed,
    };
    send('hotkeys:state', payload);
    return payload;
  }

  /** 应用启动时调用：只按**已保存**的设置注册（默认空 → 一个都不注册） */
  function init() { return apply(null, { persist: false }); }

  /** 退出前必须注销，否则会留下系统级幽灵热键（重装前后都可能踩到） */
  function dispose() {
    for (const accel of bindings.keys()) release(accel);
    state.active = {};
    state.failed = {};
  }

  return { init, apply, dispose, readMap, HOTKEY_ACTIONS, getState: () => ({ ...state }) };
}

module.exports = { createHotkeys, HOTKEY_ACTIONS, normalizeMap };
