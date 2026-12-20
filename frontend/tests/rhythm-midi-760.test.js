import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeScore, inspectMidi, beatTime, beatNumber, digest } from '../src/core/rhythm/score.js';
import { autoChart, adapt, chartIssues, settings, chartHash, blankChart } from '../src/core/rhythm/chart.js';
import { snapTime, ChartBook, newAction, newCue, realign, review } from '../src/core/rhythm/edit.js';
import { attachParts, estimateTransfer, importParts, partIndex } from '../src/core/rhythm/community.js';
import { openPack, makePack, readJSON, joinAsset, checkParts, cleanChart } from '../src/core/rhythm/package.js';
import { encodeMidi } from '../src/core/midi.js';

const tick=(pitch,start,end,drum=false)=>({start,end,midi:pitch,vel:92,ch:drum?9:0});
const midi=(notes,options={})=>new Uint8Array(encodeMidi([{name:'Lead',ch:notes[0]?.ch??0,program:0,notes}],
  {division:480,tempoMap:[{tick:0,us:500000}],...options}));
const part=(pitch=60)=>[0,144,pitch,96,131,96,128,pitch,0,0,255,47,0];
function smf(parts,format=1,division=480) {
  const header=[77,84,104,100,0,0,0,6,0,format,parts.length>>8,parts.length&255,division>>8,division&255];
  return new Uint8Array(header.concat(parts.flatMap(b=>[77,84,114,107,b.length>>>24,b.length>>>16&255,b.length>>>8&255,b.length&255,...b])));
}

test('SMF 0 / 1 / 2, RMID, 257 tracks, independent sequences and SMPTE drop-frame',async()=>{
  const one=smf([part()],0),many=smf(Array.from({length:257},()=>part(61))),two=smf([part(63),part(65)],2);
  const rmi=new Uint8Array([82,73,70,70,one.length+12,0,0,0,82,77,73,68,100,97,116,97,one.length,0,0,0,...one]);
  assert.deepEqual(inspectMidi(rmi),{format:0,count:1,sequences:1});
  assert.equal((await decodeScore(rmi)).key,await digest(rmi)+'.0');
  assert.equal((await decodeScore(many)).stems.length,257);
  const a=await decodeScore(two),b=await decodeScore(two,{sequence:1});
  assert.deepEqual([a.sequences,a.notes[0].pitch,b.notes[0].pitch],[2,63,65]);
  assert.notEqual(a.key,b.key);
  await assert.rejects(decodeScore(two,{sequence:2}),/invalid/);
  const timed=await decodeScore(smf([part()],0,0xe728));
  assert.equal(timed.timed,true);
  assert.equal(timed.notes[0].end,480);
  const drop=await decodeScore(smf([part()],0,0xe328));
  assert.equal(drop.notes[0].end,400);
  await assert.rejects(decodeScore(smf([part()],0,0xe600)),/invalid/);
});

test('Malformed tracks, zero tempo and controller-only files have separate errors',async()=>{
  const cc=smf([[0,176,64,127,0,255,47,0]]);
  await assert.rejects(decodeScore(cc),/noNotes/);
  await assert.rejects(decodeScore(smf([[0,255,81,3,0,0,0,...part()]])),/invalid/);
  await assert.rejects(decodeScore(smf([part()]).slice(0,-1)),/invalid/);
  await assert.rejects(decodeScore(new Uint8Array()),/invalid/);
  await assert.rejects(decodeScore(smf([part()]),{manualBpm:-5}),/invalid/);
});

test('Tempo changes inside a bar drive grid snapping, conducting and beat conversion',async()=>{
  const music=await decodeScore(midi([tick(60,0,1920)],{tempoMap:[{tick:0,us:500000},{tick:480,us:1000000}]}));
  const bar=music.bars[0];
  assert.deepEqual([0,1,2,3,4].map(t=>beatTime(bar,t)),[0,500,1500,2500,3500]);
  assert.equal(beatNumber(bar,2000),2.5);
  assert.equal(snapTime(music,1280,2),1500);
  const chart=await autoChart(music,{mode:'conduct',level:'hard'});
  assert.deepEqual(chart.targets.map(n=>n.at),[0,500,1500,2500]);
});

test('Sparse extension keeps cross-bar holds and rests. Optional accompaniment never mutates the original',async()=>{
  const bytes=midi([tick(60,0,3840),tick(64,5760,6240),tick(67,6240,6720)]);
  const music=await decodeScore(bytes),original=structuredClone(music.notes);
  const opts=settings({mode:'fall',arrange:'full'});
  const chart=adapt(await autoChart(music,opts),opts);
  assert.ok(chart.targets.some(n=>n.extra&&n.refs.length===0));
  assert.equal(chart.targets[0].end,4000);
  assert.ok(chart.extras.length);
  for(const t of [...chart.targets,...chart.extras])assert.ok(t.at<4000||t.at>=6000);
  assert.deepEqual(music.notes,original);
  assert.deepEqual(chartIssues(chart,music),[]);
  const raw=await autoChart(music,{level:'original',arrange:'full'});
  assert.deepEqual(raw.targets.map(t=>t.at),original.map(n=>n.at));
  assert.equal(raw.extras.length,0);
  const drums=await decodeScore(midi([tick(36,0,100,true),tick(38,480,580,true)]));
  const beat=await autoChart(drums,{arrange:'full'});
  assert.ok(drums.stems.every(stem=>stem.drum));
  assert.deepEqual(beat.targets.map(t=>t.lane),[0,1]);
  assert.ok(beat.extras.every(t=>t.drum));
});

test('Dense repeated attacks and chords retain their source in original and simplify on the selected device',async()=>{
  const rows=[];
  for(let i=0;i<50000;i++)rows.push(1,144,60,92,1,128,60,0);
  const steps=[];
  const music=await decodeScore(smf([[...rows,0,255,47,0]],0),{},async v=>steps.push(v));
  assert.equal(music.notes.length,50000);
  assert.equal(steps.at(-1),100);
  assert.ok(steps.length>=6);
  const easy=await autoChart(music,{level:'easy'}),full=await autoChart(music,{level:'original'});
  assert.equal(full.targets.length,50000);
  assert.equal(full.targets.at(-1).at,music.notes.at(-1).at);
  assert.ok(easy.targets.length<full.targets.length/100);
  const chord=await decodeScore(midi([60,64,67,72].map(p=>tick(p,0,200))));
  const hard=await autoChart(chord,{level:'hard'});
  assert.equal(hard.targets.length,2);
  const a=adapt(hard,{level:'hard',device:'keyboard'}),b=adapt(hard,{level:'hard',device:'pointer'});
  assert.equal(b.targets.length,1);
  assert.equal(b.targets[0].refs.length,2);
  assert.notEqual(await chartHash(a),await chartHash(b));
});

test('Chart history, explicit device variants, locked common actions and mutually exclusive routes',async()=>{
  const music=await decodeScore(midi([tick(60,0,1900)]));
  const chart=blankChart(music,'fall');
  chart.title='Example';
  const book=new ChartBook(chart);
  const x={...newAction(music,0,0,'hold'),end:1400,lock:true};
  const at={...newAction(music,900,1,'tap'),lock:true,route:'encore'};
  const branch=newCue('branch',600);
  book.replace([],[x,branch,at]);
  const opts=settings({device:'pointer'});
  assert.equal(book.chart.targets.length,2);
  assert.throws(()=>adapt(book.chart,opts),/incompatible/);
  assert.equal(review(book.chart,music,opts).failures[0].bar,1);
  book.variant('pointer','easy',false);
  assert.equal(adapt(book.chart,opts).variant,book.id);
  assert.equal(adapt(book.chart,{...opts,level:'original'}).variant,'');
  book.travel(true);assert.equal(book.chart.variants.length,0);
  book.travel(false);assert.equal(book.chart.variants.length,1);
  book.removeVariant();
  book.replace([x],[{...at,lane:2,route:'return'}]);
  assert.equal(adapt(book.chart,opts).targets.length,2);
  assert.deepEqual(chartIssues(book.chart,music),[]);
  const copy=realign(book.chart,{...music,length:music.length*2},music.length);
  assert.equal(copy.targets[0].at,1800);
  assert.equal(book.chart.targets[0].at,900);
  assert.ok(chartIssues({...book.chart,events:[]},music).includes('unreachable'));
  assert.ok(chartIssues({...book.chart,events:[{...branch,threshold:101}]},music).includes('badFork'));
  assert.ok(chartIssues({...book.chart,events:[{type:'scene',at:200,value:'unknown'}]},music).includes('invalidEvent'));
});

test('Offline light, standard and deluxe packages validate local source, credit, content and every part',async()=>{
  const bytes=midi([tick(62,0,1920),tick(60,1920,3000)]);
  const music=await decodeScore(bytes,{title:'Local'});
  const chart=await autoChart(music,{});
  const base={chart,music,id:'user-piece',bytes};
  const {body}=await makePack({...base,kind:'light'});
  assert.equal(readJSON(body).midi,undefined);
  assert.equal((await openPack(body)).missing,true);
  await assert.rejects(openPack(body,async()=>midi([tick(63,0,1920)])),/mismatch/);
  const custom=await openPack(body,async()=>bytes);
  assert.equal(custom.record.chart.source,'custom');
  await assert.rejects(makePack({...base,kind:'standard'}),/rights/);
  const signed={...base,rights:true,credit:'Original'};
  const packed=await makePack({...signed,kind:'standard'});
  assert.deepEqual((await openPack(packed.body,null,packed.row)).bytes,bytes);
  const pieces=[new Uint8Array([1,2]),new Uint8Array([3])];
  const both=new Uint8Array([1,2,3]);
  const parts=await Promise.all(pieces.map(async p=>({hash:await digest(p),size:p.length})));
  const item={mime:'audio/wav',role:'sample',hash:await digest(both),parts,size:3,name:'sample.wav'};
  const map=new Map(parts.map((p,i)=>[p.hash,pieces[i]]));
  const deluxe=await makePack({...signed,kind:'deluxe',assets:[item]});
  const {record}=await openPack(deluxe.body,null,deluxe.row);
  assert.deepEqual(await joinAsset(record.assets[0],p=>map.get(p.hash)),both);
  await assert.rejects(joinAsset(item,()=>new Uint8Array([1,0])),/badHash/);
  assert.throws(()=>checkParts([{...item,mime:'text/html'}]),/badMedia/);
  assert.throws(()=>checkParts([{...item,parts:[null]}]),/badMedia/);
  assert.throws(()=>checkParts([item,item]),/badMedia/);
  assert.throws(()=>checkParts([item,{...item,hash:music.fingerprint}]),/badMedia/);
  for(const manualBpm of [2,'120',401,{}])assert.throws(()=>cleanChart({...chart,manualBpm}),/invalidChart/);
  const variant={id:'a',device:'keyboard',level:'easy',events:[],targets:[]};
  for(const v of [{...variant,id:'b'},{...variant,level:'hard'}]){
    assert.throws(()=>cleanChart({...chart,variants:[variant,v]}),/invalidChart/);
  }
  assert.throws(()=>cleanChart({...chart,events:[{type:'end',at:200,value:['win']}]}),/invalidEvent/);
  const sanitized=cleanChart({...chart,events:[{type:'end',at:200,value:'win',condition:{}}]});
  assert.equal(sanitized.events[0].condition,undefined);
});

test('Download size matches unique requests, including shared blocks from completed videos and other levels',async()=>{
  const chunks=new Map(),local=new Map();
  const storage={read:k=>local.get(k),write:(k,v)=>local.set(k,v),drop:k=>local.delete(k)};
  async function media(a,b){
    const data=Uint8Array.of(a,b);
    const parts=[];
    for(const n of data){
      const piece=Uint8Array.of(n),hash=await digest(piece);
      chunks.set(hash,piece);
      parts.push({hash,size:1});
    }
    return {mime:'video/mp4',role:'video',hash:await digest(data),parts,size:2,name:'clip.mp4'};
  }
  const a=await media(1,2),b=await media(3,2),c=await media(4,2);
  const row=assets=>({size:100,assets,parts:assets.flatMap(x=>x.parts),
    media:assets.map(x=>({...x,parts:x.parts.map(p=>p.hash)}))});
  let calls=0;
  const fetch=part=>{calls++;return chunks.get(part.hash);};
  const initial=row([a,b]);
  assert.deepEqual(estimateTransfer(initial,new Set(),true),{required:3,reused:0});
  await attachParts(initial,fetch,{storage});
  assert.equal(calls,3);
  assert.deepEqual([...local.keys()],[a.hash,b.hash]);
  const shared=partIndex([initial],new Set(local.keys()));
  const next=row([c]);
  assert.deepEqual(estimateTransfer(next,new Set(local.keys()),false,true,shared),{required:101,reused:1});
  assert.deepEqual(estimateTransfer(next,new Set(local.keys()),false,false,shared),{required:100,reused:0});
  await attachParts(next,fetch,{storage,index:shared});
  assert.equal(calls,4);
  assert.deepEqual(local.get(c.hash),Uint8Array.of(4,2));
  // A corrupt copy must be fetched again, even if the catalogue listed it as reusable.
  local.clear();local.set(a.hash,Uint8Array.of(1,6));
  await attachParts(next,fetch,{storage,index:shared});
  assert.equal(calls,6);
  assert.deepEqual(local.get(c.hash),Uint8Array.of(4,2));
  local.clear();
  const incoming=hashes=>new Map(hashes.map(({hash})=>[hash,()=>chunks.get(hash)]));
  assert.equal(await importParts(initial,incoming([a.parts[1],b.parts[0]]),{storage}),1);
  assert.deepEqual(local.get(b.hash),Uint8Array.of(3,2));
  assert.equal(await importParts(initial,incoming([a.parts[0]]),{storage}),0);
  assert.deepEqual(local.get(a.hash),Uint8Array.of(1,2));
  assert.equal(local.size,2);
  local.clear();
  assert.equal(await importParts(next,incoming([c.parts[1]]),{storage}),1);
  assert.equal(local.has('part:'+c.parts[1].hash),true);
  await assert.rejects(attachParts(next,fetch,{storage,canceled:()=>true}),/canceled/);
  assert.equal(calls,6);
  await attachParts(next,fetch,{storage});
  assert.equal(calls,7);
  assert.deepEqual([...local.keys()],[c.hash]);
});
