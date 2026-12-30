// Generate in a NEW folder outside the repository:
//   node scripts/qa783/audio-fixtures.mjs OUT
//   node scripts/qa783/audio-fixtures.mjs OUT --verify
// Requires developer FFmpeg and ffprobe on PATH. Never uses a network input,
// the installed app, a recorded song, or a second copy of the user's library.
// FFmpeg observations below are test oracles, not app playback support claims.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSong, encodeMidi, parseMidi } from '../../frontend/src/core/midi.js';

const [out, option, ...extra] = process.argv.slice(2);
if (!out || out.startsWith('-') || (option && option !== '--verify') || extra.length) {
  throw new Error('Usage: node scripts/qa783/audio-fixtures.mjs OUT [--verify]');
}
const root = path.resolve(out);
const limit = 150_000_000;
const rate = 48000;
const duration = 12;
const onsets = [440,1080,1840,2160,3040,3760,4200,4840,5400,6000,7080,7800,8200,8440,9000,9960,10640,11560];
const meta = {
  title: '信号 · 01', artist: 'FuFumidi QA', album: '脉冲校准', date: '2026',
  genre: 'Test', track: '2/3', replaygain_track_gain: '-4.50 dB', replaygain_track_peak: '0.500000',
};
const timedText = onsets.map((ms,i) => '[00:' + (ms / 1000).toFixed(2).padStart(5,'0') + ']脉冲 ' + (i + 1)).join('\n');
const manifest = {
  version: 1, units: 'ms', appPlayback: 'untested', generation: 'Local test chirps, no recorded music',
  source: { rate, durationMs: 1000 * duration, onsetsMs: onsets, widthMs: 40 },
  media: [], sidecars: [], missing: [], links: [],
};
function file(name) {
  assert(name && !name.includes('\\') && !name.includes(':') && !path.isAbsolute(name));
  assert(name.split('/').every(part => part && !['.', '..'].includes(part)));
  return path.join(root, name);
}
function write(name, data) {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), data, { flag: 'wx' });
}
function describe(name) {
  const bytes = fs.lstatSync(file(name)).size;
  assert(bytes <= limit);
  return { file:name, bytes, sha256:createHash('sha256').update(fs.readFileSync(file(name))).digest('hex') };
}
function auxiliary(name, data, type) {
  write(name, data);
  manifest.sidecars.push({ ...describe(name), type });
}
function tool(exe, args, input) {
  return execFileSync(exe, args, { cwd:root, windowsHide:true, input, stdio:'pipe', maxBuffer:32_000_000, timeout:60000 });
}
const ff = (args,input) => tool('ffmpeg', ['-nostdin','-hide_banner','-v','error','-xerror','-n',...args], input);
const probe = (name,args) => JSON.parse(tool('ffprobe', ['-v','error','-of','json',...args,name]));

// At each marker, a short tapered sweep in opposite directions on L/R.
// Uneven spacings give a unique offset and a rest between trigger windows.
function chirp(t, index, right) {
  const u = t / .04;
  const phase = right ? 3500*t - 31000*t*t : 750*t + 31000*t*t;
  const env = Math.min(1, u * 48, (1-u) * 8);
  return Math.sin(2*Math.PI*phase) * env * (index % 2 === Number(right) ? .50 : .27);
}
function pcm() {
  const samples = Buffer.alloc(duration * rate * 8);
  onsets.forEach((ms,k) => {
    for(let i=0;i<rate*.04;i++) {
      const p = (ms*48 + i) * 8;
      samples.writeFloatLE(chirp(i/rate,k,false),p);
      samples.writeFloatLE(chirp(i/rate,k,true),p+4);
    }
  });
  return samples;
}

// Mono DSF v1, LSB-first pulse-density signal, 4 KiB blocks. An actual
// 1-bit test stream enables the DSD check even on builds without encoders.
function makeDSF() {
  const hz = 2822400, block = 4096, bits = duration * hz;
  const buf = Buffer.alloc(92 + Math.ceil(bits / (8*block)) * block);
  const chunk = (offset,id,size) => {
    buf.write(id,offset,'ascii');
    buf.writeBigUInt64LE(BigInt(size),offset+4);
  };
  chunk(0,'DSD ',28);
  buf.writeBigUInt64LE(BigInt(buf.length),12);
  chunk(28,'fmt ',52);
  [1,0,1,1,hz,1].forEach((v,i) => buf.writeUInt32LE(v,40+i*4));
  buf.writeBigUInt64LE(BigInt(bits),64);
  buf.writeUInt32LE(block,72);
  chunk(80,'data',buf.length-80);
  let residual = 0, k=0;
  const starts = onsets.map(ms => Math.round(ms * hz / 1000));
  for (let i=0;i<(buf.length-92)*8;i++) {
    if(k<starts.length && i>=starts[k]+hz*.04) k++;
    if(k<starts.length && i>=starts[k]) residual += chirp((i-starts[k])/hz,k,false);
    if(residual>=0) {
      buf[92+(i>>3)] |= 1 << (i&7);
      residual--;
    } else residual++;
  }
  return buf;
}

// Onset at the decoder output, before any device/display delay. Keep both
// nominal and decoded times: raw AAC and WMA may have non-zero priming.
function inspect(name, codec, hz, channels, attrs={}) {
  const {format,streams} = probe(name,['-show_format','-show_streams']);
  const s = streams.find(x => x.codec_type === 'audio');
  assert.equal(s.codec_name,codec,name);
  if(hz) assert.equal(+s.sample_rate,hz,name);
  assert.equal(s.channels,channels,name);
  const hasCover = streams.some(x => x.disposition?.attached_pic);
  if(attrs.cover) assert(hasCover,name + ' lost its embedded picture');
  const audio = ff(['-i',name,'-map','0:a:0','-ac','1','-ar',String(rate),'-f','f32le','pipe:1']);
  const length = audio.length / 4;
  const reference = attrs.onsetsMs ?? onsets;
  const decoded = reference.map(ms => {
    const start = Math.max(0,Math.round((ms-100)*48));
    for(let j=start;j<Math.min(length,Math.round((ms+100)*48));j++) {
      if(Math.abs(audio.readFloatLE(j*4)) > .065) return +(j/48).toFixed(3);
    }
    throw new Error('Missing decoded pulse ' + ms + ' ms in ' + name);
  });
  const offsets=decoded.map((x,i)=>x-reference[i]);
  assert(Math.max(...offsets)-Math.min(...offsets) < 2, 'Unexpected intra-file drift in ' + name);
  const durationMs = +(length/48).toFixed(3);
  assert(Math.abs(durationMs-(attrs.nominalDurationMs??12000)) < 120, name);
  const tags = Object.fromEntries(Object.entries({...s.tags,...format.tags})
    .filter(([k])=>/^(title|artist|album|date|genre|track|replaygain.*|lyrics.*)$/i.test(k))
    .map(([k,v])=>[k.toLowerCase(),v]));
  const row = {
    ...describe(name), ...attrs, container:format.format_name, codec, channels,
    sampleRateHz:+s.sample_rate, bitsPerSample:+s.bits_per_raw_sample || +s.bits_per_sample || null,
    sampleFormat:s.sample_fmt, bitRate:+s.bit_rate || +format.bit_rate || null, tags, hasCover,
    decoderDurationMs:durationMs, decoderOnsetsMs:decoded, firstOffsetMs:+(decoded[0]-reference[0]).toFixed(3),
  };
  if(attrs.vbr) {
    const { packets } = probe(name,['-select_streams','a:0','-show_entries','packet=size']);
    row.frameSizes = [...new Set(packets.map(x=>+x.size))].sort((a,b)=>a-b);
    assert(row.frameSizes.length>2,'Need more than MP3 padding variation for VBR');
  }
  manifest.media.push(row);
  return row;
}

function midiReference(warp) {
  const name = warp ? 'pair/drift.mid' : 'pair/pulse.mid';
  // Anchors are [audioMs, midiMs]. In the warped take, MIDI runs at
  // relative speeds 1, 1.05 and .975, independently of its tempo changes.
  const anchors = warp ? [[200,0],[4200,4000],[8200,8200],[11600,11515]] : [[200,0],[11600,11400]];
  const time = ms => !warp || ms<=4200 ? ms-200 : ms<=8200 ? 4000+(ms-4200)*1.05 : 8200+(ms-8200)*.975;
  const tick = ms => {
    const t=time(ms);
    return Math.round(!warp || t<=4000 ? t*2 : t<=8200 ? 8000+t-4000 : 12200+(t-8200)*2);
  };
  const tempoMap = [{tick:0,us:500000}];
  const sigMap = [{tick:0,num:4,den:4}];
  if(warp) {
    tempoMap.push({tick:8000,us:1000000},{tick:12200,us:500000});
    sigMap.push({tick:8000,num:5,den:4},{tick:12200,num:3,den:8});
  }
  const notes=onsets.map((ms,i)=>({midi: i%2 ? 38 : 36, vel: i%3 ? 85 : 115, start:tick(ms),end:tick(ms+40)}));
  const bytes=encodeMidi([{name:'Calibration', ch:9, notes}],{division:1000,format:0,tempoMap,sigMap});
  const song=buildSong(parseMidi(bytes,{strict:true}));
  const midiOnsetsMs=onsets.map(time);
  assert.equal(song.tracks[0].notes.length,onsets.length);
  song.tracks[0].notes.forEach((n,i)=>{
    assert(Math.abs(song.baseSec(n.start)*1000-midiOnsetsMs[i]) < .01);
    assert(Math.abs(song.baseSec(n.end)*1000-time(onsets[i]+40)) < .01);
  });
  auxiliary(name,bytes,'MIDI');
  manifest.links.push({audio:'pair/pulse.wav', midi:name, anchors, midiOnsetsMs, tempoMap, sigMap});
}

function build() {
  fs.mkdirSync(root); // never replace an existing output or a user's files
  manifest.tools = ['ffmpeg','ffprobe'].map(exe=>tool(exe,['-version']).toString().split(/\r?\n/)[0]);
  const encoders = new Set([...tool('ffmpeg',['-hide_banner','-encoders']).toString()
    .matchAll(/^\s*A\S+\s+(\S+)\s+/gm)].map(m=>m[1]));
  const source = pcm();
  const src = ['-f','f32le','-ar',String(rate),'-ac','2','-i','pipe:0'];
  const bars = 'tags/cover.png';
  fs.mkdirSync(path.dirname(file(bars)),{recursive:true});
  ff(['-f','lavfi','-i','smptebars=size=192x192:rate=1','-frames:v','1',bars]);
  manifest.sidecars.push({...describe(bars),type:'calibration test card'});
  function encode(name,encoder,codec,hz,channels,opts=[],attrs={},input=source) {
    if (!encoders.has(encoder)) {
      manifest.missing.push({file:name,reason:'absent FFmpeg encoder',encoder});
      return;
    }
    fs.mkdirSync(path.dirname(file(name)),{recursive:true});
    const pic = attrs.cover ? ['-i',bars,'-map','0:a:0','-map','1:v:0','-c:v','copy','-disposition:v','attached_pic'] : [];
    const metadata = attrs.requestedTags ? Object.entries(attrs.requestedTags).flatMap(([k,v])=>['-metadata',k+'='+v]) : [];
    ff([...src,...pic,'-ar',String(hz),'-ac',String(channels),'-c:a',encoder,...metadata,...opts,name],input);
    return inspect(name,codec,hz,channels,attrs);
  }
  const wav = encode('pair/pulse.wav','pcm_s24le','pcm_s24le',48000,2);
  assert.equal(wav.bitsPerSample,24);
  assert(wav.decoderOnsetsMs.every((v,i)=>Math.abs(v-onsets[i])<1));
  midiReference(false);
  midiReference(true);
  const tags = {...meta,lyrics:timedText};
  const mp3 = encode('tags/脉冲 VBR.mp3','libmp3lame','mp3',44100,2,['-q:a','3','-id3v2_version','3'],
    {vbr:true,cover:true,requestedTags:tags});
  if(mp3) {
    assert.equal(mp3.tags.title,meta.title);
    assert.equal(mp3.tags.lyrics,timedText);
  }
  const flac = encode('tags/高解析.flac','flac','flac',96000,2,['-sample_fmt','s32','-compression_level','5'],
    {cover:true,requestedTags:{...meta,track:'1/3',title:'高解析'}});
  if(flac) assert.equal(flac.bitsPerSample,24);
  encode('matrix/mono-22k.wav','pcm_s16le','pcm_s16le',22050,1);
  encode('matrix/float.wav','pcm_f32le','pcm_f32le',48000,2);
  encode('matrix/surround-5.1.flac','flac','flac',48000,6,
    ['-af','pan=5.1|FL=c0|FR=c1|FC=0.5*c0+0.5*c1|LFE=0.2*c0|BL=0.3*c1|BR=0.3*c0','-sample_fmt','s16']);
  encode('matrix/stereo.m4a','aac','aac',44100,2,['-b:a','160k','-movflags','+faststart']);
  encode('matrix/raw.aac','aac','aac',48000,2,['-b:a','160k','-f','adts']);
  encode('matrix/book.m4b','aac','aac',32000,1,['-b:a','80k','-f','ipod']);
  encode('matrix/lossless.m4a','alac','alac',48000,2,['-sample_fmt','s32p']);
  encode('matrix/vorbis.ogg','libvorbis','vorbis',44100,2,['-q:a','5']);
  encode('matrix/voice.opus','libopus','opus',48000,1,['-b:a','80k']);
  encode('matrix/opus.ogg','libopus','opus',48000,2,['-b:a','160k','-f','ogg']);
  encode('matrix/pcm.aiff','pcm_s24be','pcm_s24be',44100,2);
  encode('matrix/archive.wma','wmav2','wmav2',44100,2,['-b:a','128k']);
  encode('matrix/packed.wv','wavpack','wavpack',48000,2,['-sample_fmt','s16p']);
  encode('matrix/core.caf','pcm_s16le','pcm_s16le',44100,2);
  encode('matrix/theater.dts','dca','dts',48000,2,['-strict','-2','-b:a','768k','-f','dts']);
  encode('matrix/monkey.ape','ape','ape',44100,2);
  write('matrix/one-bit.dsf',makeDSF());
  inspect('matrix/one-bit.dsf','dsd_lsbf_planar',null,1,{dsdBitsPerSecond:2822400,dsdBitsPerSample:1});

  // Split inside a sweep, so a gap or double output leaves a measurable scar.
  const splitMs=6020, cut=splitMs*48*8;
  const a=encode('gapless/01.wav','pcm_s24le','pcm_s24le',48000,2,[],
    {onsetsMs:onsets.filter(v=>v<splitMs),nominalDurationMs:splitMs},source.subarray(0,cut));
  const b=encode('gapless/02.wav','pcm_s24le','pcm_s24le',48000,2,[],
    {onsetsMs:[0,...onsets.filter(v=>v>=splitMs).map(v=>v-splitMs)],nominalDurationMs:12000-splitMs},source.subarray(cut));
  const raw = x=>ff(['-i',x.file,'-c:a','pcm_s24le','-f','s24le','pipe:1']);
  assert(Buffer.concat([raw(a),raw(b)]).equals(raw(wav)));
  manifest.gapless = { parts:[a.file,b.file], splitMs, target:wav.file, samplesIdentical:true };

  const deep='paths/'+('有空格的中文目录 现场校准 波形与时间轴 轻重拾音/').repeat(11)+'重复名.wav';
  const clone = (name,from,props) => {
    write(name,fs.readFileSync(file(from.file)));
    const rec={...from,...describe(name),...props};
    assert.equal(rec.sha256,from.sha256);
    manifest.media.push(rec);
  };
  clone('paths/甲/重复名.wav',wav,{duplicateOf:wav.file});
  clone(deep,b,{duplicateOf:b.file,minPathLength:deep.length});
  clone('paths/错后缀.mp3',a,{duplicateOf:a.file,expectedContainer:'wav'});
  // A fresh 12-second take with a different fingerprint, not just a rename.
  const alternate = Buffer.from(source);
  for(let i=0;i<alternate.length;i+=4) alternate.writeFloatLE(alternate.readFloatLE(i)*.8,i);
  encode('paths/乙/重复名.wav','pcm_s24le','pcm_s24le',48000,2,[],{distinctFrom:wav.file},alternate);
  auxiliary('tags/高解析.lrc','\ufeff[ar:FuFumidi QA]\n[ti:高解析]\n'+timedText+'\n','sidecar LRC');
  auxiliary('pulse.cue',[
    'PERFORMER "FuFumidi QA"','TITLE "脉冲分轨"','FILE "pair/pulse.wav" WAVE',
    '  TRACK 01 AUDIO','    TITLE "开头"','    INDEX 01 00:00:00',
    '  TRACK 02 AUDIO','    TITLE "中段"','    INDEX 01 00:04:15',
    '  TRACK 03 AUDIO','    TITLE "结尾"','    INDEX 01 00:08:15','',
  ].join('\r\n'),'CUE');
  manifest.cue={file:'pulse.cue',source:wav.file,startsMs:[0,4200,8200],endMs:12000};
  const playlist=['gapless/01.wav','gapless/02.wav','pair/pulse.wav','gapless/01.wav'];
  auxiliary('local.m3u',['#EXTM3U',...playlist,''].join('\r\n'),'M3U');
  auxiliary('local.pls',['[playlist]',...playlist.map((n,i)=>'File'+(i+1)+'='+n),'NumberOfEntries=4','Version=2',''].join('\r\n'),'PLS');
  const utf8Playlist=[...(flac?[flac.file]:[]),...(mp3?[mp3.file]:[]),wav.file];
  auxiliary('本地.m3u8',['\ufeff#EXTM3U',...utf8Playlist,''].join('\n'),'M3U8');
  manifest.playlists={'local.m3u':playlist,'local.pls':playlist,'本地.m3u8':utf8Playlist};
  for (const [name,data] of [
    ['bad/empty.flac',Buffer.alloc(0)],
    ['bad/no-stream.m4a',Buffer.from('invalid audio file')],
    ['bad/truncated.wav',fs.readFileSync(file(wav.file)).subarray(0,26)],
  ]) {
    auxiliary(name,data,'invalid audio');
    assert.throws(()=>ff(['-i',name,'-map','0:a:0','-f','null','-']),
      e=>Number.isInteger(e.status) && e.status!==0 && e.stderr.length>0);
  }
  manifest.totalBytes=[...manifest.media,...manifest.sidecars].reduce((n,x)=>n+x.bytes,0);
  assert(manifest.totalBytes < limit);
  write('manifest.json',JSON.stringify(manifest,null,2)+'\n');
}

function verify() {
  const m=JSON.parse(fs.readFileSync(file('manifest.json'),'utf8'));
  assert.equal(m.version,1);
  let bytes=0;
  for(const f of [...m.media,...m.sidecars]) {
    const info=describe(f.file);
    assert.equal(info.sha256,f.sha256,f.file+' changed');
    assert.equal(info.bytes,f.bytes);
    bytes+=info.bytes;
  }
  assert.equal(bytes,m.totalBytes);
  assert(bytes+fs.statSync(file('manifest.json')).size<limit);
  console.log(JSON.stringify({media:m.media.length,sidecars:m.sidecars.length,bytes,missing:m.missing,links:m.links.length,appPlayback:m.appPlayback}));
}
if(!option) build();
verify();
