// Offline synths round up to full samples. The tiny error in an expression
// like (5.4 - 3.4) * 44100 can become one entire extra video frame. Use the
// same half-open interval for both WAV and PTS. Do not re-offset an already
// sliced source, add samples to a short buffer, or copy the whole recording.
export function videoPcmWindow(buffer, startSec, endSec) {
  const { sampleRate, numberOfChannels } = buffer || {};
  if (![sampleRate, numberOfChannels, buffer?.length].every(n => Number.isSafeInteger(n) && n > 0) ||
      typeof buffer.getChannelData !== 'function' || !Number.isFinite(startSec) || startSec < 0 ||
      !Number.isFinite(endSec) || endSec <= startSec || endSec * sampleRate > Number.MAX_SAFE_INTEGER) {
    throw new RangeError('video-pcm-range');
  }
  // Snap only floating-point noise around exact sample boundaries. A true
  // fractional tail, even one shorter than half a sample, still rounds up.
  const span = (endSec - startSec) * sampleRate;
  const nearest = Math.round(span);
  const tolerance = 4 * Number.EPSILON * endSec * sampleRate;
  const length = Math.max(1, Math.abs(span - nearest) <= tolerance ? nearest : Math.ceil(span));
  if (length >= buffer.length) return buffer;
  const channels = Array.from({ length:numberOfChannels }, (_, i) => buffer.getChannelData(i).subarray(0, length));
  return {
    sampleRate, numberOfChannels, length, duration:length / sampleRate,
    getChannelData(index) { return channels[index]; },
  };
}
