// The upstream Neo Trail renderer asks its host for 2D sprite canvases.
// Keep that compatibility surface inside this dedicated worker only.
let reduced=false;
self.document={
  documentElement:{classList:{contains:name=>name==='reduce-motion'&&reduced}},
  createElement(tag){
    if(tag==='canvas')return new OffscreenCanvas(1,1);
    throw Error('Unsupported scene element: '+tag);
  },
};
export function motion(reduce){reduced=reduce;}
