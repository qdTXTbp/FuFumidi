import { videoProgressReporter } from './video-progress.js';
import { VIDEO_BLACK } from './palette.js';
import { pickVideoCodec, waitEncoder } from './video_codec.js';
import { fitsVideoFrame } from './viz/video-frame.js';
import { videoWav } from './export_audio.js';
import { midiSourceTime } from './sample_midi.js';
import { renderSamplePattern } from './sample_render.js';

// Real-time and offline playback share the same absolute clock. Rests, gated
// tails and missing source time show a black frame, never the previous trigger.
export function videoAt(event, elapsed, pattern, duration) {
  if (!event || elapsed < 0 || elapsed >= event.length) return null;
  const link = pattern.video;
  const pad = link?.pads[event.pad];
  const anchor = (pad?.startMs == null ? event.offset : pad.startMs / 1000) + (link?.offsetMs || 0) / 1000;
  const rate = pattern.fit ? event.source / event.length : event.speed;
  const phase = pad?.freeze ? 0 : event.hold != null ? midiSourceTime(event,elapsed) : elapsed * rate;
  const offset = pattern.reverse ? Math.max(0,event.source - phase - .0001) : phase;
  const position = anchor + offset * (pad?.speed || 1);
  return position >= 0 && position < duration ? position : null;
}

export function videoTimeline(plan) {
  let furthest = 0;
  const activeUntil = plan.events.map(e => furthest = Math.max(furthest,e.start+e.length));
  return position => {
    let lo = 0, hi = plan.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (plan.events[mid].start <= position) lo = mid + 1;
      else hi = mid;
    }
    // Most recent active note wins. Fall back to the held voice beneath
    // shorter notes in a chord, and show black after the final release.
    for (let i = lo-1; i >= 0 && activeUntil[i] > position; --i) {
      const event = plan.events[i];
      if (event.start + event.length > position) return event;
    }
    return undefined;
  };
}

function seek(video, target, signal) {
  if (Math.abs(video.currentTime - target) < .00001 && video.readyState >= 2 && !video.seeking)
    return Promise.resolve();
  return new Promise((resolve,reject) => {
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error('video-seek-failed')); };
    const timer = setTimeout(fail,15000);
    function cleanup() {
      clearTimeout(timer);
      video.removeEventListener('seeked',done);
      video.removeEventListener('error',fail);
      signal.removeEventListener('abort',fail);
    }
    video.addEventListener('seeked',done);
    video.addEventListener('error',fail);
    signal.addEventListener('abort',fail);
    try { video.currentTime = target; } catch { fail(); }
  });
}

async function jpeg(canvas) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',.94));
  if (!blob) throw new Error('video-encode-failed');
  return new Uint8Array(await blob.arrayBuffer());
}


export async function exportSampleMovie({bridge,video,plan,buffer,name,fps,height,signal,progress}) {
  const check = () => {
    if (signal.aborted) throw new Error('aborted');
  };
  const longEdge = Math.round(height * 16 / 9);
  if (!fitsVideoFrame(longEdge,height)) throw new Error('视频分辨率超出范围，最高支持 1080P');
  const audio = await renderSamplePattern(buffer,plan);
  check();
  const wav = await videoWav(audio, p => { check(); progress(p * 10); });
  const portrait = video.videoWidth < video.videoHeight;
  const cv = document.createElement('canvas');
  cv.width = portrait ? height : longEdge;
  cv.height = portrait ? longEdge : height;
  const ctx = cv.getContext('2d',{alpha:false});
  const scale = Math.min(cv.width / video.videoWidth,cv.height / video.videoHeight);
  const w = video.videoWidth * scale, h = video.videoHeight * scale;
  const count = Math.max(1,Math.ceil(audio.duration * fps));
  const bitrate = height >= 1080 ? 10000000 : 6000000;
  const codec = await pickVideoCodec(cv.width,cv.height,fps,bitrate);
  const locate = videoTimeline(plan);
  check();
  const begin = await bridge.videoExportBegin({container:codec ? 'h264' : 'mjpeg',width:cv.width,height:cv.height,
    estimatedBytes:Math.ceil((codec?.config.bitrate || bitrate) * count / fps / 8)});
  if (!begin?.ok || !begin.id) throw new Error(begin?.error || 'video-export-failed');
  let encoder = null, fault, completed = false;
  const report = videoProgressReporter(bridge, begin);
  let chunks = [], bytes = 0;
  function append(block) { chunks.push(block); bytes += block.length; }
  async function flush() {
    if (!bytes) return;
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const block of chunks) { data.set(block,offset); offset += block.length; }
    chunks = [];
    bytes = 0;
    const result = await bridge.videoExportWrite(begin.id,data);
    if (!result?.ok) throw new Error(result?.error || 'video-write-failed');
  }
  try {
    await report(10);
    if (codec) {
      encoder = new VideoEncoder({
        output(chunk) {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          append(data);
        },
        error(err) { fault = err; },
      });
      encoder.configure(codec.config);
    }
    let previous;
    for (let i = 0; i < count; ++i) {
      check();
      if (fault) throw fault;
      const t = i / fps;
      const e = locate(t);
      const target = videoAt(e,t - (e?.start || 0),plan.pattern,video.duration);
      if (target !== previous) {
        ctx.fillStyle = VIDEO_BLACK;
        ctx.fillRect(0,0,cv.width,cv.height);
        if (target != null) {
          await seek(video,target,signal);
          check();
          ctx.drawImage(video,(cv.width-w)/2,(cv.height-h)/2,w,h);
        }
        previous = target;
      }
      if (encoder) {
        const frame = new VideoFrame(cv,{timestamp:Math.round(i*1e6/fps),duration:Math.round(1e6/fps)});
        try { encoder.encode(frame,{keyFrame:i % (2*fps) === 0}); } finally { frame.close(); }
        const waiting = performance.now();
        while (encoder.encodeQueueSize > 8 && !fault) {
          check();
          if (performance.now() - waiting > 15000) throw new Error('video-encoder-timeout');
          await waitEncoder(encoder,300);
        }
      } else append(await jpeg(cv));
      if (bytes >= 4 * 1024 * 1024) await flush();
      const percent = 10 + 87 * (i + 1) / count;
      progress(await report(percent));
    }
    await encoder?.flush();
    if (fault) throw fault;
    await flush();
    check();
    progress(98);
    await report(98);
    const saved = await bridge.videoExportEnd({
      id:begin.id, fps, duration:audio.duration, audio:wav, name, saveCopy:true,
    });
    completed = !!saved?.ok || !!saved?.canceled;
    return saved;
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close();
    if (!completed) await bridge.videoExportAbort(begin.id).catch(()=>{});
    cv.width = cv.height = 1;
  }
}
