import {test} from 'node:test';
import assert from 'node:assert/strict';
import {phraseRms, monitorGains} from '../src/core/cover_monitor.js';
import {DEFAULT_PROFILE, coverDraft, restoreCoverModels, protectsConsonants, vocalStyle} from '../src/core/cover_profile.js';

function wav(level, seconds = .5) {
  // Include an odd-length ancillary chunk and opposite-polarity channels.
  const bytes = Buffer.alloc(54 + Math.round(48000*seconds)*4);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(2,22);
  bytes.writeUInt32LE(48000,24); bytes.writeUInt32LE(192000,28);
  bytes.writeUInt16LE(4,32); bytes.writeUInt16LE(16,34);
  bytes.write('JUNK',36); bytes.writeUInt32LE(1,40);
  bytes.write('data',46); bytes.writeUInt32LE(bytes.length-54,50);
  for (let i=54; i<bytes.length; i+=4) {
    const sample = (i-54)/4 < 9600 ? level : 30000;
    bytes.writeInt16LE(sample,i); bytes.writeInt16LE(-sample,i+2);
  }
  return bytes;
}

test('preview power uses both channels and only the selected phrase', () => {
  assert.equal(phraseRms(wav(4096),.2),.125);
  assert.equal(phraseRms(wav(0),.2),0);
  const b = wav(1000);
  b.writeUInt32LE(44100,24);
  for (const bad of [null,b,wav(500,.1),wav(2000).subarray(0,70)]) assert.equal(phraseRms(bad,.2),null);
  assert.equal(phraseRms(wav(500),16),null);
});

const tracks = [
  {id:'vocals',path:'D:/V.wav',offset:0,start:0,end:54},
  {id:'dry',path:'D:/D.wav',offset:-30,start:30,end:45},
  {id:'instrumental',path:'D:/I.wav',offset:0,start:0,end:54},
  {id:'out',path:'D:/M.wav',offset:-30,start:30,end:45},
];
const phrase = {start:31.75,end:31.95};
test('monitor attenuation compares the same original clock, bypasses silence and never amplifies', async () => {
  const offsets = {};
  const gains = await monitorGains([...tracks,
    {id:'old',path:'D:/previous.wav',offset:-29,start:29,end:31},
    {id:'bad',path:'https://server/audio.wav',offset:0,start:0,end:60},
  ],phrase, async(path,at) => {
    offsets[path] = at;
    return wav({V:4096,D:8192,I:0,M:16384}[path[3]]);
  }, () => true);
  assert.deepEqual(offsets,{'D:/V.wav':31.75,'D:/D.wav':1.75,'D:/I.wav':31.75,'D:/M.wav':1.75});
  assert.deepEqual(gains,{vocals:1,dry:.5,out:.25});
});

test('canceled measurements and missing audio cannot change playback', async () => {
  let active = true, count = 0;
  const canceled = await monitorGains(tracks,phrase,async () => {
    count++;
    active = false;
    return wav(2000);
  }, () => active);
  assert.equal(canceled,null);
  assert.equal(count,1);
  assert.equal(await monitorGains(tracks,phrase,async()=>{throw Error('missing');},()=>true),null);
});

test('pitch-aware first selection never switches a saved voice or offers ineffective protection', () => {
  const voices = [{id:'noPitch',ready:true,f0:false,hasIndex:true},{id:'pitch',ready:true,f0:true,hasIndex:false}];
  assert.equal(restoreCoverModels({},voices,[]).singerId,'pitch');
  assert.equal(restoreCoverModels({singerId:'noPitch'},voices,[]).singerId,'noPitch');
  assert.equal(protectsConsonants(voices,.3),false);
  voices[1].hasIndex = true;
  assert.equal(protectsConsonants(voices,.3),true);
  assert.equal(protectsConsonants(voices,0),false);
});

test('voice presets respect pitch, stem mix, song edits and existing draft constraints', () => {
  const initial = {...DEFAULT_PROFILE, transpose:2, f0Method:'pm', voiceMix:.7, audio:'D:/song.wav',
    name:'Song',preVocals:'D:/v.wav',preInst:'D:/i.wav',singerId:'voice',selectedSepId:'',
    previewStart:2,clarityDb:2,reverbWet:.07,backingDb:-3,vocalPan:-.4,ceilingDb:-2,
    compression:.85,doubling:true,autoLevel:false,segments:[{start:1,end:3,model:'voice',transpose:1}]};
  for (const name of ['natural','clear']) {
    const preset = vocalStyle(name,true,true);
    const draft = coverDraft({...initial,...preset});
    assert.ok(draft);
    for (const key of ['transpose','f0Method','voiceMix','backingDb','vocalPan','ceilingDb','autoLevel'])
      assert.equal(draft[key],initial[key]);
    assert.equal(draft.segments[0].transpose,1);
    assert.equal(draft.protect,preset.protect);
    assert.deepEqual(Object.keys(vocalStyle(name,false,false)),['rmsMixRate']);
  }
});
