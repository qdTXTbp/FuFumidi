import {vertex,material,depth,ambient} from './sculpture-material.js';

const STRIDE=20;

// Each face is a rectangular patch with a 2-segment fillet. Its limiting
// octants share identical unit normals. Dimensions and radii are instanced.
function filletMesh() {
  const points=[],indices=[],levels=[-1,-.5,-0,0,.5,1];
  for(let axis=0;axis<3;axis++)for(const sign of [-1,1]){
    const first=points.length/6;
    for(let j=0;j<6;j++)for(let i=0;i<6;i++){
      const edge=[],n=[];
      edge[axis]=n[axis]=sign;
      edge[(axis+1)%3]=i<3?-1:1;edge[(axis+2)%3]=j<3?-1:1;
      n[(axis+1)%3]=levels[i];n[(axis+2)%3]=levels[j];
      const length=Math.hypot(...n);
      points.push(...edge,...n.map(x=>x/length));
      if(i<5&&j<5){
        const a=first+i+j*6;
        if(sign>0)indices.push(a,a+1,a+7,a,a+7,a+6);
        else indices.push(a,a+7,a+1,a,a+6,a+7);
      }
    }
  }
  return {points:new Float32Array(points),indices:new Uint16Array(indices)};
}

function makeCanvas(){
  if(typeof document!=='undefined')return document.createElement('canvas');
  return typeof OffscreenCanvas==='function'?new OffscreenCanvas(1,1):null;
}

export function sculptureGL() {
  const surface=makeCanvas();
  const g=surface?.getContext('webgl2',{alpha:true,premultipliedAlpha:false,antialias:true,
    depth:true,stencil:false,preserveDrawingBuffer:false});
  if(!g)return null;
  const limit=Math.min(g.getParameter(g.MAX_RENDERBUFFER_SIZE),g.getParameter(g.MAX_TEXTURE_SIZE));
  let lost=false,dead=false,reset=true;
  const onLost=e=>{e.preventDefault();lost=true;reset=true;};
  const onRestored=()=>{lost=false;reset=true;};
  surface.addEventListener('webglcontextlost',onLost);
  surface.addEventListener('webglcontextrestored',onRestored);
  let programs,depthMap,aoMap,grain,instances,vao,count,atlas=0;
  let stream=new Float32Array(256*STRIDE);
  const cleanup=[];
  function own(kind) {
    const value=g['create'+kind]();
    if(!value)throw new Error('SCULPTURE_GPU_ALLOCATION');
    cleanup.push(()=>g['delete'+kind](value));
    return value;
  }
  function program(fragment) {
    const p=own('Program');
    for(const [type,src] of [[g.VERTEX_SHADER,vertex],[g.FRAGMENT_SHADER,fragment]]){
      const shader=g.createShader(type);
      g.shaderSource(shader,src);g.compileShader(shader);
      const error=!g.getShaderParameter(shader,g.COMPILE_STATUS)&&g.getShaderInfoLog(shader);
      if(!error)g.attachShader(p,shader);
      g.deleteShader(shader);
      if(error)throw new Error(error);
    }
    g.linkProgram(p);
    if(!g.getProgramParameter(p,g.LINK_STATUS))throw new Error(g.getProgramInfoLog(p));
    const u={p};
    for(const key of ['axis','frame','range','lightSlope','shift','pass','style','lod','background','depthMap','aoMap','grain'])
      u[key]=g.getUniformLocation(p,key);
    return u;
  }
  function texture(filter,wrap=g.CLAMP_TO_EDGE) {
    const t=own('Texture');
    g.bindTexture(g.TEXTURE_2D,t);
    g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_S,wrap);
    g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_T,wrap);
    g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,filter);
    g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MAG_FILTER,filter);
    return t;
  }
  function target(isDepth) {
    return {texture:texture(isDepth?g.NEAREST:g.LINEAR),buffer:own('Framebuffer'),isDepth};
  }
  function allocate(fbo,n) {
    const {texture,buffer,isDepth}=fbo;
    g.bindTexture(g.TEXTURE_2D,texture);
    g.texImage2D(g.TEXTURE_2D,0,isDepth?g.DEPTH_COMPONENT24:g.R8,n,n,0,
      isDepth?g.DEPTH_COMPONENT:g.RED,isDepth?g.UNSIGNED_INT:g.UNSIGNED_BYTE,null);
    g.bindFramebuffer(g.FRAMEBUFFER,buffer);
    g.framebufferTexture2D(g.FRAMEBUFFER,isDepth?g.DEPTH_ATTACHMENT:g.COLOR_ATTACHMENT0,g.TEXTURE_2D,texture,0);
    if(isDepth){g.drawBuffers([g.NONE]);g.readBuffer(g.NONE);}
    if(g.checkFramebufferStatus(g.FRAMEBUFFER)!==g.FRAMEBUFFER_COMPLETE)throw new Error('SCULPTURE_SHADOW_TARGET');
  }
  function bindBuffer(type,data) {
    const handle=own('Buffer');
    g.bindBuffer(type,handle);g.bufferData(type,data,g.STATIC_DRAW);
  }
  function initialize(){
    cleanup.length=0;
    programs=[program(material),program(depth),program(ambient)];
    const mesh=filletMesh();count=mesh.indices.length;
    vao=own('VertexArray');g.bindVertexArray(vao);
    bindBuffer(g.ARRAY_BUFFER,mesh.points);
    for(let i=0;i<2;i++){
      g.enableVertexAttribArray(i);g.vertexAttribPointer(i,3,g.FLOAT,false,24,i*12);
    }
    bindBuffer(g.ELEMENT_ARRAY_BUFFER,mesh.indices);
    instances=own('Buffer');
    g.bindBuffer(g.ARRAY_BUFFER,instances);
    for(let i=2;i<7;i++){g.enableVertexAttribArray(i);g.vertexAttribDivisor(i,1);}
    depthMap=target(true);aoMap=target(false);
    grain=texture(g.LINEAR,g.REPEAT);
    const noise=new Uint8Array(256*256);
    let seed=18153;
    for(let i=0;i<noise.length;i++){
      seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
      noise[i]=seed&255;
    }
    g.texImage2D(g.TEXTURE_2D,0,g.R8,256,256,0,g.RED,g.UNSIGNED_BYTE,noise);
    g.generateMipmap(g.TEXTURE_2D);
    g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,g.LINEAR_MIPMAP_LINEAR);
    atlas=0;reset=false;
  }
  function bindPass(pass,cam,span) {
    const u=programs[pass];g.useProgram(u.p);
    g.uniform1i(u.pass,pass);
    g.uniform4f(u.axis,cam.a,cam.b,cam.c,cam.d);
    g.uniform4f(u.frame,cam.x*2-1,1-cam.y*2,2*cam.scale/cam.width,2*cam.scale/cam.height);
    g.uniform3f(u.range,cam.mid,cam.target,span);
    g.uniform2f(u.lightSlope,-.51,-.62);
    return u;
  }
  function payload(scene) {
    const n=scene.blocks.length;
    if(n*STRIDE>stream.length)stream=new Float32Array(n*STRIDE*2);
    let k=0;
    for(const b of scene.blocks){
      stream[k++]=b.x;stream[k++]=b.y;stream[k++]=b.z;stream[k++]=b.angle||0;
      stream[k++]=b.hx;stream[k++]=b.hy;stream[k++]=b.hz;stream[k++]=b.radius||0;
      stream[k++]=b.rgb[0];stream[k++]=b.rgb[1];stream[k++]=b.rgb[2];stream[k++]=b.energy||0;
      stream[k++]=b.kind;stream[k++]=b.seed||0;stream[k++]=b.accent?1:0;stream[k++]=b.voices||0;
      stream[k++]=b.contactX||0;stream[k++]=b.contactWidth||0;stream[k++]=b.lift||0;stream[k++]=b.contactDepth||0;
    }
    g.bindBuffer(g.ARRAY_BUFFER,instances);
    g.bufferData(g.ARRAY_BUFFER,stream.subarray(0,k),g.DYNAMIC_DRAW);
    for(let i=0;i<5;i++)g.vertexAttribPointer(i+2,4,g.FLOAT,false,STRIDE*4,i*16);
  }
  function draw(c,scene) {
    const {cam,lod,background,style,blocks,plinths}=scene,{width,height}=cam;
    if(dead||lost||g.isContextLost())return 'SCULPTURE_CONTEXT_LOST';
    if(width>limit||height>limit)return 'SCULPTURE_SIZE_LIMIT';
    const dim=Math.min(limit,[0,768,1280,2048][lod]);
    const resized=reset||surface.width!==width||surface.height!==height||dim!==atlas;
    if(surface.width!==width)surface.width=width;
    if(surface.height!==height)surface.height=height;
    if(reset)initialize();
    g.bindVertexArray(vao);
    if(dim!==atlas){allocate(depthMap,dim);allocate(aoMap,dim>>1);atlas=dim;}
    const span=Math.max(7,Math.max(width,height)*.79/cam.scale+1.4);
    payload(scene);
    // The floor is the final instance. It receives shadows but cannot cast.
    g.bindFramebuffer(g.FRAMEBUFFER,depthMap.buffer);
    g.viewport(0,0,atlas,atlas);
    g.enable(g.DEPTH_TEST);g.clear(g.DEPTH_BUFFER_BIT);
    bindPass(1,cam,span);
    g.drawElementsInstanced(g.TRIANGLES,count,g.UNSIGNED_SHORT,0,blocks.length-1);
    g.bindFramebuffer(g.FRAMEBUFFER,aoMap.buffer);
    g.viewport(0,0,atlas>>1,atlas>>1);
    g.disable(g.DEPTH_TEST);g.clearColor(1,1,1,1);g.clear(g.COLOR_BUFFER_BIT);
    g.enable(g.BLEND);g.blendFunc(g.ZERO,g.ONE_MINUS_SRC_ALPHA);
    bindPass(2,cam,span);
    g.drawArraysInstanced(g.TRIANGLE_STRIP,0,4,plinths);
    g.disable(g.BLEND);g.enable(g.DEPTH_TEST);
    g.bindFramebuffer(g.FRAMEBUFFER,null);
    g.viewport(0,0,width,height);
    g.clearColor(0,0,0,0);g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT);
    const u=bindPass(0,cam,span);
    g.uniform1i(u.lod,lod);g.uniform1i(u.style,style);g.uniform1i(u.background,background?1:0);
    g.uniform1f(u.shift,cam.offset%65536);
    for(const [slot,name,tex] of [[0,'depthMap',depthMap.texture],[1,'aoMap',aoMap.texture],[2,'grain',grain]]){
      g.activeTexture(g.TEXTURE0+slot);g.bindTexture(g.TEXTURE_2D,tex);g.uniform1i(u[name],slot);
    }
    g.enable(g.CULL_FACE);
    g.drawElementsInstanced(g.TRIANGLES,count,g.UNSIGNED_SHORT,0,blocks.length);
    g.disable(g.CULL_FACE);
    // Synchronous driver errors are relevant at allocation boundaries only.
    if(resized&&g.getError()!==g.NO_ERROR)throw new Error('SCULPTURE_GPU_TARGET');
    if(g.isContextLost())return 'SCULPTURE_CONTEXT_LOST';
    c.drawImage(surface,0,0,width,height);
    return null;
  }
  function destroy(){
    if(dead)return;
    dead=true;
    surface.removeEventListener('webglcontextlost',onLost);
    surface.removeEventListener('webglcontextrestored',onRestored);
    if(!g.isContextLost()){
      for(const release of cleanup.reverse())release();
      g.getExtension('WEBGL_lose_context')?.loseContext();
    }
    cleanup.length=0;stream=null;
  }
  return {draw,destroy};
}
