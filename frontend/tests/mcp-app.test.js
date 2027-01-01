import test from 'node:test';
import assert from 'node:assert/strict';
import { reactive, shallowRef, toRaw } from 'vue';
import { readFileSync } from 'node:fs';
import { matchesPage, runAppTool } from '../src/core/mcp-app.js';
import { documentRevision, invalidateDocument } from '../src/core/mcp-revision.js';
import { readMcpSnapshot } from '../src/core/mcp-snapshot.js';
import { inTransition } from '../src/core/mcp-controls.js';

function fixture() {
  const songs = [
    {id:'m',name:'Practice',song:{totalSec:15,tracks:[]}},
    {id:'a',name:'Take',kind:'audio',duration:18},
    {id:'hidden',name:'D:/private/song.mid'},
  ];
  const app = {
    songs, currentId:'m', currentSong:songs[0], view:'music',
    tracks: [{mute:false,solo:false,vol:.6}], playing:false, curSec:0, totalSec:15, tempo:1, volume:.6,
    async selectSong(id) {
      this.currentId=id;
      this.currentSong=songs.find(s=>s.id===id);
      this.isAudio=this.currentSong.kind==='audio';
      return true;
    },
    setVolume(v) { this.volume=v; },
    setTempo(v) { this.tempo=v; },
    seekSec(v) { this.curSec=v; },
    togglePlay(){this.playing=!this.playing;},
    toggleTrackMute(i){ this.tracks[i].mute=!this.tracks[i].mute; },
    toggleTrackSolo(i){ this.tracks[i].solo=!this.tracks[i].solo; },
    setTrackVol(i,v){ this.tracks[i].vol=v; },
  };
  const tasks = { tasks: [{id:'task-a',kind:'download',title:'private',startedAt:8,cancelable:true,status:'running',progress:.1}],
    async cancel(id) { this.canceled=id; return {ok:true}; } };
  const router = {currentRoute:shallowRef({path:'/music',query:{tab:'play'}})};
  const signal = new AbortController();
  const call = (name,args={},clientId='one') => runAppTool(name,args,{app,tasks,router,clientId,signal:signal.signal});
  return {app,call,tasks,router,signal};
}

test('MIDI documents have isolated, stable revision tokens across reads and undo events',()=>{
  const a = reactive({tracks:[]});
  const b = reactive({tracks:[]});
  const read = song => readMcpSnapshot('project_summary',{},{app:{currentSong:{song}}}).revision;
  const r = read(a);
  assert.ok(Number.isSafeInteger(r));
  assert.equal(documentRevision(toRaw(a)),r);
  assert.notEqual(read(b),r);
  invalidateDocument(a);
  assert.notEqual(read(a),r);
  assert.deepEqual(Object.keys(a),['tracks']);
  a.studioRev = b.studioRev = 1;
  assert.notEqual(read(a),read(b));
  const rev = read(a);
  a.studioRev++;
  assert.notEqual(read(a),rev);
  assert.equal(documentRevision(null),null);
});

test('navigation waits for the real destination and the appropriate panel instead of an early view change',async()=>{
  const {app,call,router,signal} = fixture();
  app.setView = ()=>{app.view='views';};
  assert.equal(matchesPage({path:'/views',query:{tab:'edit',panel:'arrange'}},'edit'),false);
  assert.equal(matchesPage({path:'/views',query:{tab:'edit',panel:'lyrics'}},'lyrics'),true);
  assert.equal(matchesPage({path:'/music',query:{tab:'roll'}},'roll'),true);
  assert.equal(matchesPage({path:'/transcode',query:{tab:'score'}},'score'),false);
  assert.equal(matchesPage({path:'/transcode',query:{tab:'score'}},'recognize_score'),true);
  assert.equal(matchesPage({path:'/transcode',query:{tab:'convert'}},'render'),true);
  assert.equal(inTransition({querySelector:query=>query.includes('.view-leave-active')}),true);
  let finished=false;
  const action = call('app_navigate',{page:'edit'}).then(r=>{finished=true;return r;});
  await new Promise(r=>setTimeout(r,5));
  assert.equal(finished,false);
  router.currentRoute.value={path:'/views',query:{tab:'edit'}};
  assert.deepEqual(await action,{ok:true,page:'edit'});
  const pending = call('app_navigate',{page:'home'});
  await new Promise(r=>setTimeout(r,5));
  signal.abort();
  assert.equal((await pending).code,'canceled');
});

test('references belong to their client, expire on changes and cannot be replayed',async()=>{
  const {app,call} = fixture();
  const list = await call('app_library');
  assert.doesNotMatch(JSON.stringify(list),/private|song\.mid|hidden/);
  const {ref} = list.items[1];
  assert.equal((await call('app_load',{ref},'two')).code,'stale_reference');
  assert.equal((await call('app_load',{ref})).kind,'audio');
  assert.equal((await call('app_load',{ref})).code,'stale_reference');
  const next=(await call('app_library',{search:'practice'})).items[0];
  app.songs[0].name='different';
  assert.equal((await call('app_load',{ref:next.ref})).code,'stale_reference');
  assert.equal(app.currentId,'a');
  assert.equal((await call('app_mix_track',{trackIndex:0,mute:true})).code,'track_unavailable');
});

test('transport and mixer validate the whole operation, toggle idempotently, and respect a blocking dialog',async()=>{
  const {app,call} = fixture();
  await call('app_transport',{action:'play'});
  assert.equal((await call('app_transport',{action:'play'})).playing,true);
  assert.equal((await call('app_transport',{action:'pause'})).playing,false);
  assert.equal((await call('app_transport',{action:'seek',value:16})).ok,false);
  assert.equal((await call('app_transport',{action:'seek',value:10})).position,10);
  assert.equal((await call('app_transport',{action:'speed',value:1.25})).speed,1.25);
  assert.equal((await call('app_mix_track',{trackIndex:0,mute:true,volume:2})).ok,false);
  assert.equal(app.tracks[0].mute,false);
  const mix={trackIndex:0,mute:true,solo:false,volume:.43};
  await call('app_mix_track',mix);
  assert.deepEqual(await call('app_mix_track',mix),{ok:true,...mix});
  app.importPick={};
  assert.equal((await call('app_status')).needsUser,true);
  assert.equal((await call('app_transport',{action:'play'})).code,'user_interaction_required');
  assert.equal(app.playing,false);
});

test('task results omit titles and an outdated cancel request cannot reach a replacement task',async()=>{
  const {call,tasks}=fixture();
  const {items}=await call('app_running_tasks');
  assert.doesNotMatch(JSON.stringify(items),/task-a|private/);
  tasks.tasks[0].startedAt++;
  assert.equal((await call('app_cancel_task',{ref:items[0].ref})).code,'stale_reference');
  assert.equal(tasks.canceled,undefined);
  const next=(await call('app_running_tasks')).items[0];
  assert.equal((await call('app_cancel_task',{ref:next.ref})).requested,true);
  assert.equal(tasks.canceled,'task-a');
});

test('创作助手可导航到作曲模块并识别 ACE 任务',async()=>{
  assert.equal(matchesPage({path:'/transcode',query:{tab:'compose'}},'compose'),true);
  assert.equal(matchesPage({path:'/transcode',query:{tab:'transcribe'}},'compose'),false);
  const {app,call,router,signal} = fixture();
  router.currentRoute.value={path:'/transcode',query:{tab:'compose'}};
  app.view='transcode';
  const st=await call('app_status');
  assert.equal(st.tab,'compose');
  assert.equal(st.view,'transcode');
  // 导航到 compose 走 /transcode?tab=compose
  router.push = async (loc)=>{router.currentRoute.value=loc;};
  app.setView = (v)=>{app.view=v;};
  const nav=call('app_navigate',{page:'compose'});
  await new Promise(r=>setTimeout(r,10));
  assert.deepEqual(router.currentRoute.value,{path:'/transcode',query:{tab:'compose'}});
  signal.abort();
  await nav;
});

test('MCP 工具声明把 compose 列为可导航页面',()=>{
  const decl = JSON.parse(readFileSync(new URL('../../shared/mcp-app.json', import.meta.url), 'utf8'));
  const nav = decl.find(t => t.name === 'app_navigate');
  assert.ok(nav.inputSchema.properties.page.enum.includes('compose'));
});
