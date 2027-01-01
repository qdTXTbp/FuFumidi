import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseMidi,encodeMidi} from '../src/core/midi.js';
import {generateTakes,arrangeBytes} from '../src/core/creation/takes.js';
import {checkOutput,deliverMidi} from '../src/core/transcription-delivery.js';
import {mergeVersions,activeVersion,summaryOf} from '../src/core/media-library/midi-versions.js';
import {versionOf} from '../src/core/media-library/pairing.js';

const bytes=encodeMidi([{ch:0,program:0,endTick:1400,
 events:[{type:'bend',tick:700,val:8240,ch:0}],ccs:[{cc:64,cv:127,tick:611},{cc:64,cv:0,tick:1280}],
 notes:[{start:151,end:330,midi:62,vel:80},{start:493,end:536,midi:54,vel:65},{start:600,end:900,midi:60,vel:55}]}]);
const item=i=>({out:'local/'+i+'_原演奏.mid',delivery:{id:'task'+i,target:'default'}});
function fixture(){
 const files=new Map();
 const app={midiSongs:[],importFiles:async()=>{const id='m'+app.midiSongs.length;app.midiSongs.push({id});return [id];},
   registerTakes:async(id,taskId,primary,outputs)=>{
     const m=app.midiSongs.find(x=>x.id===id);
     const takes=Object.fromEntries(Object.entries(outputs).map(([k,v])=>[k,{fp:k,tracks:v.quality.tracks}]));
     m.row=mergeVersions(m.row,{id,taskId,primary,primaryFp:primary,takes});
   }};
 const bridge={readBinary:async key=>files.get(key),writeBinary:async(key,bytes,conflict)=>{
   assert.equal(conflict,'rename');const path=key+files.size;files.set(path,bytes);return {ok:true,path};
 }};
 return {files,app,bridge};
}
test('paired arrangements preserve the conflict suffix without a second take label',async()=>{
 for(const [path,base] of [['练习_原演奏_1.mid','练习_1'],['练习_原演奏 (2).mid','练习 (2)'],['原演奏_原演奏_原演奏.mid','原演奏_原演奏']]){
   const {bridge,files}=fixture();
   const entry={...item(0),out:'local/'+path};
   await generateTakes({item:entry,checked:checkOutput(bytes),cfg:{},bridge,validate:checkOutput});
   assert.deepEqual([...files.keys()],['local/'+base+'_智能编排.mid0']);
 }
});
test('10 inputs × default dual deliver ten parents; repeated import is idempotent',async()=>{
 const {app,files,bridge}=fixture();
 for(let i=0;i<10;i++){
   const entry=item(i);
   for(let pass=0;pass<2;pass++){
     const outputs=await generateTakes({item:entry,checked:checkOutput(bytes),cfg:{},bridge,validate:checkOutput});
     assert.equal(outputs.performance.checkedMidi.bytes,bytes);
     await deliverMidi(entry,outputs.performance,app,null,undefined,outputs);
   }
 }
 assert.equal(app.midiSongs.length,10);assert.equal(files.size,10);
 assert.equal(app.midiSongs.flatMap(m=>summaryOf(m.row).takes).length,20);
});
test('all review modes work with all output policies. No secondary conversion requested',async()=>{
 for(const review_mode of ['manual','full','smart'])for(const output_policy of ['performance','arranged','dual']){
   const entry=item(1),{bridge}=fixture();
   const outputs=await generateTakes({item:entry,checked:checkOutput(bytes),cfg:{review_mode,output_policy},bridge,validate:checkOutput});
   assert.deepEqual(Object.keys(outputs),output_policy==='dual'?['performance','arranged']:[output_policy]);
   assert.ok(entry.out);
 }
});
test('failure and retry do not overwrite performance or duplicate the parent',async()=>{
 const {bridge,app}=fixture();const entry=item(1);
 const opts={item:entry,checked:checkOutput(bytes),cfg:{},bridge,validate:checkOutput};
 const failed=await generateTakes({...opts,derive:()=>{throw Error('ENOSPC');}});
 assert.equal(entry.delivery.arrangementError,'ENOSPC');
 await deliverMidi(entry,failed.performance,app,null,undefined,failed);
 const retry=await generateTakes(opts);
 await deliverMidi(entry,retry.performance,app,null,undefined,retry);
 assert.equal(app.midiSongs.length,1);
 assert.equal(summaryOf(app.midiSongs[0].row).takes.length,2);
 const row=app.midiSongs[0].row;
 row.takes.arranged={fp:'edited',edited:true};
 assert.equal(mergeVersions(row,{...row,takes:{arranged:{fp:'other'}}}).takes.arranged.fp,'edited');
 assert.equal(activeVersion(row,'upstreamRevision'),null);
 assert.notEqual(versionOf({fp:'x',versions:{primary:'performance',active:'arranged'}}),versionOf({fp:'x'}));
});
test('derive from the baseline, preserve controller, short notes and tail',()=>{
 const before=parseMidi(bytes).tracks[0];
 const m=parseMidi(arrangeBytes(bytes,{})).tracks[0];
 assert.notEqual(m.notes[0].start,before.notes[0].start);
 assert.deepEqual(m.notes.slice(1),before.notes.slice(1));
 assert.deepEqual(m.ccs,before.ccs);assert.equal(m.endTick,before.endTick);
 assert.equal(m.events.find(e=>e.type==='bend').tick,700);
 assert.equal(parseMidi(bytes).tracks[0].notes[0].start,151);
});
