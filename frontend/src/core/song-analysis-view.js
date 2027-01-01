import { packAnalysis, summarizeSong } from './song-analysis.js';

export async function analyzeForView(song, signal, makeWorker = () =>
  new Worker(new URL('./song-analysis.worker.js', import.meta.url), {type:'module'}), harmony = false) {
  if (signal.aborted) return null;
  if (!harmony && song.tracks.reduce((n,tr) => n+tr.notes.length,0) < 4096 && song.totalTicks < 2048 * (song.tpb||480)) {
    return summarizeSong(song);
  }
  const packet = await packAnalysis(song, signal);
  if (!packet || signal.aborted) return null;
  if (harmony) Object.assign(packet,{harmony:true,playbackTailStart:song.playbackTailStart,fileEndTick:song.fileEndTick,bars:song.bars});
  let worker, cancel;
  try {
    worker = makeWorker();
    return await new Promise((resolve, reject) => {
      cancel = () => resolve(null);
      signal.addEventListener('abort', cancel, {once:true});
      worker.onmessage = ({data}) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.onmessageerror = worker.onerror = () => reject(new Error('analysis worker unavailable'));
      worker.postMessage(packet,packet.tracks.map(tr => tr.values.buffer));
    });
  } catch (err) {
    if (signal.aborted) return null;
    // A missing worker in restricted webviews should not disable the page.
    console.warn('[analysis] local fallback',err);
    if (harmony) throw err;
    return summarizeSong(song);
  } finally {
    if (cancel) signal.removeEventListener('abort',cancel);
    worker?.terminate();
  }
}
