// Full-access application actions. No caller-supplied selectors, key bindings,
// file paths, script evaluation, arbitrary store methods or bridge dispatch.
import { nextTick, watch } from 'vue';
import { hasDotEditor } from './dot-editor.js';
import { inTransition, listControls, inspectOptions, useControl, uiIsBlocked, invalidateControls } from './mcp-controls.js';

const pages = new Set(['home','music','play','viz','roll','score','edit','arrange','lyrics',
  'analyze','singer','cover','dialogue','transcribe','render','recognize_score','format','resources','rhythm','compose']);
const taskKinds = new Set(['cover','transcribe','tts','dialogue','sing','render','omr','model',
  'assistant','separate','refine','diffsinger','rvc','gpt','download','separation','install','export','convert','plugin','format','voicebank','soundfont','ace','aceInstall']);
const disabled = (code = 'not_available') => ({ ok: false, code });
const between = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const seconds = v => Number.isFinite(v) ? Math.max(0, Math.round(v * 1000) / 1000) : 0;
const maxAge = 2 * 60 * 1000;
const handles = new Map();
let serial = 0;

function refer(owner, type, key, title, index) {
  const now = Date.now();
  for (const [k, h] of handles) if (now - h.time > maxAge) handles.delete(k);
  if (handles.size >= 512) handles.delete(handles.keys().next().value);
  const ref = type + '-' + (++serial).toString(36);
  handles.set(ref, {owner, type, key, title, index, time:now});
  return ref;
}

function resolve(owner, type, ref, list) {
  const h = handles.get(ref);
  if (!h || h.owner !== owner) return null;
  handles.delete(ref);
  if (h.type !== type || h.time + maxAge < Date.now()) return null;
  const item = list[h.index];
  if (!item || !item.id || item.id !== h.key ||
      (type === 'song' ? item.name : item.startedAt) !== h.title) return null;
  return item;
}
function page(items, args, format) {
  const offset = args.offset ?? 0;
  const limit = Math.min(args.limit ?? 20, 50);
  return {ok:true, total:items.length, offset, items:items.slice(offset, offset + limit).map(format)};
}

// setView updates the hash before Vue has loaded the target. The outgoing
// controls can remain in the DOM during an out-in transition (particularly
// when the desktop is in the background). Wait for the route AND the panel.
export function matchesPage(route, page) {
  const tab = route?.query?.tab || '';
  const panel = route?.query?.panel || '';
  const view = route?.path?.slice(1);
  if (['music', 'home', 'resources', 'rhythm'].includes(page)) return view === page;
  if (['play','viz','roll','score'].includes(page)) return view === 'music' && tab === page;
  if (page === 'lyrics' || page === 'arrange') return view === 'views' && tab === 'edit' && panel === page;
  if (page === 'edit') return view === 'views' && tab === 'edit' && !panel;
  if (['analyze','singer','cover','dialogue'].includes(page)) return view === 'views' && tab === page;
  if (page === 'compose') return view === 'transcode' && tab === 'compose';
  const target = {transcribe:'transcribe', render:'convert', recognize_score:'score', format:'format'}[page];
  return !!target && view === 'transcode' && tab === target;
}

const pageBody = {
  play:'.group-page > .page', viz:'.viz-page', roll:'.roll-page', score:'.score-view',
  edit:'.edit-view', lyrics:'.edit-view', arrange:'.arrange-page', analyze:'.studio-host > .page',
  singer:'.sing-page', cover:'.cv-wrap', dialogue:'[data-dialogue]',
  transcribe:'.tr-view', render:'.convert-view', recognize_score:'.sc-wrap', format:'[data-format-view]',
  compose:'.ace-page',
};

async function waitForPage(page, { app, router, signal }) {
  await nextTick();
  if (signal?.aborted) return disabled('canceled');
  const main = typeof document === 'undefined' ? null : document.querySelector('main.app-main');
  const ready = () => {
    if (!matchesPage(router?.currentRoute?.value, page)) return false;
    if (!main) return true;
    if (!main.firstElementChild || inTransition(main)) return false;
    // CSS can still have zero opacity in the frame in which Vue removes its
    // transition classes. Wait for an actual control to become visible.
    // A persistent group header can appear well before its child page.
    const body = pageBody[page] ? main.querySelector(pageBody[page]) : main.firstElementChild;
    if (!body || !body.getClientRects().length ||
        (body.checkVisibility && !body.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))) return false;
    const candidates = body.querySelectorAll('button, [role="tab"], input, select, textarea');
    if (candidates.length && !Array.from(candidates).some(el => el.getClientRects().length &&
        (!el.checkVisibility || el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})))) return false;
    if (page === 'edit' && !app.isAudio && app.currentSong?.song && !hasDotEditor(app.currentSong.song)) return false;
    return true;
  };
  if (ready()) return {ok:true,page};
  return new Promise(resolve => {
    const done = result => {
      stop();
      observer?.disconnect();
      clearTimeout(timer);
      clearInterval(fallback);
      signal?.removeEventListener('abort', cancel);
      resolve(result);
    };
    const cancel = () => done(disabled('canceled'));
    const check = () => { if (ready()) done({ok:true,page}); };
    const stop = watch(() => router?.currentRoute?.value, check, { flush:'post' });
    const observer = main && new MutationObserver(check);
    observer?.observe(main,{subtree:true,childList:true,attributes:true,attributeFilter:['class']});
    // CSS opacity updates don't cause a DOM mutation.
    const fallback = setInterval(check, 100);
    const timer = setTimeout(() => done(ready() ? {ok:true,page} : disabled('navigation_not_ready')), 10000);
    signal?.addEventListener('abort', cancel, { once:true });
  });
}

function status({ app, router, tasks }) {
  const route = router?.currentRoute?.value;
  const tab = String(route?.query?.tab || '');
  const view = pages.has(app.view) || ['views','transcode'].includes(app.view) ? app.view : 'other';
  const mode = view === 'transcode' && tab === 'score' ? 'recognize_score'
    : tab === 'convert' ? 'render' : tab === 'compose' ? 'compose' : pages.has(tab) ? tab : '';
  const panel = mode === 'edit' && ['lyrics','arrange'].includes(route?.query?.panel) ? route.query.panel : '';
  return { ok:true, view, tab:mode, panel, loaded:!!app.currentSong,
    kind:app.currentSong ? (app.isAudio ? 'audio' : 'midi') : 'none',
    playing:!!app.playing, position:seconds(app.curSec), duration:seconds(app.totalSec),
    trackCount:app.tracks?.length ?? 0, volume:app.volume, speed:app.tempo,
    loop:!!app.loop, metronome:!!app.metro, runningTasks:tasks?.runningCount || 0,
    needsUser:uiIsBlocked(app) };
}

async function transport({ action, value, enabled }, ctx) {
  const { app } = ctx;
  const bad = () => disabled('invalid_arguments');
  if (!app.currentSong && action !== 'volume') return disabled('no_song');
  if ((value !== undefined) !== ['volume','seek','speed'].includes(action)
      || (typeof enabled === 'boolean') !== ['loop','metronome'].includes(action)) return bad();
  switch (action) {
    case 'play': case 'pause':
      if (app.playing !== (action === 'play')) await app.togglePlay();
      if (!!app.playing !== (action === 'play')) return disabled('transport_unavailable');
      break;
    case 'stop': app.stopPlay(); break;
    case 'seek':
      if (!between(value, 0, seconds(app.totalSec))) return bad();
      app.seekSec(value);
      break;
    case 'volume':
      if (!between(value, 0, 1)) return bad();
      app.setVolume(value);
      break;
    case 'speed':
      if (!between(value, .25, 4)) return bad();
      app.setTempo(value);
      break;
    case 'loop': if (app.loop !== enabled) app.toggleLoop(); break;
    case 'metronome':
      if (app.isAudio) return disabled('midi_only');
      if (app.metro !== enabled) app.toggleMetro();
      break;
    default: return bad();
  }
  return status(ctx);
}

function mix({trackIndex, mute, solo, volume}, app) {
  if (app.isAudio || !Number.isInteger(trackIndex) || !app.tracks?.[trackIndex]) return disabled('track_unavailable');
  if ([mute,solo].some(x => x !== undefined && typeof x !== 'boolean') ||
      (volume !== undefined && !between(volume,0,1)) ||
      [mute,solo,volume].every(x => x === undefined)) return disabled('invalid_arguments');
  const track = app.tracks[trackIndex];
  if (volume !== undefined) app.setTrackVol(trackIndex, volume);
  if (mute !== undefined && mute !== !!track.mute) app.toggleTrackMute(trackIndex);
  if (solo !== undefined && solo !== !!track.solo) app.toggleTrackSolo(trackIndex);
  return {ok:true,trackIndex,mute:!!track.mute,solo:!!track.solo,volume:track.vol};
}

function titleOf(song) {
  const raw = String(song.name || '');
  if (/[:\\/]|[\r\n]|(?:pass(?:word)?|api.?key|bearer|token|secret)\b|(?:sk-|gh[pousr]_|hf_)\w{8,}/i.test(raw)) return '';
  return raw.trim().slice(0,110);
}

export async function runAppTool(name, args, context) {
  const {app, tasks, router, signal} = context;
  if (signal?.aborted) return disabled('canceled');
  if (!app || !args) return disabled();
  try {
    if (name === 'app_status') return status(context);
    if (uiIsBlocked(app)) return disabled('user_interaction_required');
    switch (name) {
      case 'app_navigate': {
        if (!pages.has(args.page)) return disabled('unknown_page');
        invalidateControls();
        if (args.page === 'recognize_score') {
          await router.push({path:'/transcode',query:{tab:'score'}});
        } else if (args.page === 'compose') {
          await router.push({path:'/transcode',query:{tab:'compose'}});
        } else if (args.page === 'roll') {
          await router.push({path:'/music',query:{tab:'roll'}});
        } else app.setView(args.page === 'render' ? 'convert' : args.page);
        return await waitForPage(args.page, context);
      }
      case 'app_library': {
        const search = (args.search || '').toLocaleLowerCase();
        const songs = app.songs || [];
        const rows = songs.map((song,index) => ({index,song,title:titleOf(song)}))
          .filter(row => row.title.toLocaleLowerCase().includes(search));
        return page(rows, args, ({song,index,title}) => ({
          ref:refer(context.clientId,'song',song.id,song.name,index), title, selected:song.id === app.currentId,
          kind:song.kind === 'audio' ? 'audio' : 'midi', duration:seconds(song.song?.totalSec ?? song.duration),
        }));
      }
      case 'app_load': {
        const song = resolve(context.clientId,'song',args.ref,app.songs || []);
        if (!song) return disabled('stale_reference');
        invalidateControls();
        if (app.currentId !== song.id && !await app.selectSong(song.id)) return disabled('song_unavailable');
        if (signal?.aborted || app.currentId !== song.id) return disabled('canceled');
        return args.play ? transport({action:'play'},context) : status(context);
      }
      case 'app_transport': return await transport(args,context);
      case 'app_mix_track': return mix(args,app);
      case 'app_running_tasks': {
        const list = tasks?.tasks ?? [];
        const running = list.map((task,index) => ({task,index})).filter(r => r.task.status === 'running');
        return page(running,args,({task,index}) => ({
          ref:refer(context.clientId,'task',task.id,task.startedAt,index),kind:taskKinds.has(task.kind) ? task.kind : 'other',
          cancelable:!!task.cancelable,progress:Number.isFinite(task.progress) ? task.progress : 0,
        }));
      }
      case 'app_cancel_task': {
        const task = resolve(context.clientId,'task',args.ref,tasks?.tasks || []);
        if (!task || task.status !== 'running') return disabled('stale_reference');
        if (!task.cancelable) return disabled('not_cancelable');
        const result = await tasks.cancel(task.id);
        return result?.ok ? {ok:true,requested:true} : disabled('cancel_unavailable');
      }
      case 'app_controls': return listControls(args,context);
      case 'app_options': return inspectOptions(args,context);
      case 'app_activate': case 'app_set_control': return useControl(name,args,context);
      default: return disabled('unknown_tool');
    }
  } catch {
    return disabled('action_failed');
  }
}
