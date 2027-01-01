import test from 'node:test';
import assert from 'node:assert/strict';
import {stressFile} from '../../scripts/midi-load-bench.mjs';
import {parsePacket,decodePacket} from '../src/core/midi-buffers.js';
import {restoreSongClock} from '../src/core/midi.js';
import {pageAt,scenePages,pagedStage,segmentable} from '../src/core/viz/stage-pages.js';
import {stageTimeline} from '../src/core/viz/scenes/timeline.js';
globalThis.document={createElement:()=>({getContext:() => ({
  createRadialGradient:()=>({addColorStop(){}}),fillRect(){},
})})};
const {trailEvents,stagePrefs}=await import('../src/core/viz/stage.js');
delete globalThis.document;

test('large score page boundaries preserve source, stable lane, time, sustain and color',async()=>{
  const bytes=stressFile(30000,16,5);
  const p=parsePacket(bytes);
  const {song}=await decodePacket(p.data);
  assert.ok(segmentable(song));
  const page=scenePages(song);
  const pick=(events,t)=>events.filter(e=>Math.abs(e.start-t)<.16);
  const options=stagePrefs({aVoices:true});
  for(const scene of ['court','trail','classic']){
    const all=stageTimeline(song,scene,options);
    for(const t of [12,96,205,12]){
      for(const id of [pageAt(t),pageAt(t)-1]){
        const input=restoreSongClock(structuredClone(page(id)));
        assert.equal(segmentable(input),false);
        const sub=stageTimeline(input,scene,options);
        assert.ok(sub.events.length<all.events.length/5);
        assert.deepEqual(pick(sub.events,t),pick(all.events,t));
        assert.equal(sub.duration,all.duration);
        assert.deepEqual(sub.lanes.map(l=>l.center),all.lanes.map(l=>l.center));
      }
    }
  }
  const subset=restoreSongClock(page(4));
  const mapped=pick(trailEvents(subset,options).events,53);
  const original=pick(trailEvents(song,options).events,53);
  assert.deepEqual(mapped,original);
});

test('pages never omit a held note and release old renderers on seeks',()=>{
  const song={tpb:96,baseSec:t=>t/100,secToTick:s=>s*100,tracks:[{notes:[
    {start:0,end:40000,midi:49,vel:78},{start:33500,end:33580,midi:50,vel:100}
  ]}]};
  let live=0;
  const heard=[];
  const stage=pagedStage(song,s=>{live++;return {
    draw(){heard.push(s.tracks[0].notes.map(n=>n.midi));},dispose(){live--;}
  };});
  for(const s of [20,335,336,20]){
    stage.draw(null,s);assert.equal(live,1);
  }
  stage.dispose();assert.equal(live,0);
  assert.deepEqual(heard,[[49],[49,50],[49,50],[49]]);
});
