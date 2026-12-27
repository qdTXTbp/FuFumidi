import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
import { compile, computed, createSSRApp, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { getLang, setLang } from '../src/core/i18n.js';
import { gmDisplayName } from '../src/core/gmInstruments.js';
import { applyMacroScript } from '../src/core/macro.js';
import { rememberEdit, reflectEdit, runStudioEdit, studioHistory } from '../src/core/studio_history.js';
import { previewNoteBatch, sameBatch } from '../src/core/note_batch.js';
import { lyricOnsets, parseTimedLyrics, placePlainLyrics, planLyrics, rewriteLyrics } from '../src/core/lyric_timing.js';
import { analyzeSong } from '../src/core/analysis.js';
import { measureMap, practiceRange } from '../src/core/measure_map.js';
import { ORCHESTRA, splitParts, orchestratedTracks } from '../src/core/orchestration.js';
import { parseMidi, encodeMidi, buildSong } from '../src/core/midi.js';
import { parseAppearance, snapshotAppearance, applyAppearance, PRESETS, activeTrackColors } from '../src/core/appearance_profiles.js';

const {parse, babelParse} = createRequire(import.meta.url)('vue/compiler-sfc');
const note = (start,midi,vel=75) => ({start,end:start+120,midi,vel});
const box = value => ({value});
const noop = () => {};

// Execute the Vue handlers with synthetic tracks. Keep their actual history,
// batch, selection and timing code; only replace the DOM, audio and file bridge.
function handlers(file, declarations, env, expose) {
  const filename = new URL('../src/'+file+'.vue', import.meta.url);
  const {descriptor} = parse(readFileSync(filename, 'utf8'));
  const source = descriptor.scriptSetup.content;
  const body = babelParse(source,{sourceType:'module'}).program.body;
  const scope = body.filter(n => declarations.includes(n.id?.name || n.declarations?.[0].id.name));
  assert.equal(scope.length, declarations.length, file);
  const functions = scope.map(n => source.slice(n.start,n.end)).join('\n');
  return compileFunction(functions+'\nreturn {'+expose+'};',Object.keys(env))(...Object.values(env));
}

test('custom macros apply every step to selected notes only, even after cleaning a selected note', () => {
  const a=note(18,60), b=note(22,62,0), c=note(271,67), d=note(88,70,0);
  const song={tpb:480,tracks:[{notes:[a,b]},{notes:[c,d]}]};
  const other=structuredClone(song.tracks[1]);
  applyMacroScript(song,'clean; transpose 12; quantize 8; vel_inc 10; vel_dec 5; vel_fix 30; normalize',{selection:[a,b]});
  assert.deepEqual(song.tracks[0].notes,[note(0,72,80)]);
  assert.deepEqual(song.tracks[1],other);
  assert.equal(b.midi,62);
  assert.equal(applyMacroScript(song,'transpose 4',{selection:[]}).changed,0);
});

test('one real editor undo restores a multi-track selection and redo preserves the other notes', () => {
  const a=note(17,60), b=note(122,64), c=note(470,71);
  const s={studioId:'batch-history',tpb:480,tracks:[{notes:[a,b]},{notes:[c]}]};
  const before=structuredClone(s.tracks);
  const selection=new Set([a,c]);
  const canvas=handlers('components/EditorCanvas',[
    'undoStack','redoStack','HISTORY_LIMIT','HISTORY_BUDGET_BYTES','HISTORY_HUGE_BYTES','HISTORY_HUGE_KEEP',
    'HISTORY_MIN_KEEP','historySeq','tempoSnap','tempoRestore','cloneMeasured','snapshotMeta','makeAllSnapshot',
    'pushSnapshot','trimHistoryStack','restoreHistory','undo','redo','pushStateForTrack','selRef',
  ],{rememberEdit,reflectEdit,song:()=>s,isMultiEdit:()=>true,selection,previewBase:null,afterEdit:noop,nextTick:noop,ccDrawLane:noop},
  'undo,redo,undoStack,pushStateForTrack,selRef');
  canvas.notifyExternalEdit = noop;
  const editor=handlers('views/ViewEdit',['buildBatch','batch','commitBatch'],{
    computed,song:box(s),editor:box(canvas),trackIndex:box(0),patternVersion:box(0),
    sqOpen:box(true),logicOpen:box(false),sqTarget:box('sel'),sqGrid:box(8),sqStrength:box(100),sqGroove:box('straight'),
    previewNoteBatch,sameBatch,t:x=>x,toast:noop,
  },'batch,commitBatch');
  assert.equal(editor.batch.value.length,2);
  assert.deepEqual(s.tracks,before);
  editor.commitBatch();
  assert.equal(canvas.undoStack.length,1);
  assert.deepEqual(s.tracks[0].notes,[note(0,60),note(122,64)]);
  assert.deepEqual(s.tracks[1].notes,[note(480,71)]);
  const after=structuredClone(s.tracks);
  canvas.undo();
  assert.deepEqual(s.tracks,before);
  canvas.redo();
  assert.deepEqual(s.tracks,after);
  assert.deepEqual(studioHistory(s).undo.map(entry=>entry.kind),['midi']);
  assert.equal(runStudioEdit(s,'undo'),true);
  assert.deepEqual(s.tracks,before);
  assert.equal(runStudioEdit(s,'redo'),true);
  assert.deepEqual(s.tracks,after);
});

test('two lines align four syllables once each, with no drift after tempo change and LRC/MIDI round trips', () => {
  const {fmtTickTime}=handlers('components/editor/LyricsLane',['fmtTickTime'],{},'fmtTickTime');
  const ticks=[7,487,973,1455];
  const track={notes:[...ticks.map(at=>note(at,60)),note(7,67)],events:[{tick:960,type:'tempo',us:333333}]};
  const song=buildSong({ticksPerBeat:1920,tracks:[track]});
  const onsets=lyricOnsets(track);
  const lyrics=placePlainLyrics(['春风','十里'],onsets);
  assert.equal(placePlainLyrics(['a','b'],[1]),null);
  track.events.push(...lyrics);
  const aligned=planLyrics(song,track,onsets,'align');
  assert.deepEqual(aligned.skipped,[]);
  const undo=rewriteLyrics(track,aligned.changes);
  const check=events=>assert.deepEqual(events.filter(x=>x.type==='lyric').map(x=>[x.tick,x.text]),ticks.map((at,i)=>[at,'春风十里'[i]]));
  check(track.events);
  check(parseMidi(encodeMidi([track],{division:song.tpb})).tracks[0].events);
  let events=track.events;
  for(let i=0;i<3;i++) {
    const lrc=events.filter(e=>e.type==='lyric').map(e=>'['+fmtTickTime(e.tick,song)+']'+e.text).join('\n');
    const imported={events:parseTimedLyrics(lrc,song)};
    const plan=planLyrics(song,imported,onsets,'align');
    assert.deepEqual(plan.skipped,[]);
    rewriteLyrics(imported,plan.changes);
    events=imported.events;
    check(events);
  }
  assert.equal(undo(),true);
  assert.deepEqual(track.events.filter(x=>x.type==='lyric'),lyrics);
});

test('analysis density hit starts a paused loop across a meter change, never pauses active playback', () => {
  const song=buildSong({ticksPerBeat:480,tracks:[{notes:[note(0,45),note(1920,72),note(2030,60),note(3600,75)],
    events:[{tick:1920,type:'sig',num:3,den:4},{tick:1920,type:'tempo',us:400000}]}]});
  const counts=analyzeSong(song).dens;
  const app={
    playing:false,seekSec(sec){this.at=sec;},setPracticeLoop(a,b){this.practice=practiceRange(song,a,b);return !!this.practice;},
    togglePlay(){this.playing=!this.playing;},
  };
  const ui=handlers('views/ViewAnalyze',['chooseDensity','inspect','openRange'],{
    currentSong:box({song}),meters:box(measureMap(song)),range:box(null),app,t:x=>x,
    densityWindow:box({start:1,counts:counts.slice(1)}),
  },'chooseDensity,openRange');
  ui.chooseDensity({clientX:42,currentTarget:{getBoundingClientRect:()=>({left:20,width:212})}});
  assert.equal(app.at,2);
  ui.openRange(false);
  assert.deepEqual(app.practice,{start:1920,end:3360});
  assert.equal(app.playing,true);
  ui.openRange(false);
  assert.equal(app.playing,true);
});

test('both split selectors show a name beside every GM number in each interface language', async t => {
  const lang=getLang();
  t.after(()=>setLang(lang));
  const file=new URL('../src/components/ArrangeVoices.vue',import.meta.url);
  const render=compile(parse(readFileSync(file,'utf8')).descriptor.template.content);
  const programs=[42,40];
  const plan=splitParts({tracks:[{notes:[note(0,42),note(0,74)]}]},0,60,programs);
  const setup=()=>({ORCHESTRA,gmDisplayName,programs,plan,source:0,tracks:[],divide:60,
    app:{},saving:false,audition:-1,save:noop,t:x=>x,noteName:String});
  for(const language of ['zh','zh-Hant','en','ja']){
    setLang(language);
    const html=await renderToString(createSSRApp({render,setup}));
    for(const [gm] of ORCHESTRA){
      const label=gmDisplayName(gm);
      assert.ok(label && label!==String(gm));
      assert.equal(html.split('>'+ (gm+1)+' · '+label+'</option>').length-1,2,language+' '+label);
    }
  }
});

test('split export reserves implicit automation channels, keeps untouched tracks and ignores a second click', async () => {
  const source={name:'Source',ch:0,program:12,notes:[note(0,40),note(480,77)],
    events:[{type:'polytouch',tick:20,note:40,val:50},{type:'lyric',tick:0,text:'字'}],ccs:[{tick:0,cc:64,cv:127}]};
  const song={tpb:480,tracks:[source,{name:'Bend',ch:0,notes:[],events:[{tick:0,type:'bend',val:8192}]},
    {name:'Drums',ch:9,program:0,isDrum:true,notes:[note(0,36)],events:[]}]};
  const original=structuredClone(song);
  const plan=splitParts(song,0,60,[42,40]);
  const outputs=[];
  const sink=async data=>{outputs.push(data);return {ok:true};};
  const ui=handlers('components/ArrangeVoices',['saving','save'],{
    ref,song:box(song),source:box(0),plan:box(plan),app:{currentSong:{name:'Session'}},
    window:{fuBridge:{saveBinary:sink}},orchestratedTracks,encodeMidi,
  },'save');
  await Promise.all([ui.save(),ui.save()]);
  assert.equal(outputs.length,1);
  assert.equal(outputs[0].name,'Session-parts.mid');
  const tracks=parseMidi(outputs[0].data).tracks;
  assert.deepEqual(tracks.map(t=>t.ch),[1,2,0,9]);
  assert.deepEqual(tracks.slice(0,2).map(t=>t.program),[42,40]);
  assert.deepEqual(tracks.map(t=>t.notes.map(n=>n.midi)),[[40],[77],[],[36]]);
  assert.equal(tracks.flatMap(t=>t.events).filter(e=>e.type==='lyric').length,1);
  assert.deepEqual(song,original);
});

test('legacy appearance, high contrast, palette, density and motion survive bad or late preset imports', async t => {
  const saved=new Map([['fufumidi_theme','rose'],['fufumidi_density','compact'],['fufumidi_font','large']]);
  const styles=new Map(), classes=new Set();
  const root={
    style:{setProperty:(k,v)=>styles.set(k,v),removeProperty:k=>styles.delete(k)},dataset:{},
    classList:{contains:k=>classes.has(k),toggle:(k,on)=>on?classes.add(k):classes.delete(k)},
  };
  const body={style:{},dataset:{}};
  const globals={
    localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},
    window:{dispatchEvent:noop},document:{documentElement:root,body},
  };
  for (const [key,value] of Object.entries(globals)) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(previous) Object.defineProperty(globalThis,key,previous); else delete globalThis[key];});
  }
  const legacy=snapshotAppearance();
  assert.deepEqual([legacy.theme,legacy.density,legacy.size,legacy.font],['rose','compact','large','default']);
  const accessible={...PRESETS.standard,...PRESETS.accessible};
  applyAppearance(accessible);
  assert.deepEqual(activeTrackColors(),accessible.colors);
  assert.equal(activeTrackColors().length,8);
  assert.equal(body.style.fontSize,'17px');
  assert.equal(body.dataset.density,'relaxed');
  assert.equal(classes.has('reduce-motion'),true);
  const before=new Map(saved);
  for (const bad of [{font:['system']},{size:['large']},{colors:['red']},{path:'unexpected'}]) {
    assert.throws(()=>applyAppearance(JSON.stringify({...accessible,...bad})),/invalid profile/);
    assert.deepEqual(saved,before);
  }
  const ui=handlers('components/AppearanceProfiles',['draft','importId','load'],{
    ref,snapshotAppearance,parseAppearance,app:{toast:noop},t:x=>x,
  },'load,draft');
  const event=text=>({target:{files:[{size:240,text}]}});
  let finish;
  const earlier=ui.load(event(()=>new Promise(resolve=>{finish=resolve;})));
  await ui.load(event(async()=>JSON.stringify(legacy)));
  finish(JSON.stringify(accessible));
  await earlier;
  assert.equal(ui.draft.value.theme,'rose');
  assert.deepEqual(saved,before);
  applyAppearance(legacy);
  assert.equal(snapshotAppearance().theme,'rose');
  assert.deepEqual(activeTrackColors(),[]);
});
