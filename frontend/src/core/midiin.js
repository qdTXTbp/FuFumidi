// Web MIDI 硬件输入（录音：把弹的音变成工程里的音符）
// 与 midiout.js（硬件输出，播放驱动）对称：设备枚举/选择 + noteon/noteoff 回调。
//
// ★ 浏览器安全模型：requestMIDIAccess 在 Electron 里直接放行；普通网页首次
//   会弹权限框。枚举不到设备时调用方展示空列表即可（不报错——没插键盘是常态）。

let access = null;
let activeInput = null;
let generation = 0;
const listeners = new Set();
function changed() {
  for (const notify of listeners) notify();
}

export function watchMidiInputs(notify) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

// A temporary performance must not replace the recording device or its handlers.
let performanceInput = null;
export async function listenForPerformance(id, message, lost) {
  const api = await midiAccess();
  const input = api?.inputs.get(id);
  if (!input || input.state === 'disconnected') throw Error('noDevice');
  const temporary = input.connection !== 'open';
  await input.open?.();
  const prior = performanceInput;
  prior?.dispose();
  const onChange = () => { if (input.state === 'disconnected') lost?.(); };
  const handle = e => {
    const event = parseChannelMessage(e.data);
    if (event) message(event, e.timeStamp || nowMs());
  };
  let closed = false;
  function dispose() {
    if (closed) return;
    closed = true;
    input.removeEventListener('midimessage', handle);
    api.removeEventListener?.('statechange', onChange);
    if (performanceInput?.input === input) performanceInput = null;
    if (temporary && activeInput !== input) input.close?.()?.catch?.(() => {});
  }
  input.addEventListener('midimessage', handle);
  api.addEventListener?.('statechange', onChange);
  performanceInput = {input, dispose};
  return dispose;
}

/** 统一时间源：录音用 performance.now()，保证与播放时钟同一单调时基 */
function nowMs() {
  try { return (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now(); } catch (e) { return Date.now(); }
}

/** 当前选中的输入设备 id（持久化由调用方做，这里只管会话内的切换） */
let chosenId = '';

export function midiInSupported() { return typeof navigator !== 'undefined' && !!navigator.requestMIDIAccess; }

/**
 * 解析 MIDI 短消息 → 音符事件（可测纯函数）。
 *
 * Note On（0x90）vel>0 → 'on'；Note Off（0x80）或 Note On vel=0（**另一种
 * 常见 Note Off 编码**，不少键盘只发这种）→ 'off'；其它（CC/PP 等）→ null。
 *
 * @param {Uint8Array|number[]} data  [status, d1, (d2)]
 * @returns {'on'|'off'|null}
 */
export function parseNoteMessage(data) {
  if (!data || data.length < 2) return null;
  const st = data[0] & 0xf0;
  if (st === 0x90 && data[2] > 0) return 'on';
  if (st === 0x80) return 'off';
  if (st === 0x90 && data[2] === 0) return 'off';
  return null;
}

/**
 * 解析 Control Change（0xB0）：录音时需要延音踏板等。
 * @returns {{cc:number, val:number, ch:number}|null}
 */
export function parseControlMessage(data) {
  if (!data || data.length < 3) return null;
  if ((data[0] & 0xf0) !== 0xb0) return null;
  return { cc: data[1] & 0x7f, val: data[2] & 0x7f, ch: data[0] & 0x0f };
}

/** MIDI channel voice only. Reject truncated messages, SysEx and real-time
 * clocks. Values remain in wire precision, including 14-bit pitch bend. */
export function parseChannelMessage(data) {
  if (!data?.length) return null;
  const [status,a,b] = data;
  if (!Number.isInteger(status) || status < 0x80 || status >= 0xf0) return null;
  const type = status & 0xf0, ch = status & 15;
  const bytes = type === 0xc0 || type === 0xd0 ? 2 : 3;
  if (data.length !== bytes || !Number.isInteger(a) || a < 0 || a > 127 ||
      (bytes === 3 && (!Number.isInteger(b) || b < 0 || b > 127))) return null;
  switch (type) {
    case 0x80: case 0x90: return { type:parseNoteMessage(data), ch, midi:a, vel:b };
    case 0xa0: return { type:'polytouch', ch, note:a, val:b };
    case 0xb0: return { type:'cc', ch, cc:a, cv:b };
    case 0xc0: return { type:'program', ch, program:a };
    case 0xd0: return { type:'chaintouch', ch, val:a };
    case 0xe0: return { type:'bend', ch, val:(b << 7) | a };
  }
}

let requesting = null;
async function midiAccess() {
  if (!midiInSupported()) return null;
  if (access) return access;
  if (!requesting) requesting = navigator.requestMIDIAccess({sysex:false}).then(value => {
    access = value;
    access.addEventListener?.('statechange',changed);
    return value;
  }).finally(() => { requesting = null; });
  return requesting;
}

export async function listMidiInputs() {
  try {
    const api = await midiAccess();
    if (!api) return [];
    return Array.from(api.inputs.values()).filter(d => d.state !== 'disconnected')
      .map(d => ({ id:d.id, name:d.name || d.id }));
  } catch { return []; }
}

/** Device swaps detach the previous listener immediately. Deselecting must
 * never open a permissions prompt. Keep legacy callbacks for older clients. */
export async function selectMidiInput(id, handlers = {}) {
  const token = ++generation;
  chosenId = id || '';
  const previous = activeInput;
  activeInput = null;
  if (previous) {
    previous.onmidimessage = null;
    try { await previous.close?.(); } catch {}
  }
  if (!id) return true;
  try {
    const api = await midiAccess();
    if (!api || token !== generation) return false;
    const input = api.inputs.get(id);
    if (!input || input.state === 'disconnected') return false;
    await input.open?.();
    if (token !== generation || input.state === 'disconnected') {
      if (chosenId !== id) await input.close?.();
      return false;
    }
    activeInput = input;
    input.onmidimessage = msg => {
      if (activeInput !== input || token !== generation || performanceInput?.input === input) return;
      const ev = parseChannelMessage(msg.data);
      if (!ev || (handlers.channel >= 0 && ev.ch !== handlers.channel)) return;
      const now = nowMs();
      const atMs = msg.timeStamp > 0 && msg.timeStamp <= now + 100 ? msg.timeStamp : now;
      handlers.onRaw?.(Array.from(msg.data),atMs);
      handlers.onEvent?.(ev,atMs);
      if (ev.type === 'on') handlers.onNoteOn?.(ev.midi,ev.vel,atMs,ev.ch);
      if (ev.type === 'off') handlers.onNoteOff?.(ev.midi,atMs,ev.ch);
      if (ev.type === 'cc') handlers.onControl?.(ev.cc,ev.cv,atMs,ev.ch);
    };
    return true;
  } catch { return false; }
}

/** 状态诊断（UI 提示用） */
export function midiInDeviceName() {
  if (!activeInput) return '';
  try { return activeInput.name || ''; } catch (e) { return ''; }
}
