import { t } from './i18n.js';
import { readTrackAudio } from './sing_transport.js';
import { curveOf } from './track_automation.js';
import { phraseClock } from './tempo_clock.js';

export function studioLane(store, t0) {
  return {
    gainDb: t0.audio?.gainDb ?? t0.gainDb ?? 0,
    muted: !!(t0.muted || t0.audio?.muted),
    fx: (t0.fx || []).slice(),
    bpm: store.bpm || 120,
    tempoMap: store.tempoMap || [],
    volPoints: (curveOf(t0, 'VOL')?.points || []).slice(),
    panPoints: (curveOf(t0, 'PAN')?.points || []).slice(),
    // ★ automation clip 是播放/导出时叠加在子轨之上的覆盖层：
    //   这里带上轨 id 与整份 clip 列表，由 sing_transport 按 trackId 过滤。
    trackId: t0.id,
    bus: t0.freezeOf ? 'voice' : t0.kind === 'audio' ? (t0.audioRole || 'backing') : 'voice',
    clips: store.automationClips || [],
  };
}

export function studioLanes(store) {
  const clock = phraseClock(store.bpm,store.tempoMap);
  const b = window.fuBridge;
  const items = [];
  for (const t0 of store.tracks) {
    if (t0.kind !== 'audio' || t0.emptyAudio) continue;
    const audio = t0.audio;
    const path = audio?.path;
    items.push({
      label: audio?.fileName || t0.name,
      filePath: path,
      probe: b?.readAudioBlock && path ? async () => (await b.readAudioBlock(path, 0, undefined, true))?.stamp : undefined,
      read: (active, stamp) => readTrackAudio(b, path, active, stamp),
      startMs: clock(audio?.startBeat || 0)*1000,
      skipMs: audio?.skip, trimMs: audio?.trim, fadeIn: audio?.fadeIn, fadeOut: audio?.fadeOut,
      ...studioLane(store,t0),
    });
  }
  // ★ 已渲染的**每一条**声部轨都进来 —— 只塞"最后一份"的话，渲第二条就会
  //   顶掉第一条，听感上永远只有一条人声。各自的静音 / 增益在这里生效。
  // A/B 对比：A 模式下取各轨的"上一版"字节（没有上一版的轨回退当前版），
  // 不能只换 renderUrl 却继续从 renderByTrack 装载当前版（那样听到的永远还是 B）。
  const playbackBytes = store.transportBytes;
  const frozen = new Set(store.tracks.map(t=>t.freezeOf).filter(Boolean));
  const stale = new Set(store.staleRenderIds);
  for (const t0 of store.tracks) {
    if (t0.kind === 'audio' || frozen.has(t0.id)) continue;
    const vb = playbackBytes[t0.id];
    const previous = store.abWhich === 'A' && store.renderPrevByTrack[t0.id]?.length;
    if (!vb || !t0.notes.length || (!previous && stale.has(t0.id))) continue;
    items.push({
      label: t0.name || t0.singerName || t('渲染结果'),
      bytes: vb,
      ...studioLane(store,t0),
    });
  }
  return items;
}
