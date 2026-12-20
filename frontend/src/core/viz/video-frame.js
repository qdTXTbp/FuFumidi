// Keep the long edge selected by the user. All pixel dimensions must be
// even for YUV 4:2:0. The 16:10 template adds a strip below a 16:9 scene.
export function videoFrameSize(res, template) {
  const width = {'1280x720':1280,'1920x1080':1920,'2560x1440':2560,'3840x2160':3840}[res];
  const w = Number.isFinite(width) ? width : 1280;
  const h = w * 9/16;
  if (template === 'portrait') return {w:h,h:w};
  return {w,h:template === 'subtitle' ? w * 10/16 : h};
}

export function videoSceneHeight(width, height, template) {
  return template === 'subtitle' ? Math.min(height,width*9/16) : height;
}
