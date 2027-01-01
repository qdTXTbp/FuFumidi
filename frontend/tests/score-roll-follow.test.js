// Run the actual view handlers with a synthetic player, no Electron or audio output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { noteWindow } from '../src/core/note_window.js';
import * as ranges from '../src/core/workbench_range.js';
import * as meter from '../src/core/measure_map.js';
import * as roll from '../src/core/roll_preview.js';
import {rollSource} from '../src/core/roll-source.js';
import * as scoreGestures from '../src/core/score-gestures.js';

const text = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const noop = () => {};
import {compileManual} from '../src/core/score-manual.js';

function setup(view, app, exposed) {
  const watchers = [];
  const scope = {
    ...scoreGestures, libraryAudioElement: () => app.media || null,
    useLinked: () => app.linked || {choice:{value:{}},clock:{value:null}},
    ...roll, rollSource, ...meter, ...ranges, trackColorOf: (tr,i,opts) => tr.color || opts.seed + i, noteWindow, useAppStore: () => app,
    ref: value => ({value}), computed: getter => ({get value() { return (getter.get || getter)(); }}),
    watch: (source, fn) => watchers.push({source, fn}), defineProps: noop, useUpdateGuard: noop,
    onActivated: noop, onDeactivated: noop, onMounted: noop, onBeforeUnmount: noop,
    nextTick: fn => queueMicrotask(fn), cancelAnimationFrame: noop, requestAnimationFrame: () => 1,
    reactive: x => x, t: x => x, clamp: (v, lo, hi) => Math.max(lo, Math.min(v, hi)),
  };
  const script = text(view).split('<script setup>')[1].split('</script>')[0]
    .replace(/^import [^;]*;/gm, '');
  const controls = compileFunction(script + '\nreturn {' + exposed + '}', Object.keys(scope))(...Object.values(scope));
  controls.changed = ref => {
    for (const {source,fn} of watchers) if ([].concat(source).includes(ref)) fn(ref.value);
  };
  return controls;
}

function song() {
  return {
    tpb:480, sigMap:[{tick:1920,num:6,den:8}], playbackTailStart:6240, totalTicks:6720, totalSec:7,
    baseSec: tick => tick / 960, secToTick: sec => sec * 960,
    tracks:[
      {notes:[{start:0,end:960,midi:60},{start:0,end:480,midi:67}]},
      {notes:[{start:480,end:1440,midi:72}]},
    ],
  };
}
function score() {
  const app = {currentSong:{song:song()}, curSec:0, seekSec(sec) { this.curSec = sec; }};
  const ui = setup('views/ViewScore.vue', app,
    'app,song,shared,selectBar,loopSelection,mode,opts,follow,paged,page,pageCount,scrollEl,scoreEl,splitOpen,splitContent,openScoreSplit,previewOpen,goToBar,currentBar,tickFollow,scorePageSvgs,onScoreClick,' +
    'bind(bars,notes=[]){measureFlow=bars;tune=noteWindow(notes);},get highlights(){return [...playingSet].map(n=>n.id).sort();}');
  ui.scrollEl.value = {isConnected:true,scrollTop:0,scrollTo:noop,
    getBoundingClientRect: () => ({top:0,bottom:200,height:200})};
  return ui;
}

test('score menus skip disabled actions and only return focus on an explicit dismissal',async()=>{
  const ui=setup('views/ViewScore.vue',{currentSong:{song:song()}},
    'optionsButton,exportButton,openPanel,dismissScore,outsideScoreMenu,showOpts,showExport,exporting');
  const seen=[];
  const control=id=>({focus:()=>seen.push(id),scrollIntoView:noop,isConnected:true});
  const wrap={
    contains:t=>t===inside,
    isConnected:true,
    querySelectorAll:selector=>{
      assert.ok(selector.includes(':enabled'));
      return [control('first'),control('last')];
    },
  };
  const inside=control('inside');
  const options=ui.optionsButton.value={...control('options'),parentElement:wrap};
  const trigger=ui.exportButton.value={...control('export'),parentElement:wrap};
  const event={type:'keydown',key:'ArrowUp',currentTarget:trigger,preventDefault:noop,stopPropagation:noop};
  ui.openPanel(event,'export');await Promise.resolve();
  assert.deepEqual(seen,['last']);
  ui.outsideScoreMenu({target:inside});
  ui.dismissScore({...event,isComposing:true});assert.equal(ui.showExport.value,true);
  ui.dismissScore(event);assert.equal(ui.showExport.value,false);
  assert.deepEqual(seen,['last','export']);
  ui.openPanel({...event,currentTarget:options,key:'ArrowDown'},'display');await Promise.resolve();
  assert.equal(ui.showOpts.value,true);
  ui.outsideScoreMenu({target:control('other')});
  assert.equal(ui.showOpts.value,false);
  assert.deepEqual(seen,['last','export','first']);
  ui.exporting.value=true;
  ui.openPanel(event,'export');assert.equal(ui.showExport.value,false);
});

test('score export focus follows the cancel button and respects manual focus changes',async()=>{
  const ui=setup('views/ViewScore.vue',{currentSong:{song:song()}},'exportButton,exportCancel,exporting');
  const doc={body:{}};
  const button=(isExport=false)=>({isConnected:true,ownerDocument:doc,
    hasAttribute:key=>isExport&&key==='data-score-export',focus(){doc.activeElement=this;}});
  const trigger=ui.exportButton.value=button(true), cancel=ui.exportCancel.value=button();
  async function setExporting(value){
    ui.exporting.value=value;
    ui.changed(ui.exporting);
    trigger.disabled=value;
    await Promise.resolve();
  }
  trigger.focus();await setExporting(true);assert.equal(doc.activeElement,cancel);
  await setExporting(false);assert.equal(doc.activeElement,trigger);
  await setExporting(true);const other=button();other.focus();
  await setExporting(false);assert.equal(doc.activeElement,other);
});

test('score preview shortcuts stay within the current book and leave modifier keys alone',()=>{
  const ui=setup('views/ViewScore.vue',{currentSong:{song:song()}},'previewOpen,previewPages,previewIdx,pageKey,dismissScore');
  ui.previewOpen.value=true;ui.previewPages.value=['a','b','c'];
  const send=(key,modifiers={})=>ui.pageKey({key,preventDefault:noop,stopPropagation:noop,...modifiers});
  send('ArrowLeft');assert.equal(ui.previewIdx.value,0);
  send('End',{ctrlKey:true});assert.equal(ui.previewIdx.value,0);
  send('ArrowRight');assert.equal(ui.previewIdx.value,1);
  send('End');send('PageDown');assert.equal(ui.previewIdx.value,2);
  send('Home');assert.equal(ui.previewIdx.value,0);
  ui.dismissScore({preventDefault:noop,stopPropagation:noop});
  assert.equal(ui.previewOpen.value,false);
});

test('rest-only pages follow bar jumps in both directions and respect manual paging', () => {
  const ui = score();
  const line = () => ({getBoundingClientRect: () => ({top:10,bottom:20,height:10})});
  ui.bind([0,1,1,2].map(page => ({line:line(),page})));
  ui.pageCount.value = 3;
  ui.paged.value = true;
  ui.goToBar(4);
  assert.equal(ui.page.value, 2);
  ui.goToBar(2);
  assert.equal(ui.page.value, 1);
  assert.equal(ui.currentBar.value.den, 8);
  ui.app.curSec -= 1e-13;
  assert.equal(ui.currentBar.value.index, 1);
  ui.follow.value = false;
  ui.app.curSec = 0;
  ui.tickFollow();
  assert.equal(ui.page.value, 1);
  ui.goToBar(1);
  assert.equal(ui.page.value, 0);
});

test('changing songs closes split and preview, invalidating previous pages before the next frame', () => {
  const ui = score();
  ui.bind([]);
  ui.scoreEl.value = {querySelectorAll:assert.fail};
  ui.scrollEl.value.isConnected = false;
  ui.previewOpen.value = ui.splitOpen.value = true;
  ui.pageCount.value = 3;
  ui.app.currentSong = {song:song()};
  ui.changed(ui.song);
  assert.equal(ui.splitOpen.value, false);
  assert.equal(ui.previewOpen.value, false);
  assert.equal(ui.pageCount.value, 0);
  assert.deepEqual(ui.scorePageSvgs(), []);
});

test('numbered notation keeps chords, overlapping voices and rests distinct across tracks', () => {
  const ui = score();
  ui.mode.value = 'jianpu';
  ui.opts.multi = true;
  ui.follow.value = false;
  const model=compileManual(ui.song.value,{manual:'jianpu',multi:true});
  const options={pageWidth:1500,scale:60};
  const {svg,map}=model.render(0,model.paginate(options,false),options);
  const ids=['a','b','c'];
  const notes=[...map].map(([id,n])=>{
    assert.ok(svg.includes('id="'+id+'"'));
    const index=n.track===1?2:n.midi===60?0:1;
    return {start:n.sourceTick,end:n.sourceEnd,node:{id:ids[index],classList:{add:noop,remove:noop}}};
  });
  assert.equal(notes.length,3);
  ui.bind([],notes);
  ui.tickFollow();
  assert.deepEqual(ui.highlights, ['a','b']);
  ui.onScoreClick({target:{closest:() => ({dataset:{tick:'480'}})}});
  assert.equal(ui.app.curSec,.5);
  assert.deepEqual(ui.highlights,['a','c']);
  ui.app.curSec = 1.5;
  ui.tickFollow();
  assert.deepEqual(ui.highlights,[]);
});

test('roll end snap excludes the extra release beat, including reverse drags', () => {
  const s = song(), map = meter.scoreMeasureMap(s);
  assert.deepEqual(roll.barSelection(s,map,6720,4700),{start:3360,end:6240});
  assert.equal(roll.barSelection(s,map,6240,6720),null);
  assert.deepEqual(meter.practiceRange(s,4700,6720),{start:4700,end:6720});
});

test('snap toggles recalculate a completed drag without rounding away the original endpoints', () => {
  const app = {currentSong:{song:song()}, toast:assert.fail};
  const ui = setup('components/viz/RollPreview.vue',app,
    'songDoc,selection,refreshSelection,toggleSnap,select(a,b){rawSelection={a,b};refreshSelection();}');
  ui.select(3300,1870);
  assert.deepEqual(ui.selection.value,{start:1870,end:3300});
  ui.toggleSnap();
  assert.deepEqual(ui.selection.value,{start:0,end:3360});
  ui.toggleSnap();
  assert.deepEqual(ui.selection.value,{start:1870,end:3300});
  app.currentSong = {song:song()};
  ui.changed(ui.songDoc);
  ui.toggleSnap();
  assert.equal(ui.selection.value,null);
});

test('split note uses the app seek path and cannot move a replacement song', async () => {
  const ui = score();
  let click;
  const note = {
    style:{}, getAttribute:() => '1920', addEventListener(_,fn) { click = fn; },
  };
  ui.app.toast = noop;
  ui.scoreEl.value = {style:{},innerHTML:'',children:[]};
  ui.splitContent.value = {querySelectorAll: () => [note]};
  ui.bind([]);
  ui.openScoreSplit();
  await Promise.resolve();
  click();
  assert.equal(ui.app.curSec,2);
  assert.equal(ui.splitOpen.value,false);
  ui.openScoreSplit();
  await Promise.resolve();
  ui.scrollEl.value.isConnected = false;
  ui.app.currentSong = {song:song()};
  ui.app.curSec = 0;
  ui.changed(ui.song);
  click();
  assert.equal(ui.app.curSec,0);
});

test('disabling snap on a sub-minimum drag preserves a usable selection', () => {
  let warnings = 0;
  const app = {currentSong:{song:song()}, toast() { warnings++; }};
  const ui = setup('components/viz/RollPreview.vue',app,
    'snap,selection,toggleSnap,select(a,b){rawSelection={a,b};refreshSelection();}');
  ui.toggleSnap();
  ui.select(1900,1930);
  ui.toggleSnap();
  assert.equal(warnings,1);
  assert.equal(ui.snap.value,true);
  assert.deepEqual(ui.selection.value,{start:0,end:3360});
});

test('roll selection survives page transitions, score replaces it by a variable-meter bar, loop consumes it', () => {
  const ui = score(), app = ui.app;
  const rollView = () => setup('components/viz/RollPreview.vue',app,
    'selection,commitSelection,toggleSnap,select(a,b){rawSelection={a,b};refreshSelection();}');
  const first = rollView();
  first.select(3300,1870);
  assert.equal(ui.shared.value,null);
  first.commitSelection();
  assert.equal(ui.shared.value.from,1870);
  const second = rollView();
  assert.deepEqual(second.selection.value,{start:1870,end:3300});
  app.curSec=2;
  ui.selectBar();
  second.toggleSnap();
  assert.deepEqual(first.selection.value,{start:1920,end:3360});
  const old=app.currentSong;
  app.currentSong={song:song()};
  assert.equal(first.selection.value,null);
  app.currentSong=old;
  app.setPracticeLoop = (start,end) => { assert.deepEqual([start,end],[1920,3360]); return true; };
  ui.loopSelection();
  assert.equal(first.selection.value,null);
});

test('unnamed MIDI uses the library title as palette seed across roll and score, with explicit track colors taking precedence', () => {
  const app = { currentSong: { name:'untitled.mid', song:song() } };
  app.currentSong.song.tracks[1].color='#22c55e';
  const a=setup('components/viz/RollPreview.vue',app,'colors');
  const b=setup('views/ViewScore.vue',app,'scoreColors');
  assert.deepEqual(a.colors.value,['untitled.mid0','#22c55e']);
  assert.deepEqual(b.scoreColors.value,a.colors.value);
});

test('linked score bar jumps seek the recording, never the inactive MIDI player',()=>{
  const model=song();
  const map={midiToAudio:x=>x<6?x*1.06+.25:null,audioToMidi:x=>(x-.25)/1.06};
  const app={isAudio:true,currentSong:{kind:'audio'},curSec:.25,seekSec(v){this.curSec=v},toast:noop,
    linked:{choice:{value:{midi:{name:'Practice'}}},clock:{value:{map,song:model}}}};
  const ui=setup('views/ViewScore.vue',app,'goToBar,seekScore,song,currentSong');
  assert.equal(ui.song.value,model);
  assert.equal(ui.currentSong.value.name,'Practice');
  ui.goToBar(2);
  assert.equal(app.curSec,2.37);
  ui.seekScore(7);
  assert.equal(app.curSec,2.37);
});

test('linked practice loops use current media time and never start MIDI or redirect another source',()=>{
  const model=song(),record={audioId:'original'},calls=[];
  const map={midiToAudio:x=>x<=6?x+.4:null,audioToMidi:x=>x-.4};
  const app={isAudio:true,currentId:'original',curSec:.4,playing:true,currentSong:{kind:'audio'},toast:noop,
    media:{currentTime:.4,paused:false,seeking:false},
    seekSec(x){this.curSec=x;this.media.currentTime=x;calls.push(x);},
    setPracticeLoop:assert.fail,clearPracticeLoop:assert.fail,
    linked:{choice:{value:{midi:{name:'Practice'}}},clock:{value:{song:model,record,map}}}};
  const ui=setup('views/ViewScore.vue',app,'startLoop,clearLoop,audioLoop,followAudioLoop,commitRange,scoreRange');
  assert.equal(ui.startLoop(0,90),false);
  assert.equal(ui.startLoop(0,6720),false);
  assert.equal(ui.startLoop(0,1920),true);
  app.media.currentTime=2.5;
  app.media.seeking=true;
  ui.followAudioLoop();
  assert.deepEqual(calls,[.4]);
  app.media.seeking=false;
  ui.followAudioLoop();
  assert.deepEqual(calls,[.4,.4]);
  ui.commitRange({from:1920,to:3360},true);
  assert.equal(calls.at(-1),2.4);
  app.currentId='elsewhere';app.media.currentTime=5;
  ui.followAudioLoop();
  assert.equal(calls.length,3);
  ui.clearLoop();
  assert.equal(ui.scoreRange.value,null);
});
