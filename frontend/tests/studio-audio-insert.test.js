import test from 'node:test';
import assert from 'node:assert/strict';
import { reactive,watch } from 'vue';
import { createStudio } from '../src/core/studio_project.js';
import { insertStudioAudio } from '../src/core/studio_audio_insert.js';

const wav={path:'D:/QA/click.wav',durationMs:780};
function demo(current=null,sec=0) {
  const singer=reactive({meta:{title:''},tracks:[],studio:null,bpm:90,
    addAudioTrack(path,fileName,durationMs){
      const id='t'+this.tracks.length;
      this.tracks.unshift({id,kind:'audio',audio:{path,fileName,durationMs}});
      return id;
    }});
  const app=reactive({currentSong:{song:current},curSec:sec,selectSong(){
    this.currentSong={song:singer.studio.song};this.curSec=0;
  },seekSec(at){this.curSec=at;}});
  watch(()=>singer.studio,()=>app.selectSong());
  return {app,singer};
}
test('no project creates a writable studio and one real audio track',async()=>{
  const {app,singer}=demo();
  const id=await insertStudioAudio(app,singer,wav);
  assert.equal(singer.studio.song,app.currentSong.song);
  assert.equal(singer.studio.savedRev,-1);
  assert.equal(singer.tracks.length,1);
  assert.deepEqual(singer.tracks[0],{id,kind:'audio',audioRole:'audio',audio:{...wav,fileName:'click.wav',startBeat:0}});
});
test('active MIDI becomes an independent studio, repeated insert retains playhead and every old track',async()=>{
  const source=createStudio('Test','Keys').song;
  const {app,singer}=demo(source,3.125);
  const before=JSON.stringify(source);
  await insertStudioAudio(app,singer,wav);
  const project=singer.studio,first=singer.tracks[0];
  assert.equal(app.curSec,3.125);
  assert.equal(first.audio.startBeat,6.25);
  assert.equal(source.tracks[0].uid,project.song.tracks[0].uid);
  assert.notEqual(project.song.studioId,source.studioId);
  assert.equal(JSON.stringify(source),before);
  app.curSec=6.5;
  await insertStudioAudio(app,singer,{...wav,fileName:'second.wav'});
  assert.equal(app.curSec,6.5);
  assert.equal(singer.studio,project);
  assert.equal(singer.tracks[1],first);
  assert.equal(singer.tracks[0].audio.startBeat,13);
});
test('standalone singing project retains its own tempo, meter and voices',async()=>{
  const {app,singer}=demo();
  singer.tracks.push({kind:'vocal',id:'original',notes:[{startBeat:1}]});
  singer.sigMap=[{beat:0,num:3,den:4}];
  singer.tempoMap=[{beat:0,bpm:90},{beat:4,bpm:120}];
  singer.meta.title='Demo';
  await insertStudioAudio(app,singer,wav);
  assert.equal(singer.tracks[1].id,'original');
  assert.equal(singer.meta.title,'Demo');
  assert.equal(singer.studio.song.sigMap[0].num,3);
  assert.equal(singer.studio.song.tempoMap[1].tick,1920);
  assert.equal(singer.studio.song.tempoMap[1].us,500000);
});
test('reject stale or empty results before changing the active project',async()=>{
  const {app,singer}=demo();
  for(const bad of [{path:''},{durationMs:NaN},{durationMs:0}]){
    await assert.rejects(insertStudioAudio(app,singer,{...wav,...bad}),/INVALID_AUDIO/);
  }
  singer.busy=true;
  await assert.rejects(insertStudioAudio(app,singer,wav),/STUDIO_BUSY/);
  assert.equal(singer.studio,null);
  assert.equal(singer.tracks.length,0);
});
