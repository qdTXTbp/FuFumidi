// The rendered PCM is authoritative. Use absolute rational frame boundaries
// for encoding, display and QA, including when N is not divisible by fps.
export function videoClockFor({length, sampleRate}, fps, denominator=1) {
  if (![length,sampleRate,fps,denominator].every(n=>Number.isSafeInteger(n)&&n>0) ||
      !Number.isSafeInteger(length*fps) || fps>denominator*sampleRate) throw new RangeError('video-clock');
  const span=sampleRate*denominator;
  const frames=Math.ceil(length*fps/span);
  const seconds=length/sampleRate;
  const at=i=>Math.min(i*denominator/fps,seconds);
  const pts=i=>Math.round(at(i)*1e6);
  return Object.freeze({frames,seconds,at,
    frame(i) {
      if (!Number.isInteger(i)||i<0||i>=frames) throw new RangeError('video-frame');
      const timestamp=pts(i);
      return {timestamp,duration:pts(i+1)-timestamp};
    },
  });
}

// A queued encoder can empty between a size check and event registration.
// Recheck on a short timeout as well, so cancellation never needs another frame.
export async function drainVideoQueue(encoder, wait, check, now=()=>performance.now()){
  if (encoder.encodeQueueSize<4) return;
  const start=now();
  while(encoder.encodeQueueSize>2){
    check();
    if(now()-start>15000) throw new Error('video-encoder-timeout');
    await wait(encoder,100);
  }
  check();
}
