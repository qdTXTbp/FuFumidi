// Bounded, byte-aware LRU. The currently visible DOM owns its own hit map.
// A fast scroll can discard a pending window but never append a backlog.
export function scorePageCache(load,limit=8,maxBytes=20*1024*1024) {
  const store=new Map(),inflight=new Map();
  let bytes=0;
  function peek(i){
    const item=store.get(i);
    if(item){store.delete(i);store.set(i,item);}
    return item?.value;
  }
  function read(i,valid=()=>true) {
    const hit=peek(i);
    if(hit)return Promise.resolve(hit);
    if(inflight.has(i))return inflight.get(i);
    const promise=Promise.resolve().then(()=>load(i,valid)).then(value=>{
      const size=value.svg.length*2+value.map.size*240;
      if(size<=maxBytes){
        store.set(i,{value,size});
        bytes+=size;
        while(store.size>limit||bytes>maxBytes){
          const first=store.keys().next().value;
          bytes-=store.get(first).size;
          store.delete(first);
        }
      }
      return value;
    }).finally(()=>inflight.delete(i));
    inflight.set(i,promise);
    return promise;
  }
  return {read,peek,get bytes(){return bytes;},get size(){return store.size;}};
}

// Prefix sums allow approximate scroll jumps into unlaid pages and exact
// corrections as measured heights arrive, without hidden placeholders.
export function scoreHeights(count,estimate) {
  const deltas=new Float64Array(count+1);
  const heights=new Float64Array(count);
  heights.fill(estimate);
  function top(i){
    let offset=i*estimate;
    for(let j=i;j>0;j-=j&-j)offset+=deltas[j];
    return offset;
  }
  function set(i,height){
    const delta=height-heights[i];
    heights[i]=height;
    for(let j=i+1;j<=count;j+=j&-j)deltas[j]+=delta;
    return delta;
  }
  function at(y) {
    let lo=0,hi=count;
    while(lo+1<hi){
      const mid=(lo+hi)>>>1;
      if(top(mid)<=y)lo=mid;else hi=mid;
    }
    return lo;
  }
  return {top,set,at,heights};
}
