// ============================================================
// V0.2 压缩音频编码（main/audio-encode.js）
// ============================================================
// 渲染进程只产 WAV 母版（core/export_audio.js 的 encodeWav），压缩格式在主进程用
// **包内 ffmpeg** 转码后再交给 writeExport 落盘。ffmpeg 的定位沿用 main/video.js 的做法：
// 通过 imageio_ffmpeg.get_ffmpeg_exe() 拿可执行文件，不硬编码版本号/系统 PATH。
//
// 为什么放在主进程：渲染进程没有编码库，也不该为 MP3/FLAC/OGG 引入 WASM 依赖；
// 而安装包本来就有 imageio-ffmpeg（MP4 导出已依赖它），实测包含
// libmp3lame / flac / libvorbis / libopus 四个编码器。
//
// ⚠️ COMPRESSED_FORMATS 与 frontend/src/core/export_options.js 的 codec 字段是两份表，
//    frontend/tests/audio-encode.test.js 有一条一致性断言，改格式时两边都要动。
'use strict';
const {directMediaPath}=require('./direct-media-path');
const fs = require('fs');
const path = require('path');
const Paths = require('./paths');
const {mediaSpaceBudget} = require('./runtime-budget');
const MiB = 1024 ** 2;

const COMPRESSED_FORMATS = Object.freeze({
  flac: Object.freeze({ ext: 'flac', args: ['-c:a', 'flac', '-compression_level', '5'] }),
  mp3: Object.freeze({ ext: 'mp3', args: ['-c:a', 'libmp3lame', '-b:a', '320k'] }),
  ogg: Object.freeze({ ext: 'ogg', args: ['-c:a', 'libvorbis', '-q:a', '6'] }),
});

function isCompressedFormat(id) {
  return Object.prototype.hasOwnProperty.call(COMPRESSED_FORMATS, String(id || ''));
}
function extFor(id) {
  const s = COMPRESSED_FORMATS[String(id || '')];
  return s ? s.ext : 'wav';
}

/** 纯函数：ffmpeg 参数。未知/非压缩格式返回 null（调用方直接落 WAV）。 */
function ffmpegArgs(format, input, output, ceiling) {
  const spec = COMPRESSED_FORMATS[String(format || '')];
  if (!spec) return null;
  // Leave one byte beyond the acceptance ceiling. FFmpeg can exit with
  // status zero at its file-size limit; never publish that truncated file.
  const limit=ceiling==null?[]:['-fs',String(ceiling+1)];
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', input].concat(spec.args, limit, [output]);
}

// WAV masters can carry BEXT/LIST metadata before their sample payload.
// Read only chunk headers and derive a per-job budget from whole frames.
function encodeCeiling(input,format,maxBytes=Number.MAX_SAFE_INTEGER) {
  const cap=n=>Math.min(maxBytes,Math.ceil(n)+MiB);
  if(input.length>=44 && input.toString('latin1',0,4)==='RIFF' && input.toString('latin1',8,12)==='WAVE'){
    let hz,step,channels;
    for(let at=12,i=0;at+8<=input.length && i<4096;i++){
      const kind=input.toString('latin1',at,at+4),size=input.readUInt32LE(at+4),start=at+8;
      if(start+size>input.length)break;
      if(kind==='fmt ' && size>=16){
        channels=input.readUInt16LE(start+2);
        hz=input.readUInt32LE(start+4);
        step=input.readUInt16LE(start+12);
        const type=input.readUInt16LE(start),bits=input.readUInt16LE(start+14);
        if(![1,3,0xfffe].includes(type) || !channels || !hz || !step || step!==channels*bits/8)break;
      }else if(kind==='data' && step && size && !(size%step)){
        const frames=size/step,seconds=frames/hz,metadata=input.length-size;
        // MP3 is fixed at 320 kbit/s. For FLAC and Vorbis allow a PCM-sized
        // payload plus block overhead, even on poorly compressible material.
        if(format==='mp3')return cap(metadata+(seconds+1)*40000);
        const pcm=frames*Math.max(step,channels*2);
        return cap(metadata+Math.max(pcm*1.125,format==='ogg'?seconds*channels*65536:0));
      }
      at=start+size+(size&1);
    }
  }
  // Keep compatibility with old non-canonical masters. They still receive
  // a finite bound based on the supplied bytes and the export writer limit.
  return cap(input.length*2);
}

/** 纯函数：内联 Python 代码（与 main/video.js 同款：imageio_ffmpeg 定位 + JSON 回传结果） */
function buildPyCode(args) {
  return 'import json, subprocess\n' +
    'import imageio_ffmpeg\n' +
    'ff = imageio_ffmpeg.get_ffmpeg_exe()\n' +
    'r = subprocess.run([ff] + ' + JSON.stringify(args) + ', capture_output=True)\n' +
    "print(json.dumps({'ok': r.returncode == 0, 'err': (r.stderr or b'').decode('utf-8', 'replace')[-400:]}))";
}

/**
 * 把 WAV 母版字节转成压缩格式字节。
 * @param {{bytes:Buffer|Uint8Array, format:string, runEngineInline?:Function,
 *          parsePyJson?:Function, tmpDir?:string, maxBytes?:number}} o
 * @returns {Promise<{ok:boolean, bytes?:Buffer, error?:string}>}
 */
async function encodeAudio(o = {}) {
  const format = String(o.format || '');
  if (!isCompressedFormat(format)) return { ok: false, error: '未支持的压缩格式：' + format };
  const input = Buffer.isBuffer(o.bytes) ? o.bytes : Buffer.from(o.bytes || []);
  if (!input.length) return { ok: false, error: '没有可编码的 WAV 数据' };
  if (typeof o.runEngineInline !== 'function') {
    return { ok: false, error: '引擎运行时未就绪，无法导出 ' + format.toUpperCase() };
  }
  const parse = typeof o.parsePyJson === 'function' ? o.parsePyJson : require('./py-util').parsePyJson;

  const dir = o.tmpDir || path.join(Paths.tempDir(), 'fufumidi-audio-encode');
  const stem = Date.now() + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 10);
  const wavPath = path.join(dir, stem + '.wav');
  const outPath = path.join(dir, stem + '.' + extFor(format));
  const ceiling=encodeCeiling(input,format,o.maxBytes);
  const held=[];
  let reservation;
  function claim(file){
    const fd=fs.openSync(file,'wx+',0o600);
    held.push({file,fd});
    return fd;
  }
  function written(){
    return held.reduce((sum,item)=>sum+fs.fstatSync(item.fd).size,0);
  }
  function owns(fd,file){
    const handle=fs.fstatSync(fd),actual=fs.lstatSync(file,{throwIfNoEntry:false});
    return actual?.isFile() && actual.nlink===1 && handle.dev===actual.dev && handle.ino===actual.ino;
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    if(!directMediaPath(dir,fs.realpathSync.native(dir)))throw Error('音频缓存路径无效');
    reservation=mediaSpaceBudget()(dir,input.length+ceiling+1,written);
    const master=claim(wavPath),encoded=claim(outPath);
    fs.writeFileSync(master, input);
    reservation.check();
    const rr = await o.runEngineInline(buildPyCode(ffmpegArgs(format, wavPath, outPath,ceiling)));
    const d = parse(rr && rr.out);
    if (!d || !d.ok) {
      return { ok: false, error: (d && d.err) || (rr && String(rr.out || '').slice(-400)) || 'ffmpeg 转码失败' };
    }
    if (!owns(encoded,outPath)) return { ok: false, error: 'ffmpeg 未产出文件：' + extFor(format) };
    if (fs.fstatSync(encoded).size>ceiling) return {ok:false,error:'音频编码结果超出容量上限'};
    const bytes = fs.readFileSync(encoded);
    if (!bytes.length) return { ok: false, error: 'ffmpeg 产出了空文件' };
    return { ok: true, bytes };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    for(const {file,fd} of held){
      try{if(owns(fd,file))fs.unlinkSync(file);}catch{}
      finally{try{fs.closeSync(fd);}catch{}}
    }
    reservation?.release();
  }
}

module.exports = {
  COMPRESSED_FORMATS, isCompressedFormat, extFor,
  ffmpegArgs, buildPyCode, encodeAudio, encodeCeiling,
};
