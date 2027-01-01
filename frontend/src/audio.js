// 音频引擎单例：AudioContext + Synth + Player
// 惰性初始化：首次播放 / 导入时才创建，避免阻塞首屏。
import { Synth } from './core/synth.js';
import { shallowRef } from 'vue';
import { initialSource, updateSource } from './core/soundfont-source.js';
export const playbackSource=shallowRef(initialSource());
let pendingDefault=null;
let selection=0;

export async function readyForMidi() {
  const {synth:s}=ensureAudio();
  while (s===synth) {
    const pending=s.sf2Loading || pendingDefault;
    if (!pending) return s.soundfont.ready;
    await pending;
  }
  return false;
}
export function setManualPreset(key) {
  return synth?.selectManualPreset(Number(key)) || false;
}
import { Player } from './core/player.js';
import { t } from './core/i18n.js';
import { pickDefaultSoundfont, shouldLazyLoadDefaultGm } from './core/default_soundfont.js';

let ctx = null;
let synth = null;
let player = null;
let __fufumidiCtxWedged = false;   // synth 实测报告「context 被毒化」（见 ensureEngineHealthy）

// 初始化必须整体成功才落到模块变量（见下方 catch 的说明），所以这里用局部名装配。
export function ensureAudio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error(t('当前环境不支持 Web Audio API'));
    let c = null;
    try {
      try { c = new AC({ latencyHint: 'interactive' }); } catch (e) { c = new AC(); }
      const s = new Synth(c);
      // 应用持久化的音效设置（EQ/低音增强/空间声），随存随用
      try {
        const fx = JSON.parse(localStorage.getItem('fufumidi_fx') || 'null');
        if (fx) {
          if (fx.enabled) s.setFxEnabled(true);
          if (Array.isArray(fx.gains)) s.setEqGains(fx.gains);
          if (typeof fx.bass === 'number') s.setBassBoost(fx.bass);
          if (typeof fx.spatial === 'number') s.setSpatial(fx.spatial);
        }
      } catch (e) {}
      // 加载音色工坊所选的音色库（优先），否则按环境回退：
      //   桌面端默认内置合成器，网页端默认内置 GeneralUser.sf2
      // localStorage 直读：启动时 restoreSongs→selectSong→ensureAudio 先于 settings 异步加载，
      // window 引用此时尚未同步（曾导致重启后总是回退内置音色），localStorage 同步读取无竞态
      let saved = null;
      try { saved = window.__fufumidi_activeSoundfont || localStorage.getItem('fufumidi_soundfont') || null; } catch (e) { saved = window.__fufumidi_activeSoundfont || null; }
      const bridge = (typeof window !== 'undefined') ? window.fuBridge : null;
      const source = saved || (bridge ? 'internal' : 'web:generaluser');
      window.__fufumidiActivePlayer = null;
      window.__fufumidi_appliedSoundfont = null;
      window.__fufumidi_defaultGmApplied = null;
      s.onSoundfont=state=>{
        if(s!==synth)return;
        playbackSource.value=state;
        window.__fufumidi_appliedSoundfont=state.source;
      };
      const p = new Player(s);
      p.onEnd = () => {
        // 播完自动复位（由 store 监听处理 UI 状态）
        if (typeof window !== 'undefined' && window.__fufumidiOnEnd) window.__fufumidiOnEnd();
        // 播放模式自动切歌（App.vue 注入 handleTrackEnd）
        if (typeof window !== 'undefined' && window.__fufumidiAutoNext) {
          setTimeout(() => { try { window.__fufumidiAutoNext(); } catch (e) {} }, 10);
        }
      };
      // ★ 引擎自愈钩子：SF2 worklet 毒化实测（装载成功但 context 永远 suspended）时，
      //   synth 会回调这里；audio.js 在下一次 ensureEngineHealthy 里整体重建。
      s.onContextWedged = () => { __fufumidiCtxWedged = true; };
      // 三件都建好后再落到模块变量：任何一步抛异常都不会留下
      // 「ctx 有值但 synth/player 为 null」的半初始化单例。那种状态下上面这个 if (!ctx)
      // 永远不会再进入、也就永远不会重建，而调用方（如 selectSong 里的 player.stop()）
      // 会直接崩在 null 上 —— 表现为「任何一次选曲都失败，必须重启应用」。
      ctx = c; synth = s; player = p;
      if (typeof window !== 'undefined') window.__fufumidiActivePlayer = p;
      // P0-5：默认 GM 懒加载（后台进行，不阻塞首屏/首播；失败静默保持内置合成器）
      const desired=++selection;
      if(source==='internal' && bridge){
        const job=maybeLoadDefaultGm(s,desired).then(loaded=>{
          if(!loaded && s===synth && desired===selection && s.soundfont.status!=='error')
            return s.setSoundfont('internal');
        }).finally(()=>{if(pendingDefault===job)pendingDefault=null;});
        pendingDefault=job;
      }else void s.setSoundfont(source);
    } catch (e) {
      // 关掉半成品上下文并保持模块变量为 null，让下一次 ensureAudio 能重新尝试
      try { if (c && c.state !== 'closed') c.close(); } catch (_) {}
      ctx = null; synth = null; player = null;
      throw e;
    }
    // 曲尾淡出（无缝过渡的听觉掩蔽；可在音效面板关闭）
    window.__fufumidiBaseVol = 0.85;
    setInterval(() => {
      try {
        if (!player || !player.song || !ctx || ctx.state !== 'running') return;
        const xf = localStorage.getItem('fufumidi_crossfade') !== '0';
        const base = window.__fufumidiBaseVol != null ? window.__fufumidiBaseVol : 0.85;
        if (!xf) { if (synth && synth.master.gain.value !== base) synth.setVolume(base); return; }
        // 睡眠定时淡出优先（<15s 时不叠加曲尾淡出）
        if (window.__fufumidiSleepFade) return;
        const cur = player.currentSec();
        const total = player.song.totalSec || 0;
        const left = total - cur;
        // 曲尾淡出 + 曲首淡入（从头播放时），歌曲衔接更顺滑
        if (player.playing && left > 0 && left < 1.5) synth.setVolume(Math.max(0.05, base * (left / 1.5)));
        else if (player.playing && cur < 0.6 && left > 1.5) synth.setVolume(Math.max(0.05, base * Math.min(1, cur / 0.6)));
        else if (synth.master.gain.value !== base) synth.setVolume(base);
      } catch (e) {}
    }, 300);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return { ctx, synth, player };
}

/**
 * P0-5：默认 GM 音色懒加载。
 * 只在「用户没显式选过音色」且设置未关闭时，把随包分发的 GeneralUser GS 装进 synth。
 * 判定逻辑在 core/default_soundfont.js（有单测）；这里只做副作用。失败不弹窗，保持内置合成器。
 */
async function maybeLoadDefaultGm(s, request=selection) {
  const active=()=>s===synth && request===selection;
  try {
    const bridge=window.fuBridge;
    if (!bridge?.soundfonts?.list) return false;
    let explicit,flag;
    try {
      if(bridge.e2e && localStorage.getItem('fufumidi_e2e_audio')!=='1')return false;
      explicit=localStorage.getItem('fufumidi_soundfont');
      flag=localStorage.getItem('fufumidi_default_gm');
    } catch {}
    if(!shouldLazyLoadDefaultGm({explicitSource:explicit,defaultGmFlag:flag}))return false;
    updateSource(s,{status:'loading',requested:'default'});
    const pick=pickDefaultSoundfont(await bridge.soundfonts.list());
    if(!active())return false;
    if(!pick) {
      updateSource(s,{status:'error',error:t('未找到默认 GM 音色，请在音色工坊选择音色')});
      return false;
    }
    const r=await s.setSoundfont(pick.path);
    if(active() && r?.ok && r.using==='sf2'){
      window.__fufumidi_defaultGmApplied=pick.path;
      return true;
    }
  }catch(e){
    if(active())updateSource(s,{status:'error',error:String(e.message||e)});
  }
  return false;
}

export function applySoundfont(source) {
  const {synth:s}=ensureAudio();
  ++selection;
  pendingDefault=null;
  return s.setSoundfont(source);
}

/**
 * 引擎健康自愈：播放前调用。context 卡死在 suspended（resume 永不返回）时整体重建。
 * 背景（2026-10-11 曲库全无声事故）：libfluidsynth 的 worklet 胶水在部分环境会把
 * AudioContext 毒化成「装载一切成功、但永远无声」，且 resume() 的 promise 永不 settle ——
 * 唯一的解法是换一个全新 AudioContext（实测新建的 context 立即 running）。
 * 重建会封禁本会话的 worklet 合成路径（sessionStorage 标记，synth 侧读取），
 * 下一次 setSoundfont 直接走主线程 ScriptProcessor 合成。
 * 返回 { rebuilt }：rebuilt=true 时旧 player 已废弃，调用方必须重新装载当前曲目。
 */
export async function ensureEngineHealthy() {
  ensureAudio();
  if (ctx.state === 'running' && !__fufumidiCtxWedged) return { rebuilt: false };
  if (ctx.state !== 'running') {
    // SF2 装载若在进行中，等它结束再判断（装载期间 state 可能仍 suspended）
    try { if (synth && synth.sf2Loading) await Promise.race([synth.sf2Loading, new Promise((r) => setTimeout(r, 3000))]); } catch (e) {}
    if (ctx.state === 'running' && !__fufumidiCtxWedged) return { rebuilt: false };
    let ok = false;
    try {
      ok = await Promise.race([
        ctx.resume().then(() => ctx.state === 'running').catch(() => false),
        new Promise((r) => setTimeout(() => r(false), 1500)),
      ]);
    } catch (e) { ok = false; }
    if (ok && !__fufumidiCtxWedged) return { rebuilt: false };
  }
  // ——到这里：context 救不回来 —— 整体重建 ——
  // ★ 重试循环：本机实测「渲染器刚启动那几秒创建的 AudioContext 会永久卡死在
  //   suspended（resume 永不返回），稍后创建的正常」—— 所以重建后若仍不 running，
  //   关掉重试（最多 5 次、间隔 800ms），总能拿到一个健康的 context。
  console.warn('[audio] AudioContext 无法恢复（启动期创建的 context 已损坏），重建音频引擎');
  try { sessionStorage.setItem('fufumidi_worklet_banned', '1'); } catch (e) {}
  let running = false;
  for (let i = 0; i < 5 && !running; i++) {
    if(synth) {
      ++selection;
      pendingDefault=null;
      synth.onSoundfont=null;
      synth.allStop();
      synth.clearSf2();
      synth.soundfont.generation++;
    }
    try { if (ctx && ctx.state !== 'closed') { try { ctx.close(); } catch (e2) {} } } catch (e) {}
    ctx = null; synth = null; player = null;
    __fufumidiCtxWedged = false;
    ensureAudio();
    try {
      running = await Promise.race([
        ctx.resume().then(() => ctx.state === 'running').catch(() => false),
        new Promise((r) => setTimeout(() => r(false), 1200)),
      ]);
    } catch (e) { running = false; }
    if (!running) await new Promise((r) => setTimeout(r, 800));
  }
  if (!running) console.warn('[audio] 重建 5 次仍无健康的 AudioContext（本机音频子系统异常）');
  return { rebuilt: true };
}
// 暴露当前 Synth 供 apply / 查询
export async function setActiveSoundfontRef(v) {
  const source=v||'internal';
  const {ctx:c,synth:s}=ensureAudio();
  const request=++selection;
  pendingDefault=null;
  // Do not delay dispatch of the generation change until a suspended
  // AudioContext wakes up. Later requests must always win.
  if(c.state==='suspended')void c.resume().catch(()=>{});
  const result=await s.setSoundfont(source);
  if(s!==synth || request!==selection)return {ok:false,superseded:true};
  if(result?.ok) {
    window.__fufumidi_activeSoundfont=source;
    window.__fufumidi_defaultGmApplied=null;
    try { localStorage.setItem('fufumidi_soundfont',source); } catch {}
  }
  return result;
}

/**
 * P0-5：手动触发默认 GM 懒加载（音色工坊开关打开时立即试一次；E2E 也走这里验证真链路）。
 * 返回 Promise<boolean>：true = 已把 GeneralUser 装进 synth。
 */
export async function tryDefaultGm() {
  try {
    ensureAudio();
    if (!synth) return false;
    if(pendingDefault)await pendingDefault;
    if(window.__fufumidi_defaultGmApplied===synth.soundfont.source && synth.soundfont.ready)return true;
    return await maybeLoadDefaultGm(synth);
  } catch (e) { return false; }
}

export function getCtx() { return ctx; }
export function getSynth() { return synth; }
export function getPlayer() { return player; }
export function hasAudio() { return !!ctx; }

// 诊断/E2E 钩子：控制台或自动化可手动挑一次默认 GM（与首播自动懒加载同一函数）
if (typeof window !== 'undefined') {
  window.__fufumidiTryDefaultGm = () => tryDefaultGm();
}
