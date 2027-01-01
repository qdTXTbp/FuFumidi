import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { audioRecord } from '../src/core/media-library/split.js';
import { cancelMidiJobs, playbackData, trimMidiViews } from '../src/core/midi-resource.js';
import { sourceIndex } from '../src/core/midi-index.js';
import { activeVersion } from '../src/core/media-library/midi-versions.js';
import { guideActions } from '../src/core/guide_actions.js';
import { bindLibraryMediaSession } from '../src/core/media-library/session.js';
import { VOCAL_TABS } from '../src/core/workspace_tabs.js';
import { stripTypeScriptTypes } from 'node:module';

// Execute the store actions in isolation. Only browser/Pinia bindings and
// audio/DB boundaries are substituted, including an in-memory localStorage.
const store = name => stripTypeScriptTypes(
  fs.readFileSync(new URL('../src/stores/' + name + '.ts', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '')
);
const appSource = store('app'), tabsSource = store('tabs');
const midi = (id) => ({ id, name: id.toUpperCase(), song: { tracks: [], totalSec: 90 }, meta: {} });
const audio = (id) => ({ id, name: id.toUpperCase(), kind: 'audio', __bytes: [1], meta: {} });
const idle = () => {};
function fixture(songs, storage = new Map()) {
  const bridge = {};
  const media = { play: async () => {}, pause: idle };
  const player = { stop: idle, play: idle, load: idle, setScale: idle, setMetronome: idle, setLoop: idle, bumpAhead: idle };
  let serial = 0;
  const env = {
    VOCAL_TABS, audioRecord, guideActions, bindLibraryMediaSession, activeVersion,
    cancelMidiJobs, playbackData, trimMidiViews, sourceIndex,
    readVersions: async () => null, forgetVersions: async () => {}, readyForMidi: async () => true,
    readMidiSource: async () => midi('parsed').song,
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    bridge, t: k => k, window: {}, Blob, Audio: class { constructor() { return media; } },
    URL: { createObjectURL: () => 'blob:' + ++serial, revokeObjectURL: idle },
    usePlaylistStore: () => ({ activePlaylistId: 'all', favorites: [], removeFromAllPlaylists: idle }),
    ensureAudio: () => ({ player }), ensureEngineHealthy: async () => ({ rebuilt: true }),
    ref: value => ({ value }), defineStore: (_, options) => options,watch:()=>idle,
    parseMidi: idle, buildSong: () => midi('parsed').song,
  };
  const raw = vm.runInNewContext(tabsSource + '\nuseTabsStore()', { ...env });
  const tabs = new Proxy(raw, { get: (obj, key) => typeof obj[key] === 'function' ? obj[key] : obj[key].value });
  env.useTabsStore = () => tabs;
  const {conf,bind} = vm.runInNewContext(appSource + '\n({conf:useAppStore,bind:bindAudioLibrary})', env);
  const app = { ...conf.state(), ...conf.actions, songs, toast: idle, ensureLibraryFiles: async () => {} };
  for (const [key, getter] of Object.entries(conf.getters)) {
    Object.defineProperty(app, key, { get: () => getter.call(app, app) });
  }
  env.window.__fufumidiAutoNext = () => app.handleTrackEnd();
  const pages = () => Array.from(tabs.tabs, t => t.id + (t.preview ? '*' : ''));
  return { app, tabs, pages, media, bridge, storage, env, bind };
}

test('queue navigation replaces one preview, manual selection and explicit playback retain it', async () => {
  const { app, tabs, pages } = fixture([midi('a'), midi('b'), audio('c')]);
  await app.selectSong('a');
  await app.skip(1);
  assert.deepEqual(pages(), ['a', 'b*']);
  await app.handleTrackEnd();
  assert.deepEqual(pages(), ['a', 'c*']);
  await app.skip(-1);
  assert.deepEqual(pages(), ['a', 'b*']);
  await app.selectSong('a', 'tab');
  await app.selectSong('b', 'tab');
  assert.equal(tabs.activeId, 'b');
  assert.deepEqual(pages(), ['a', 'b*']);
  await app.selectSong('b');
  assert.deepEqual(pages(), ['a', 'b']);
  tabs.close('b', true);
  await app.playSongById('b');
  assert.deepEqual(pages(), ['a', 'b']);
});

test('audio completion, repeat, shuffle, end of queue and stale audio callbacks preserve tab types', async () => {
  const { app, pages, media } = fixture([audio('a'), midi('b')]);
  await app.playSongById('a');
  const ended = media.onended;
  ended();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(pages(), ['a', 'b*']);
  app.playMode = 'repeatOne';
  await app.handleTrackEnd();
  assert.deepEqual(pages(), ['a', 'b*']);
  app.playMode = 'loopAll';
  ended();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.currentId, 'b');
  await app.handleTrackEnd();
  assert.deepEqual(pages(), ['a']);
  app.playMode = 'shuffle';
  await app.handleTrackEnd();
  assert.deepEqual(pages(), ['a', 'b*']);
  for (const mode of ['once', 'order']) {
    app.playMode = mode;
    await app.handleTrackEnd();
    assert.equal(app.currentId, 'b');
    assert.equal(app.playing, false);
  }
  app.songs = [];
  app.playMode = 'shuffle';
  await app.handleTrackEnd();
});

test('library audio updates the common clock while paused, never overwriting a different source or studio playback', async () => {
  const { app, media } = fixture([audio('a'), audio('b'), midi('c')]);
  const read = () => [app.totalSec, app.curSec, app.progress];
  await app.selectSong('a');
  Object.assign(media, { currentSrc: media.src, duration: Infinity, currentTime: 0 });
  media.ondurationchange();
  assert.deepEqual(read(), [0,0,0]);
  media.duration = 8;
  media.onloadedmetadata();
  assert.deepEqual(read(), [8,0,0]);
  media.currentTime = 2;
  media.onpause();
  assert.deepEqual(read(), [8,2,.25]);
  await app.selectSong('b');
  media.ontimeupdate(); // the previous source is still being discarded
  assert.deepEqual(read(), [0,0,0]);
  Object.assign(media, { currentSrc: media.src, duration: 20, currentTime: 10 });
  media.onseeked();
  assert.deepEqual(read(), [20,10,.5]);
  app.studioPlaying = true;
  media.currentTime = 17;
  media.ontimeupdate();
  assert.deepEqual(read(), [20,10,.5]);
  app.studioPlaying = false;
  await app.selectSong('c');
  media.ontimeupdate();
  assert.deepEqual(read(), [90,0,0]);
});

test('engine reload, view warmup and preload do not promote a preview or reopen closed tabs', async () => {
  const { app, tabs, pages } = fixture([midi('a'), midi('b')]);
  await app.playSongById('a', 'follow');
  app.setView('viz');
  app.preloadNext();
  await app.healEngineDuringPlay();
  assert.deepEqual(pages(), ['a*']);
  tabs.close('a', true);
  app.playing = false;
  await app.togglePlay();
  assert.deepEqual(pages(), []);
  await app.selectSong('a');
  assert.deepEqual(pages(), ['a']);
});

test('a late audio read, removed MIDI or closed tab cannot commit a stale selection', async () => {
  const { app, tabs, pages, bridge } = fixture([midi('a'), { ...audio('b'), __bytes: null, __dbBytes: true }, { id: 'c', __dbBytes: true, meta: {} }]);
  let finish;
  bridge.dbSongGet = () => new Promise(resolve => { finish = () => resolve({ bytes: [1] }); });
  const late = app.selectSong('b');
  await app.selectSong('a');
  finish();
  assert.equal(await late, undefined);
  assert.deepEqual(pages(), ['a']);
  tabs.follow('b', 'B');
  const closed = app.selectSong('b', 'tab');
  tabs.close('b');
  finish();
  assert.equal(await closed, undefined);
  const removed = app.selectSong('c');
  app.dropSongsLocal(['c']);
  finish();
  assert.equal(await removed, undefined);
  assert.equal(app.currentId, 'a');
  assert.deepEqual(pages(), ['a']);
});

test('startup prunes stale tabs, restores previews and respects explicitly closed tracks', async () => {
  const first = fixture([midi('a')]);
  first.tabs.open('deleted', 'Gone');
  await first.app.selectSong('a', 'follow');
  const second = fixture([midi('a')], first.storage);
  await second.app.restoreSongs();
  assert.deepEqual(second.pages(), ['a*']);
  second.tabs.close('a', true);
  const third = fixture([midi('a')], first.storage);
  await third.app.restoreSongs();
  assert.equal(third.app.currentId, 'a');
  assert.deepEqual(third.pages(), []);
});

test('late startup and deletion cannot replace a newer selection; sync removal also clears history', async () => {
  const { app, tabs, bridge, pages, storage } = fixture([midi('a'), midi('b'), midi('c')]);
  let finish;
  bridge.dbSongsList = () => new Promise(resolve => { finish = () => resolve([]); });
  const startup = app.restoreSongs();
  await app.selectSong('a');
  finish();
  await startup;
  assert.deepEqual(pages(), ['a']);
  const removal = app.removeSong('a');
  await app.selectSong('c');
  await removal;
  assert.deepEqual(pages(), ['c']);
  assert.equal(storage.get('fufumidi_active'), 'c');
  await app.removeSong('c');
  assert.deepEqual(pages(), ['b*']);
  tabs.close('b');
  app.dropSongsLocal(['b']);
  assert.equal(tabs.closed.length, 0);
});

test('import that finishes after a manual selection stays in the library without stealing focus', async () => {
  const { app, pages } = fixture([midi('a')]);
  let finish;
  app.writeMidiFile = () => new Promise(resolve => { finish = resolve; });
  const importing = app.importFiles([{ name: 'slow.mid', bytes: [1] }], 'all');
  await app.selectSong('a');
  finish('slow.mid');
  await importing;
  assert.equal(app.songs.length, 2);
  assert.equal(app.currentId, 'a');
  assert.deepEqual(pages(), ['a']);
});

test('foreground audio import creates a permanent tab; background import leaves it alone', async () => {
  const { app, pages } = fixture([]);
  await app.importFiles([{ name: 'first.wav', bytes: [1] }], 'all');
  const id = app.currentId;
  assert.ok(id);
  await app.importFiles([{ name: 'other.wav', bytes: [2] }], 'all', { background: true });
  assert.deepEqual(pages(), [id]);
});

test('failed audio decode does not count as playback, and an old rejection cannot stop the retry', async () => {
  const {app, media} = fixture([audio('a')]);
  await app.selectSong('a');
  let played = 0, warnings = 0;
  app.trackPlay = () => played++;
  app.toast = () => warnings++;
  media.play = async () => { throw new Error('decode'); };
  await app.togglePlay();
  assert.equal(app.playing, false);
  assert.equal(played, 0);
  assert.equal(warnings, 1);
  let reject;
  media.play = () => new Promise((_, fail) => { reject = fail; });
  const pending = app.togglePlay();
  await app.togglePlay();
  media.play = async () => {};
  await app.togglePlay();
  reject(new Error('old'));
  await pending;
  assert.equal(app.playing, true);
  assert.equal(played, 1);
  assert.equal(warnings, 1);
});

test('stop or pause cancels a pending switch before it can start a different local recording',async()=>{
  const {app,media,env}=fixture([audio('a'),audio('b')]);
  const starts=[];
  media.play=async()=>{starts.push(app.currentId);};
  await app.playSongById('a');
  for(const action of ['stopPlay','togglePlay']){
    const waiting=Promise.withResolvers();
    env.ensureEngineHealthy=()=>waiting.promise;
    const request=app.playSongById('b');
    await app[action]();
    waiting.resolve({rebuilt:false});
    await request;
    assert.equal(app.playing,false);
    assert.equal(app.currentId,'a');
    await app.togglePlay();
    assert.equal(app.playing,true);
  }
  assert.deepEqual(starts,['a','a','a']);
});

test('a late native range failure stops once; play reopens the verified source at its last position',async()=>{
  const item={...audio('a'),audio:{id:'a',path:'first.wav'}};
  const {app,media,env,bind}=fixture([item]);
  const starts=[],released=[],warnings=[];
  let count=0;
  bind({prepare:async id=>({url:'fufu-media://library/'+id+(++count)}),release:url=>released.push(url),
    selectQueueItem:idle,switched:idle,track:idle});
  env.ensureEngineHealthy=async()=>({rebuilt:false});
  media.load=()=>{media.error=null;media.currentSrc='';};
  media.play=async()=>{media.currentSrc=media.src;starts.push(media.src);};
  app.toast=msg=>warnings.push(msg);
  await app.playSongById('a');
  const failed=media.onerror;
  Object.assign(media,{duration:150,currentTime:17.125,error:{code:2}});
  failed();failed();
  assert.equal(app.playing,false);assert.equal(warnings.length,1);
  assert.equal(app.curSec,17.125);
  await app.togglePlay();
  assert.equal(app.playing,true);assert.equal(media.currentTime,17.125);
  assert.deepEqual(released,starts.slice(0,1));assert.notEqual(starts[0],starts[1]);
  media.error={code:3};failed();media.error=null;
  assert.equal(app.playing,true);assert.equal(warnings.length,1);
  await app.togglePlay();
  item.audio.path='restored.wav';
  await app.togglePlay();
  assert.equal(count,3);assert.equal(starts.length,3);
  assert.equal(media.currentTime,17.125);assert.equal(app.playing,true);
});

test('an offline successor does not leave the finished recording in a playing state',async()=>{
  const items=['a','b'].map(id=>({...audio(id),audio:{id,path:id+'.wav'}}));
  const {app,media,bind}=fixture(items);
  const opened=[];
  bind({prepare:async id=>{opened.push(id);if(id==='a')return {url:'fufu-media://library/a'};},
    release:idle,selectQueueItem:idle,switched:idle,track:idle,transport:()=>items,
    neighbor:()=>({id:'b',slot:'1:b'})});
  await app.playSongById('a');
  media.onended();media.onended();
  await new Promise(setImmediate);
  assert.deepEqual(opened,['a','b']);
  assert.equal(app.currentId,'a');assert.equal(app.playing,false);
});

test('a simultaneous wake check performs one recovery and cannot unpause a manually paused track',async()=>{
  const {app,media,env}=fixture([audio('a')]);
  let checks=0,starts=0;
  media.play=async()=>{starts++;};
  await app.playSongById('a');
  const waiting=Promise.withResolvers();
  env.ensureEngineHealthy=()=>{checks++;return waiting.promise;};
  const pending=Promise.all([app.healEngineDuringPlay(),app.healEngineDuringPlay()]);
  await app.togglePlay();
  waiting.resolve({rebuilt:true});await pending;
  assert.equal(checks,1);assert.equal(starts,1);
  assert.equal(app.playing,false);
});

test('an engine rebuild restores sub-30s positions before metadata without counting another listen',async()=>{
  const {app,media}=fixture([audio('a')]);
  let count=0;
  app.trackPlay=()=>count++;
  await app.playSongById('a');
  app.curSec=7.375;
  media.duration=NaN;
  const result=await app.healEngineDuringPlay();
  assert.equal(result.rebuilt,true);
  assert.equal(media.currentTime,7.375);
  assert.equal(app.playing,true);assert.equal(count,1);
  Object.assign(media,{currentSrc:media.src,duration:12});
  media.onloadedmetadata();
  assert.equal(app.curSec,7.375);
  assert.equal(app.progress,7.375/12);
});

test('pausing or switching during a background frame gap records the actual local media position',async()=>{
  const {app,media,storage}=fixture([audio('a'),audio('b')]);
  await app.playSongById('a');
  app.curSec=29.9;
  Object.assign(media,{currentSrc:media.src,duration:90,currentTime:30.25});
  await app.togglePlay(); // No DOM pause event or animation frame in this fixture.
  assert.equal(app.curSec,30.25);
  assert.equal(app.progress,30.25/90);
  assert.equal(JSON.parse(storage.get('fufumidi_resume')).a,30);
  await app.togglePlay();
  media.currentTime=49.75;
  await app.selectSong('b');
  assert.equal(JSON.parse(storage.get('fufumidi_resume')).a,49);
  assert.equal(app.curSec,0);
});

test('device recovery reads the last media position after a slow health check, without a MIDI restart',async()=>{
  const {app,media,env}=fixture([audio('a')]);
  const starts=[];
  env.ensureAudio().player.play=()=>starts.push('midi');
  media.play=async()=>starts.push('audio');
  await app.playSongById('a');
  Object.assign(media,{currentSrc:media.src,duration:120,currentTime:42.25});
  app.curSec=30;
  const wait=Promise.withResolvers();
  env.ensureEngineHealthy=()=>wait.promise;
  const recovery=app.healEngineDuringPlay();
  media.currentTime=43.875;
  wait.resolve({rebuilt:true});
  await recovery;
  assert.equal(media.currentTime,43.875);
  assert.equal(app.curSec,43.875);
  assert.deepEqual(starts,['audio','audio']);
});

test('a seek or stop while a replacement output is connecting wins over the recovery snapshot',async()=>{
  const {app,media,env}=fixture([audio('a')]);
  const engine={...env.ensureAudio(),ctx:{state:'running',sampleRate:48000}};
  let connected,waiting,starts=0;
  env.ensureAudio=()=>engine;
  env.navigator={};
  env.libraryPlayback=({ctx,media})=>({
    ctx,current:media,mount:idle,reset:idle,refresh:idle,pcm:()=>false,
    async apply(){if(waiting){waiting.resolve();await connected.promise;}},
  });
  media.play=async()=>{starts++;};
  await app.playSongById('a');
  for(const stop of [false,true]){
    Object.assign(media,{currentSrc:media.src,duration:120,currentTime:14.5});
    waiting=Promise.withResolvers();connected=Promise.withResolvers();
    const recovery=app.healEngineDuringPlay();
    await waiting.promise;
    if(stop)app.stopPlay();else app.seekSec(33.625);
    connected.resolve();
    await recovery;
    assert.equal(starts,2);
    assert.equal(app.playing,!stop);
    assert.equal(media.currentTime,stop?0:33.625);
  }
});
