import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {MusicXmlWriter,PrintJob} from '../../main/score-stream.js';
import {compileTrackScore,compileFullScore} from '../src/core/musicxml_out.js';
import {packNotation,unpackNotation,pageForBar,notationRanges} from '../src/core/notation-data.js';
import {compileManual,tabChord} from '../src/core/score-manual.js';
import {scorePageCache,scoreHeights} from '../src/core/score-lru.js';
import {createNotationSession} from '../src/core/notation-session.js';
import {scoreMeasureMap} from '../src/core/measure_map.js';
import {pageInfo} from '../src/core/score-viewport.js';

const scoreOptions={pageWidth:1520,scale:60};
function fixture(n=2,length=125) {
  const tracks=Array.from({length:n},(_,i)=>({
    name:'鼓 & <track> '+i, program:i,ch:i%16,isDrum:i===9,
    events:[{tick:0,type:'lyric',text:'<A>'},{tick:20,type:'text',text:' & B'}],
    notes:Array.from({length},(_,j)=>({start:j*480,end:(j+1)*480+(j%8===0?20:0),midi:42+(i+j)%36,vel:24+j%90}))
  }));
  return {tpb:480,sigMap:[{tick:0,num:7,den:8},{tick:3360,num:3,den:4}],tempoMap:[{tick:0,us:500000},{tick:4000,us:600000}],
    totalTicks:length*480,keySig:{sf:-2,mi:0},tracks};
}
for(const n of [1,16,32,64])test('packed notation, streamed MusicXML, jump index, ties · '+n,async()=>{
  const song=fixture(n);
  const packet=await packNotation(song);
  const clone=unpackNotation(structuredClone(packet.data,{transfer:packet.transfer}));
  assert.ok(packet.transfer.every(b=>!b.byteLength));
  assert.equal(song.tracks[0].notes[1].start,480);
  for(const build of [s=>compileTrackScore(s,0),compileFullScore]){
    const source=build(song).render();
    const model=build(clone);
    for(const stride of [1,5,24])assert.equal([...model.chunks(stride)].join(''),source.xml);
    const breaks=notationRanges(model,scoreOptions);
    assert.equal(breaks.at(-1),model.bars);
    const found=new Map();
    for(let j=breaks.length-2;j>=0;j--){
      assert.equal(pageForBar(breaks,breaks[j]),j);
      const {xml,noteMap}=model.render(breaks[j],breaks[j+1]);
      assert.match(xml,/<divisions>480/);
      if(breaks[j]>3){assert.match(xml,/<beats>3/);assert.match(xml,/<sound tempo="100"/);}
      for(const [name,note] of noteMap){assert.ok(!found.has(name));found.set(name,note);}
    }
    assert.deepEqual(found,source.noteMap);
  }
});

test('a real end tick survives synthetic playback tail removal',()=>{
  const song={tpb:480,playbackTailStart:1920,totalTicks:2400,fileEndTick:2400};
  assert.equal(scoreMeasureMap(song).count,2);
  assert.equal(scoreMeasureMap({...song,fileEndTick:1920}).count,1);
});

for(const manual of ['jianpu','guitar','bass'])test(manual+' full document past note 20000, arbitrary meter, exact source anchors',()=>{
  const s=fixture(1,20438);
  const model=compileManual(s,{part:0,manual});
  for(const print of [false,true]){
    const plan=model.paginate(scoreOptions,print);
    let measures=0;
    const found=new Set();
    for(let i=0;i<plan.breaks.length-1;i++){
      const {map,svg}=model.render(i,plan,scoreOptions,print);
      assert.ok(!svg.includes('<track>'));
      assert.ok(!svg.includes('NaN'));
      assert.ok(!svg.includes('undefined'));
      if(!i){assert.match(svg,/7\/8/);assert.match(svg,/&lt;A&gt;/);}
      if(i===1)assert.match(svg,/3\/4/);
      measures+=pageInfo(svg).count;
      for(const note of map.values())found.add(note.sourceTick);
    }
    assert.equal(measures,model.bars);
    assert.equal(found.size,s.tracks[0].notes.length);
    assert.ok(found.has(s.tracks[0].notes.at(-1).start));
  }
});

test('a six-tone onset and excess voice cannot overwrite an occupied fret',()=>{
  const positions=tabChord([64,59,55,50,45,40,40].map(midi=>({midi})),[64,59,55,50,45,40]);
  assert.deepEqual(positions.map(p=>p.index),[0,1,2,3,4,5,-1]);
  assert.equal(positions[6].label,'M40');
});

test('scroll estimates remain reversible with late variable heights and no prior DOM',()=>{
  const heights=scoreHeights(50000,731);
  heights.set(17,98);
  heights.set(2205,3000);
  for(const i of [0,1,17,18,2205,2206,40411,49999]){
    assert.equal(heights.at(heights.top(i)),i);
    assert.equal(heights.at(heights.top(i+1)-.01),i);
  }
});
test('page cache coalesces concurrent reads, accounts for note hits and refuses oversize items',async()=>{
  let reads=0;
  const cache=scorePageCache(async i=>{reads++;return {map:new Map([[i,i]]),svg:'x'.repeat(i)};},3,650);
  await Promise.all([cache.read(0),cache.read(0)]);
  assert.equal(reads,1);
  await cache.read(1);cache.peek(0);await cache.read(2);
  assert.ok(cache.peek(0));assert.equal(cache.peek(1),undefined);
  assert.equal(cache.size,2);await cache.read(800);
  assert.equal(cache.size,2);assert.ok(cache.bytes<=650);
});
test('failed worker never invokes a synchronous renderer, cancellation also rejects queued work',async()=>{
  let factory=0,closed=0;
  const session=createNotationSession(()=>({postMessage(){factory++;},terminate(){closed++;}}));
  const a=session.rpc({op:'view'}),b=session.rpc({op:'view'});
  await Promise.resolve();
  session.stop();
  for(const p of [a,b])await assert.rejects(p,{name:'AbortError'});
  assert.deepEqual([factory,closed],[1,1]);
  await assert.rejects(createNotationSession(()=>{throw Error('missing file');}).rpc({}),/missing file/);
});

for(const reason of ['ok','cancel','damaged','missing end','external change'])test('transactional MusicXML · '+reason,async()=>{
  const dir=await mkdtemp(join(tmpdir(),'乐谱事务-'));
  const dest=join(dir,'未完成.musicxml');
  await writeFile(dest,'initial');
  const job=new MusicXmlWriter(dest,'fixture');
  const bytes=Buffer.from(compileFullScore(fixture()).render().xml);
  async function run(){
    await job.start();
    await job.append({index:1,bytes:bytes.subarray(0,2000)});
    if(reason==='cancel')job.cancel=true;
    await job.append({index:2,bytes:bytes.subarray(2000,reason==='missing end'?-20:undefined)});
    if(reason==='damaged')await job.h.write(Buffer.from([2]),0,1,21);
    await job.seal();
    if(reason==='external change')await writeFile(dest,'new');
    await job.publish(1);
  }
  try{
    if(reason==='ok')await run();
    else {await assert.rejects(run());await job.discard();}
    assert.deepEqual(await readdir(dir),['未完成.musicxml']);
    assert.deepEqual(await readFile(dest),reason==='ok'?bytes:Buffer.from(reason==='external change'?'new':'initial'));
  }finally{await job.discard();await rm(dir,{recursive:true,force:true});}
});
test('cancelled print spooling only clears the owned files',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'打印-'));
  try{
    const job=new PrintJob(2,()=>dir,null);
    await job.start();await assert.rejects(job.seal());
    await job.discard();
    assert.deepEqual(await readdir(join(dir,'fufumidi-score-pdf')),[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});
