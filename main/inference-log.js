'use strict';
// The same transport is used by the resident worker and isolated retries.
// No timer drives music or inference. Flush before publishing a terminal state.
function relay(win, id, now=()=>performance.now()) {
  let timer, tick=-Infinity, count=0, lines=[], progress=null, skipped=0;
  const valid=()=>win && !win.isDestroyed() && !win.webContents.isDestroyed?.();
  function send(payload) {
    try { if(valid()) win.webContents.send('engine:log',{id,...payload}); }
    catch { /* the view may have closed while work continued */ }
  }
  function flush(){
    clearTimeout(timer);
    timer=null;
    if(skipped) lines.unshift('[日志] 已合并 '+skipped+' 条高频输出');
    if(progress) lines.push(progress);
    if(lines.length>1) send({lines});
    else if(lines.length) send({line:lines[0]});
    lines=[];progress=null;skipped=0;
  }
  function push(raw) {
    const stamp=now();
    if(stamp-tick>=80 || stamp<tick){flush();tick=stamp;count=0;}
    const line=String(raw).slice(0,4096);
    if(++count<=4) {send({line});return;}
    if(line.startsWith('###PROG ')) progress=line;
    else {
      if(lines.length>=64){lines.shift();skipped++;}
      lines.push(line);
    }
    if(!timer){
      timer=setTimeout(flush,Math.max(1,80-(stamp-tick)));
      timer.unref?.();
    }
  }
  return {push,flush};
}

function inferenceDelay(){
  const {monitorEventLoopDelay}=require('node:perf_hooks');
  const histogram=monitorEventLoopDelay({resolution:20});
  histogram.enable();
  return () => {
    histogram.disable();
    if(histogram.count>1) require('./log').write('INFO','inference main loop',
      JSON.stringify({samples:histogram.count,p95ms:+(histogram.percentile(95)/1e6).toFixed(2),
        maxMs:+(histogram.max/1e6).toFixed(2)}));
  };
}
module.exports={relay,inferenceDelay};
