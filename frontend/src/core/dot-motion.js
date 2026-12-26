// User-supplied 8 × 11 atlas. Empty cells are not frames. Both Canvas and
// the desktop companion pick from this table without slicing or cloning it.
export const DOT_ATLAS = new URL('../assets/recital/dot.png', import.meta.url).href;
export const DOT_FRAME = Object.freeze({ width:192, height:208, cols:8, rows:11 });
export const DOT_COUNTS = Object.freeze([7,8,8,4,5,8,6,6,6,8,8]);
const motions = Object.freeze({
  idle:    [0, [0,0,0,0,0,0,0,0,0,0,0,0,1,2,3,4,5,6,0,0,0,0,0,0], 120],
  right:   [1, [0,1,2,3,4,5,6,7], 90],
  left:    [2, [0,1,2,3,4,5,6,7], 90],
  wave:    [3, [0,1,2,3,2,1,2,3,2,1,0], 95],
  jump:    [4, [0,1,2,3,3,4,0], 95],
  failed:  [5, [0,1,2,3,4,5,6,7], 98],
  waiting: [6, [0,1,2,3,4,5,4,3,2,1], 145],
  conduct: [7, [3,4,5,0,1,2], 116],
  review:  [8, [0,1,2,3,4,5,4,3,2,1], 150],
  bow:     [5, [1,2,3,4,4,3,2,1,0], 105],
});

export function dotFrame(action, ms=0, {reduce=false, cycle=0, direction=null}={}) {
  if (reduce) return {row:0,col:0,delay:0};
  if (action==='look' && Number.isFinite(direction)) {
    const index=((Math.round(direction/22.5)%16)+16)%16;
    return {row:index<8?9:10,col:index%8,delay:0};
  }
  const [row,frames,tick]=Object.hasOwn(motions,action)?motions[action]:motions.idle;
  const delay=cycle>0?Math.max(32,cycle/frames.length):tick;
  const time=Number.isFinite(ms)?Math.max(0,ms):0;
  return {row,col:frames[Math.floor(time/delay)%frames.length],delay};
}
