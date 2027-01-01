// The same renderer serves playback, the dashboard and offline encoding.
// Compositing onto the page stays transparent. Backgrounds, UI and subtitles
// never enter the bloom pass. All per-key lighting is in linear space.
import { pianoGroups } from './piano-mesh.js';
import { VERT, FRAG, SCREEN, STAGE, GLOW, OUTPUT } from './piano-shaders.js';

const rgb = hex => {
  const value = parseInt(hex.slice(1),16);
  return [value>>16&255,value>>8&255,value&255].map(n=>(n/255)**2.2);
};
const clamp = (v,lo,hi)=>Math.min(hi,Math.max(lo,v));
let renderer, canvas, backing, lost=false, retryAfter=0, layerRetryAfter=0;
let idleTimer, lastUse=0;
const RETRY_MS=3000, IDLE_MS=15000;

function program(gl,own,vs,fs) {
  const p=own('Program');
  for (const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]) {
    const s=gl.createShader(type);
    if(!s) throw Error('Cannot allocate piano shader');
    try {
      gl.shaderSource(s,source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
      gl.attachShader(p,s);
    } finally { gl.deleteShader(s); }
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  const uniforms={};
  for(let i=0;i<gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i++) {
    const name=gl.getActiveUniform(p,i).name;
    uniforms[name]=gl.getUniformLocation(p,name);
  }
  return ()=>{ gl.useProgram(p); return uniforms; };
}

function geometry(gl,own) {
  const state=new Float32Array(128*8);
  const groups=pianoGroups().map(({instances,vertices})=>{
    const vao=own('VertexArray');
    gl.bindVertexArray(vao);
    function buffer(data,attributes) {
      gl.bindBuffer(gl.ARRAY_BUFFER,own('Buffer'));
      gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
      for(const [i,size,stride,offset] of attributes) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i,size,gl.FLOAT,false,stride,offset);
      }
    }
    buffer(vertices,[[0,3,24,0],[1,3,24,12]]);
    buffer(instances,[[2,4,16,0]]);
    gl.vertexAttribDivisor(2,1);
    for(let i=0;i<instances.length;i+=4){
      state.set(instances.subarray(i+1,i+4),513+4*instances[i]);
    }
    return {vao,vertices:vertices.length/6,count:instances.length/4};
  });
  gl.bindVertexArray(null);
  return {groups,state};
}

function create(canvas) {
  const gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,depth:false});
  if (!gl || gl.isContextLost()) return null;
  // Also reclaim partial builds. A restore can fail while the driver is still
  // recovering, before we have a complete renderer to dispose.
  const handles=[];
  function own(kind) {
    const value=gl['create'+kind]();
    if(!value) throw Error('Cannot allocate piano '+kind);
    handles.push([kind,value]);
    return value;
  }
  function release() {
    if(!gl.isContextLost()){
      gl.useProgram(null);
      for(const [kind,value] of handles)gl['delete'+kind](value);
    }
    handles.length=0;
  }
  try {
    const {draw,disposeBuffers}=build(canvas,gl,own);
    return {draw,dispose(){
      if(!gl.isContextLost())disposeBuffers();
      release();
    }};
  } catch(error) {
    release();
    throw error;
  }
}

function build(canvas,gl,own) {
  const instrument=program(gl,own,VERT,FRAG), stage=program(gl,own,SCREEN,STAGE);
  const reduce=program(gl,own,SCREEN,GLOW), composite=program(gl,own,SCREEN,OUTPUT);
  const {groups,state}=geometry(gl,own);
  const maxSize=Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE),gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  const targets=[];
  let halfFloat=!!gl.getExtension('EXT_color_buffer_float');
  let width=0,height=0,artWidth=0,artHeight=0;
  function use(unit,tex) {
    gl.activeTexture(gl.TEXTURE0+unit);
    gl.bindTexture(gl.TEXTURE_2D,tex);
  }
  function texture(filter=gl.LINEAR,permanent=false) {
    const tex=permanent?own('Texture'):gl.createTexture();
    if(!tex)return null;
    use(0,tex);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    return tex;
  }
  const art=texture(gl.LINEAR,true),keyTex=texture(gl.NEAREST,true);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,128,2,0,gl.RGBA,gl.FLOAT,null);
  function disposeBuffers(){
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    for(const target of targets) {
      gl.deleteTexture(target.tex);
      gl.deleteFramebuffer(target.fbo);
      if(target.depth)gl.deleteRenderbuffer(target.depth);
    }
    targets.length=0;
    width=height=artWidth=artHeight=0;
  }
  function failed(){
    // Drain all flags, including OUT_OF_MEMORY when framebuffer status alone
    // already showed a failure. A stale error would poison the RGBA8 retry.
    if(gl.getError()===gl.NO_ERROR)return false;
    for(let i=0;i<8 && gl.getError()!==gl.NO_ERROR;i++) { /* bounded */ }
    return true;
  }
  function smaller(w,h){
    disposeBuffers();
    if(!halfFloat || gl.isContextLost())return false;
    halfFloat=false;
    return allocate(w,h);
  }
  function allocate(w,h) {
    disposeBuffers();
    for(let i=0;i<4;i++){
      const x=Math.max(1,w>>i),y=Math.max(1,h>>i);
      const target={tex:texture(),fbo:gl.createFramebuffer(),w:x,h:y};
      targets.push(target);
      if(!target.tex||!target.fbo){failed();return smaller(w,h);}
      gl.texStorage2D(gl.TEXTURE_2D,1,halfFloat?gl.RGBA16F:gl.RGBA8,x,y);
      gl.bindFramebuffer(gl.FRAMEBUFFER,target.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target.tex,0);
      if(!i){
        target.depth=gl.createRenderbuffer();
        if(!target.depth){failed();return smaller(w,h);}
        gl.bindRenderbuffer(gl.RENDERBUFFER,target.depth);
        gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,x,y);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,target.depth);
      }
      const status=gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if(failed()||status!==gl.FRAMEBUFFER_COMPLETE)return smaller(w,h);
    }
    canvas.width=width=w;
    canvas.height=height=h;
    return gl.drawingBufferWidth===w && gl.drawingBufferHeight===h;
  }
  function target(i) {
    const f=targets[i];
    gl.bindFramebuffer(gl.FRAMEBUFFER,f?.fbo||null);
    gl.viewport(0,0,f?.w||width,f?.h||height);
  }
  function plane(){
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES,0,3);
  }
  function draw(ctx,layout,keys,fx,theme,tier,layer) {
    if(gl.isContextLost())return false;
    const {top,first,count,tilt}=layout;
    const {width:w,height:h}=layer;
    const resized=width!==w||height!==h;
    if(Math.max(w,h)>maxSize || (resized&&!allocate(w,h)))return false;
    state.fill(0,0,512);
    for(let m=21;m<=108;m++) state[512+m*4]=0;
    for(const [m,k] of keys) {
      state.set(rgb(k.color),4*m);
      state[m*4+3]=k.light;
      state[512+m*4]=k.press;
    }
    const line=fx.hitLine!==false;
    const strength=clamp(fx.bloom??.55,0,1.2);
    const threshold=clamp(fx.bloomThr??.5,0,1);
    const keyPixels=Math.max(1,Math.round((1-top/layout.height)*height));
    const factor=halfFloat?1:.1;
    const lineScale=height*540/layout.height;
    target(0);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(.001,.001,.001,1.);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    // A transparent canvas contains only notes, impacts and particles.
    const a=stage();
    use(0,art);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    if(artWidth!==layer.width||artHeight!==layer.height) {
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,layer);
      artWidth=layer.width;artHeight=layer.height;
    }else gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,layer);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
    gl.uniform1i(a.art,0);
    gl.uniform4f(a.params,keyPixels/height,Math.min(710,lineScale),line?1:0,factor);
    plane();
    gl.enable(gl.DEPTH_TEST);
    gl.viewport(0,0,width,keyPixels);
    const u=instrument();
    use(0,keyTex);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,128,2,gl.RGBA,gl.FLOAT,state);
    gl.uniform1i(u.state,0);
    gl.uniform4f(u.view,first,count,tilt,tier);
    gl.uniform4f(u.material,(fx.keyShadow??65)/100,(fx.keySpec??35)/100,
      (fx.keySpill??45)/100,line?1:0);
    gl.uniform4f(u.surface,(fx.ivoryRoughness??38)/100,(fx.ebonyRoughness??22)/100,(fx.keyAO??85)/100,factor);
    const [r,g,b]=rgb(theme.keys?.wkTop||'#c6ccd4');
    const fill=Number.isFinite(fx.keyFill)?clamp(fx.keyFill,0,150)/100:1;
    gl.uniform4f(u.ivory,r*.78,g*.745,b*.69,fill);
    gl.uniform3fv(u.ebony,rgb(theme.keys?.bkTop||'#23262b').map(c=>c*.38));
    for(const bucket of groups) {
      gl.bindVertexArray(bucket.vao);
      gl.drawArraysInstanced(gl.TRIANGLES,0,bucket.vertices,bucket.count);
    }
    gl.disable(gl.DEPTH_TEST);
    if(strength>0){
      const r=reduce();
      gl.uniform1i(r.src,0);
      for(let i=1;i<=3;i++){
        const prev=targets[i-1];
        target(i); use(0,prev.tex);
        const radius=i===1?.87:i===2?1.24:1.74;
        gl.uniform4f(r.pass,radius/prev.w,radius/prev.h,i===1?(.56+threshold)*factor:-1,.52*factor);
        plane();
      }
    }
    target(-1);
    const out=composite();
    for(const [i,k] of ['image','nearTex','midTex','farTex'].entries()) {
      use(i,targets[i].tex);
      gl.uniform1i(out[k],i);
    }
    gl.uniform4f(out.opts,strength,1/factor,line?keyPixels/height:-2,Math.min(710,lineScale));
    plane();
    // Reading the driver error queue fences pending GPU work on ANGLE.
    // Only allocation / the first upload needs the synchronous OOM check.
    if(gl.isContextLost()||(resized&&failed()))return false;
    ctx.drawImage(canvas,0,0,layout.width,layout.height);
    return true;
  }
  return {draw,disposeBuffers};
}

function onLost(e) {
  e.preventDefault();
  lost=true;
  // WebGL invalidates all handles. Never delete old objects on a new context.
  renderer=null;
}
function onRestored() {
  // Rebuild lazily inside the guarded draw path, not from the device event.
  lost=false;
  retryAfter=0;
}
function dropRenderer() {
  renderer?.dispose();
  renderer=null;
  if(canvas && !lost)canvas.width=canvas.height=1;
}
export function releasePiano() {
  clearTimeout(idleTimer);
  idleTimer=null;
  dropRenderer();
  canvas?.removeEventListener('webglcontextlost',onLost);
  canvas?.removeEventListener('webglcontextrestored',onRestored);
  if(backing)backing.width=backing.height=1;
  backing=canvas=null;
  retryAfter=layerRetryAfter=0;
  lost=false;
}
function checkIdle() {
  const remaining=IDLE_MS-(performance.now()-lastUse);
  if(remaining<=0)releasePiano();
  else idleTimer=setTimeout(checkIdle,remaining);
}

export function effectsLayer(ctx,layout,tier) {
  if(typeof document==='undefined')return null;
  lastUse=performance.now();
  if(!idleTimer)idleTimer=setTimeout(checkIdle,IDLE_MS);
  if(lost || lastUse<retryAfter || lastUse<layerRetryAfter)return null;
  const dpr=Math.abs(ctx.getTransform().a)||1;
  const extent=Math.max(layout.width,layout.height),short=Math.min(layout.width,layout.height);
  const high=tier===2?Math.max(dpr,Math.min(2,1440/extent)):dpr;
  const scale=Math.min(high,1920/extent,1080/short)*[.7,.85,1][tier];
  const w=Math.max(1,Math.round(layout.width*scale)),h=Math.max(1,Math.round(layout.height*scale));
  try {
    backing??=document.createElement('canvas');
    if(backing.width!==w||backing.height!==h){backing.width=w;backing.height=h;}
    const layer=backing.getContext('2d');
    if(layer && !layer.isContextLost?.()){
      layer.setTransform(w/layout.width,0,0,h/layout.height,0,0);
      layer.clearRect(0,0,layout.width,layout.height);
      return layer;
    }
  } catch { /* lost backing store: render directly on the output this frame */ }
  backing=null;
  layerRetryAfter=lastUse+RETRY_MS;
  return null;
}

export function renderInstrument(ctx,layout,keys,fx,theme,tier,layer) {
  if(!layer||!fx.keys3d||lost||layer.isContextLost?.())return false;
  try {
    if(!canvas){
      canvas=document.createElement('canvas');
      canvas.addEventListener('webglcontextlost',onLost);
      canvas.addEventListener('webglcontextrestored',onRestored);
    }
    renderer??=create(canvas);
    if(renderer?.draw(ctx,layout,keys,fx,theme,tier,layer.canvas))return true;
  } catch(error) {
    console.warn('[piano] WebGL2 unavailable',error);
  }
  dropRenderer();
  retryAfter=performance.now()+RETRY_MS;
  return false;
}
