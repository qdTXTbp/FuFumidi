import { detectHarmony } from './chord_track.js';
import { summarizeSong, unpackAnalysis } from './song-analysis.js';

self.onmessage = ({data}) => {
  try {
    const song = unpackAnalysis(data);
    if (data.harmony) return self.postMessage(detectHarmony(song));
    const result = summarizeSong(song);
    self.postMessage(result,[result.stats.onsets.buffer]);
  } catch (error) {
    self.postMessage({error:String(error)});
  }
};
