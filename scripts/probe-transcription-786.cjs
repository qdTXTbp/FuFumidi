'use strict';
// QA-only diagnostic impulses. No user songs or downloaded audio are involved.
// The same vendored WASM engine + default SoundFont render all variants.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const vendor = path.join(root, 'frontend/public/vendor/js-synth');
const sampleRate = 44100;
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
const sha = {
  synth:'7b3137eb8ac367e996db95ee4c8344359689f154251991dd1a21a8d2b6ceecd6',
  wasm:'8f0cc693731da2d02f13e9212eacfb12237208a9329310192af2d616e5435df1',
  bank:'f45b6b4a68b6bf3d792fcbb6d7de24dc701a0f89c5900a21ef3aaece993b839a',
};
function pinned(file,key){
  const data=fs.readFileSync(file);
  if(digest(data)!==sha[key])throw Error('Review dependency before rebaselining: '+key);
  return data;
}

async function synth(){
  const glue=pinned(path.join(vendor,'libfluidsynth-2.4.6-with-libsndfile.js'),'wasm');
  const js=pinned(path.join(vendor,'js-synthesizer.min.js'),'synth');
  const compiled=vm.compileFunction(glue+'\n'+js+'\nreturn module.exports;',
    ['module','exports','require','__dirname','self']);
  const lib=compiled({}, {},require,vendor,global);
  await lib.waitForReady();
  const engine=new lib.Synthesizer();
  engine.init(sampleRate,{chorusActive:false,reverbActive:false});
  const sf=await engine.loadSFont(pinned(path.join(root,'renderer/vendor/soundfonts/GeneralUser.sf2'),'bank'));
  return {engine,sf};
}

function probes(split){
  const holdout=split==='holdout', pitch=holdout?64:58;
  const notes=[],pedal=[];
  const add=(time,dur,channel,program,p,velocity,section)=>{
    notes.push({start:time,end:time+dur,channel,program,pitch:p,velocity,section});
  };
  // Same pitch grid per instrument, deliberately NOT a musical excerpt.
  // Test retriggers, program neighbours and two very different volume levels.
  const assignments=[[0,0],[1,24],[2,25],[3,40],[4,42],[5,73],[6,33]];
  for(let i=0;i<assignments.length;i++){
    const [ch,gm]=assignments[i];
    for(let k=0;k<3;k++)add(.5+2*i+.55*k,.38,ch,gm,
      pitch-(i===6?24:i===4?12:0),[98,53,110][k],'isolated');
  }
  for(let k=0;k<6;k++){
    const at=15+.6*k;
    add(at,.44,0,0,pitch,holdout?42:45,'weak-piano');
    add(at,.46,1,24,pitch+(k%2?12:0),102,'guitar-unison');
  }
  for(let k=0;k<3;k++){
    add(19+.82*k,.35,0,0,pitch,85,'pedal');
    pedal.push({time:18.95+.82*k,channel:0,value:127},{time:19.71+.82*k,channel:0,value:0});
  }
  // Overlapping family probes with deliberately inharmonic spacing.
  for(let k=0;k<9;k++){
    const t=22+.32*k;
    [0,2,3,4,5,6].forEach((i,j)=>{
      const [ch,gm]=assignments[i];
      const index=holdout?[1,0,3,2,4,5][j]:j;
      add(t+.012*index,.26,ch,gm,pitch+[-2,5,9,-9,14,-23][index],
        j===2?46:78+4*j,'dense');
    });
    add(t,.1,9,0,[36,38,42][k%3],102,'drums');
  }
  for(let i=0;i<4;i++)add(25.6+.16*i,.1,0,0,pitch,94,'retrigger');
  add(27,.63,0,0,pitch,54,'weak-tail');
  return {notes,pedal};
}

// Isolated key mechanics. Fixed key per sequence, no melodic motif.
function pianoProbe(){
  const notes=[], pedal=[{time:5.02, channel:0, value:127},{time:7.28, channel:0, value:0}];
  const hit=(start,duration,pitch,velocity,section)=>notes.push({
    start,end:start+duration,pitch,velocity,channel:0,program:0,section,
  });
  for(let i=0;i<8;i++)hit(.33+.52*i,.25,63,[32,55,88,103][i%4],'dynamics');
  for(let i=0;i<4;i++)hit(5.1+i*.47,.19,51,88,'pedal');
  for(let i=0;i<10;i++)hit(7.6+i*.16,.09,75,90,'retrigger');
  for(const p of [28,44,69,87])hit(9.63,1.07,p,92,'simultaneous');
  hit(11.05,.34,63,50,'weak-tail');
  return {notes,pedal};
}

function eventsOf({notes,pedal}){
  const line=[];
  const push=(t,rank,fn,...args)=>line.push({frame:Math.round(t*sampleRate),rank,fn,args});
  for(const n of notes){
    push(n.start,2,'midiNoteOn',n.channel,n.pitch,n.velocity);
    push(n.end,0,'midiNoteOff',n.channel,n.pitch);
  }
  for(const p of pedal)push(p.time,1,'midiControl',p.channel,64,p.value);
  return line.sort((a,b)=>a.frame-b.frame||a.rank-b.rank);
}

function pcmWave(float){
  let peak=0;
  for(const x of float)peak=Math.max(peak,Math.abs(x));
  if(!(peak>1e-7&&peak<1))throw Error('Bad rendered amplitude '+peak);
  const out=Buffer.alloc(44+2*float.length);
  out.write('RIFF',0);out.writeUInt32LE(out.length-8,4);
  out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);
  out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);
  out.writeUInt32LE(sampleRate,24);out.writeUInt32LE(sampleRate*2,28);
  out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);
  out.write('data',36);out.writeUInt32LE(float.length*2,40);
  for(let i=0;i<float.length;i++)out.writeInt16LE(Math.round(float[i]*32767),44+2*i);
  return {out,peak};
}

async function render(source,seconds=29){
  const {engine,sf}=await synth();
  try{
    const n=Math.round(sampleRate*seconds), audio=new Float32Array(n);
    let offset=0;
    function flush(stop){
      while(offset<stop){
        const len=Math.min(4096,stop-offset);
        const l=new Float32Array(len),r=new Float32Array(len);
        engine.render([l,r]);
        for(let i=0;i<len;i++)audio[offset+i]=(l[i]+r[i])*.5;
        offset+=len;
      }
    }
    const soundfont=engine.getSFontObject(sf), presets=[];
    for (const [ch,gm] of new Map(source.notes.map(n=>[n.channel,n.program]))) {
      const bank=ch===9?128:0;
      const preset=soundfont.getPreset(bank,gm);
      if (!preset || preset.bankNum!==bank || preset.num!==gm)
        throw Error('Missing pinned SoundFont preset '+bank+'/'+gm);
      presets.push({channel:ch,bank,program:gm,name:preset.name});
      engine.midiProgramSelect(ch,sf,bank,gm);
    }
    for(const {frame,fn,args} of eventsOf(source)){
      flush(frame);
      engine[fn](...args);
    }
    flush(n);
    return {...pcmWave(audio),presets};
  } finally {engine.close();}
}

async function generate(outdir){
  if(!outdir)throw Error('Pass a new output directory for QA probes.');
  fs.mkdirSync(outdir,{recursive:true});
  for(const split of ['calibration','holdout','piano']){
    const source=split==='piano'?pianoProbe():probes(split);
    const {out,peak,presets}=await render(source,split==='piano'?12:29);
    const manifest={version:1,source:'synthetic-probes',split,sampleRate,
      license:'GeneralUser GS v1.471 · License 2.0',dependencies:sha,sha256:digest(out),peak,presets,...source};
    const base=path.join(outdir,split);
    fs.writeFileSync(base+'.wav',out,{flag:'wx'});
    fs.writeFileSync(base+'.json',JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
    console.log(split,source.notes.length,peak,manifest.sha256);
  }
}
module.exports={probes,pianoProbe,render};
if(require.main===module)generate(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1;});
