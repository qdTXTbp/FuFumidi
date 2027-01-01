// The MP4 container can be much smaller or larger than its target bitrate.
// Send the actual render percentage independently of 4 MiB encoder batches.
// Older desktop bridges that do not advertise support keep their old writes.
export function videoProgressReporter(bridge, stream, now = () => performance.now()) {
  let previous = -1, sentAt = -Infinity;
  return async percent => {
    if (!Number.isFinite(percent)) return Math.max(0, previous);
    const value = Math.min(99, Math.max(0, Math.round(percent)));
    if (!stream?.frameProgress) return value;
    const time = now();
    if (value <= previous || (value < 97 && time - sentAt < 100)) return previous;
    sentAt = time;
    previous = value;
    const reply = await bridge.videoExportWrite(stream.id, null, value);
    if (reply?.canceled) throw new DOMException('Video export cancelled', 'AbortError');
    if (!reply?.ok) throw new Error(reply?.error || 'video-write-failed');
    return value;
  };
}

export function frameProgress(fraction) {
  return 20 + Math.round(Math.max(0, Math.min(1, Number(fraction) || 0)) * 77);
}
