const test = require('node:test');
const assert = require('node:assert/strict');
const api = import('../frontend/src/core/transcription-delivery.js');
function sample(event=[0,144,60,92,96,128,60,0]){
  return Uint8Array.from([77,84,104,100,0,0,0,6,0,0,0,1,0,96,
    77,84,114,107,0,0,0,event.length+4,...event,0,255,47,0]);
}
test('reject empty, truncated and note-free output before library writes', async()=>{
  const {checkOutput} = await api;
  for(const bad of [null,new Uint8Array(),sample([]),sample().slice(0,-1)])
    assert.throws(()=>checkOutput(bad));
  assert.equal(checkOutput(sample()).quality.notes,1);
});
for (const recording of [null,{id:'a'}]) test('recover '+(recording?'audio link':'file import')+' without re-running conversion',async()=>{
  const {checkOutput,deliverMidi}=await api;
  const source={out:'output.mid',recording,delivery:{id:'task',target:'p',pending:true}};
  const midi={id:'x'};
  const checked=checkOutput(sample());
  let stored=false;
  const app={midiSongs:[midi],importFiles:async([file],target,opt)=>{
    assert.equal(file.bytes,opt.checkedMidi.bytes);
    assert.equal(target,'p');
    assert.ok(opt.keepPlaying&&opt.linkExisting&&opt.background);
    return stored||recording?[midi.id]:[];
  }};
  const lib={rememberTranscription:(_r,m,t)=>stored&&m===midi?t:null};
  await assert.rejects(()=>deliverMidi(source,checked,app,lib));
  assert.equal(source.delivery.pending,true);
  const resumed=JSON.parse(JSON.stringify(source));
  assert.equal(resumed.out,'output.mid');
  stored=true;
  await deliverMidi(resumed,checked,app,lib);
  assert.equal(resumed.delivery.midiId,'x');
  assert.equal(resumed.delivery.pending,false);
  if (recording) assert.equal(resumed.receipt.id,'task');
});

test('only dual deliveries omit the generated take label from the shared title',async()=>{
  const {deliverMidi,checkOutput}=await api;
  const checked=checkOutput(sample());
  for(const [policy,filename,want] of [
    ['dual','曲名_原演奏.mid','曲名.mid'],
    ['dual','曲名_原演奏 (2).mid','曲名 (2).mid'],
    ['dual','曲名_原演奏_原演奏.mid','曲名_原演奏.mid'],
    ['performance','曲名_原演奏.mid','曲名_原演奏.mid'],
    ['dual','曲名_原演奏录音.mid','曲名_原演奏录音.mid'],
  ]){
    const item={out:'D:\\Music\\'+filename,delivery:{id:'task',policy,primary:'performance'}};
    const app={midiSongs:[{id:'m'}],async importFiles([file]){assert.equal(file.name,want);return ['m'];},async registerTakes(){}};
    await deliverMidi(item,checked,app,{},undefined,{performance:checked});
    assert.equal(item.out,'D:\\Music\\'+filename);
  }
});
