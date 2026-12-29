// Keep imported/older settings usable. Unknown values default to 720p.
export function videoResolution(res) {
  const key = String(res ?? '').trim().toLowerCase();
  const dimensions = /^(\d+)\s*[x×]\s*(\d+)$/.exec(key);
  if (dimensions && Math.max(+dimensions[1], +dimensions[2]) >= 1920) return '1920x1080';
  if (/^(?:[248]k|1080p|1440p|2160p|4320p)$/.test(key)) return '1920x1080';
  return '1280x720';
}

export function fitsVideoFrame(w, h) {
  return Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 &&
    !(w % 2 || h % 2) && Math.max(w,h) <= 1920 && Math.min(w,h) <= 1080;
}

// All dimensions are even for YUV 4:2:0. The 16:10 preset reserves a
// subtitle strip below the full 16:9 scene, staying inside the 1080p frame.
export function videoFrameSize(res, template) {
  const high = videoResolution(res) === '1920x1080';
  const w = high ? (template === 'subtitle' ? 1728 : 1920) : 1280;
  const h = w * 9/16;
  if (template === 'portrait') return {w:h,h:w};
  return {w,h:template === 'subtitle' ? w * 10/16 : h};
}

export function videoSceneHeight(width, height, template) {
  return template === 'subtitle' ? Math.min(height,width*9/16) : height;
}
