// Keep CSS hit geometry independent of DPR, zoom and the backing texture.
// The long and short edges are bounded independently, including portrait.
export function surfaceScale(w,h,requested=1) {
  if(!(w>0&&h>0))return 1;
  const ratio=Number.isFinite(requested)&&requested>0?requested:1;
  return Math.min(ratio,1920/Math.max(w,h),1080/Math.min(w,h));
}
export function surfaceSize(w,h,requested=1){
  const scale=surfaceScale(w,h,requested);
  return {w:Math.max(1,Math.floor(w*scale)),h:Math.max(1,Math.floor(h*scale))};
}
