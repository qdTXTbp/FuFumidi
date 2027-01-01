import { blackRise, blackTip, dimensions, keyAngle } from './piano-mesh.js';

const optics = `
uniform highp sampler2D state;
uniform vec4 view;       // first white key, span, camera tilt, detail level
uniform vec4 material;   // shadow, specularity, spill, line
uniform vec4 surface;    // roughness of ivory/ebony, AO, linear colour multiplier
const float raised = ${blackRise};
const float tip = ${blackTip};
const float whiteAngle = ${keyAngle(false)};
const float blackAngle = ${keyAngle(true)};
vec4 properties(int m){return texelFetch(state,ivec2(m,1),0);}
mat2 pivot(float a){return mat2(cos(a),-sin(a),sin(a),cos(a));}
`;

export const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 xyz;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 key;
${optics}
out vec3 N;
out vec3 P;
out vec3 local;
flat out vec4 info;
flat out vec4 lit;
flat out float press;
void main(){
  int m=int(key.x);
  press=properties(m).x;
  lit=texelFetch(state,ivec2(m,0),0);
  info=key;
  float t=view.z;
  mat2 rotation=pivot(press*mix(whiteAngle,blackAngle,key.z));
  // Rotate around the upper rear hinge, never translate the whole mesh.
  float axle=raised*key.z;
  vec2 p=rotation*(xyz.yz-vec2(0.,axle))+vec2(0.,axle);
  N=vec3(normal.x,rotation*normal.yz);
  P=vec3(key.y+xyz.x,p);
  float along=(p.x*(.986-.028*t)-p.y*.39*t)/(1.-p.y*.51*t);
  float x=(key.y+xyz.x-view.x)/view.y;
  x+=(x-.5)*p.y*4.1*t/view.y;
  local=xyz;
  gl_Position=vec4(x*2.-1.,1.-along*2.,-3.2*p.y-.08*p.x,1.);
}`;

export const FRAG = `#version 300 es
precision highp float;
${optics}
uniform vec4 ivory;  // linear tint + diffuse fill, before contact shadows
uniform vec3 ebony;
in vec3 N;
in vec3 P;
in vec3 local;
flat in vec4 info;
flat in vec4 lit;
flat in float press;
out vec4 frag;

float bell(float x){return exp(-x*x);}
float sideDistance(float x, float z) {
  return .485-abs(x)-${dimensions.whiteHalfWidth-dimensions.shoulder}*step(z,tip+.008)*(x<0.?mod(info.w,2.):floor(info.w*.5));
}
// Visibility from a rear light segment to the fragment. Project each intervening
// accidental as a moving trapezoidal slab. Test the tip as well as the sides:
// an emitter on the opposite side casts a fan across the ivory in front.
float shadow(vec4 blocker,vec3 ray,float softness){
  float edge=blocker.y-sign(ray.x)*.272;
  if(abs(ray.x)<.0001)return 0.;
  float u=(edge-P.x)/ray.x;
  if(u<=0. || u>=1.)return 0.;
  vec2 yz=P.yz+ray.yz*u;
  float angle=blocker.x*blackAngle;
  float height=raised-tan(angle)*clamp(yz.x,0.,tip);
  float dh=smoothstep(-softness,softness,height-yz.y);
  float behind=1.-smoothstep(tip*cos(angle)-softness,tip*cos(angle)+softness,yz.x);
  return dh*behind;
}
float visibility(int m,int other,vec3 ray) {
  if(info.z>.5 || material.x<.001 || abs(ray.x)<.02)return 1.;
  int dir=other>m?1:-1;
  float obscured=0.;
  for(int i=1;i<6;i++){
    int k=m+i*dir;
    if(k==other)break;
    vec4 block=properties(k);
    if(block.z<.5)continue;
    float penumbra=.006+.008*abs(block.y-P.x);
    float a=shadow(block,ray,penumbra);
    if(view.w>1.5) {
      vec3 delta=vec3(.08,.009,0.);
      a=.5*a+.25*(shadow(block,ray-delta,penumbra)+shadow(block,ray+delta,penumbra));
    }
    obscured=max(obscured,a);
  }
  return 1.-material.x*obscured;
}
vec3 nearby(int m, int other,vec3 n,float roughness){
  vec4 light=texelFetch(state,ivec2(other,0),0);
  if(light.a<.001)return vec3(0.);
  vec4 source=properties(other);
  float dx=source.y-P.x;
  vec3 ray=vec3(dx,.029-P.y,.129+source.z*raised-.003*source.x-P.z);
  float vis=visibility(m,other,ray);
  float d=abs(dx);
  float range=(1.-smoothstep(2.2,3.45,d))/(1.+1.28*d*d);
  float energy=light.a*range*(1.-.57*P.y)*material.z;
  vec3 hue=mix(light.rgb,vec3(1.),.42);
  vec3 l=normalize(ray*vec3(.157,1.,1.));
  float diff=max(0.,dot(l,n));
  float facing=sign(dx)*local.x;
  float glint=bell((facing-.225+press*.021)/(.015+roughness*.095));
  float gloss=glint*(.3+.7*n.z)+pow(max(0.,n.x*sign(dx)),4.);
  float reflected=material.y*gloss*(1.-roughness*.6);
  float bounce=mix((.74+.63*diff)*vis+.075*reflected,.026*diff+1.45*reflected,info.z);
  return hue*energy*bounce;
}
void main(){
  int m=int(info.x);
  float black=info.z, x=local.x,z=local.y;
  float pitchScale=1.-.14*abs((P.x-view.x)/view.y-.5);
  vec3 n=normalize(N);
  vec3 eye=normalize(vec3((.5-(P.x-view.x)/view.y)*.34*view.z,.05+.38*view.z,1.));
  vec3 L=normalize(vec3(-.32,-.47,1.));
  float diffuse=max(0.,dot(n,L));
  float rough=mix(surface.x,surface.y,black);
  float left=mod(info.w,2.),right=floor(info.w*.5);
  float leftH=left*(1.-.62*properties(m-1).x);
  float rightH=right*(1.-.62*properties(m+1).x);
  float underL=leftH*(1.-smoothstep(tip-.015,tip+.033*leftH,z));
  float underR=rightH*(1.-smoothstep(tip-.015,tip+.033*rightH,z));
  float contact=underL*bell((x+.221)/.095)+underR*bell((x-.221)/.095);
  float seam=bell(max(0.,sideDistance(x,z))/.022);
  float occlusion=1.-surface.z*(.43*contact+.49*seam)*(1.-black);
  float direction=leftH*(1.-smoothstep(-.168,-.06,x-.068*leftH))*
                  (1.-smoothstep(tip,tip+.034*leftH+.0001,z));
  vec3 body=mix(ivory.rgb,ebony,black);
  // A broad front fill keeps resting ivory readable even without bloom.
  // Retain the grazing rear light and the separate response of raised ebony.
  float fill=ivory.a*mix(1.36,1.12,clamp(z,0.,1.));
  float keyBed=mix(.148+.85*exp(-3.25*z)+fill,.115+.58*exp(-4.8*z),black);
  float overhang=.88+.12*smoothstep(0.,.082,z);
  vec3 base=body*pitchScale*keyBed*overhang*(.15+.85*diffuse);
  base*=max(.15,occlusion)*(1.-.63*material.x*direction)*(1.-press*.21);
  // Long studio softbox and the narrow secondary strip in polished ebony.
  vec3 refl=reflect(-eye,n);
  float spec=pow(max(0.,dot(n,normalize(L+eye))),mix(290.,21.,rough));
  float lineX=-.201+.078*eye.x+.24*n.y;
  float ribbon=bell((x-lineX)/(.009+rough*.071));
  float band=bell((refl.y+.23-z*.35)/(.053+rough*.32));
  float strip=bell((refl.y-.64)/(.046+rough*.21));
  float edge=pow(abs(n.x),3.)*(n.x<0.?1.:.19)*max(n.z,0.);
  float bevel=strip*max(0.,n.z);
  float gloss=mix(.019*band+.034*spec+.10*edge+.17*bevel,
                   (.126*ribbon+.012*band+.146*edge)*(.43+.57*exp(-3.*z))+.215*bevel,black);
  base+=vec3(.89,.94,1.)*gloss*material.y*(1.16-.82*rough)*occlusion;
  base+=vec3(.011,.025,.17)*exp(-z*32.)*material.w*mix(1.,.21,black);
  vec3 spill=vec3(0.);
  for(int i=1;i<=6;i++){
    if(i>int(view.w)+1)break;
    spill+=nearby(m,m-i,n,rough)+nearby(m,m+i,n,rough);
  }
  // Compress overlapping bounce separately so two bright neighbours can
  // never make an unplayed key look like a strike.
  float peak=max(spill.r,max(spill.g,spill.b));
  base+=spill/(1.+peak*1.7);
  float radius=mix(.482,.253,black);
  float focus=1.-smoothstep(.33,.995,abs(x)/radius);
  float response=(.12+.88*max(0.,n.z))*(1.-.54*z)*mix(1.,.85,black);
  vec3 core=mix(lit.rgb,vec3(1.),.24+.62*focus);
  float radiance=lit.a*response*(.82+3.8*focus+1.28*exp(-9.*z));
  base+=radiance*core*(1.-.45*seam);
  frag=vec4(max(vec3(0.),base)*surface.w,1.);
}`;

// Vertex-less fullscreen passes. Only bright pixels go down the glow pyramid.
export const SCREEN = `#version 300 es
out vec2 uv;
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  uv=p;
  gl_Position=vec4(2.*p-1.,0.,1.);
}`;
export const STAGE = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D art;
uniform vec4 params;
out vec4 color;
void main(){
  vec4 tex=uv.y<params.x?vec4(.029,.029,.035,1.):texture(art,uv);
  vec3 linear=pow(tex.rgb,vec3(2.2));
  float peak=max(max(linear.r,linear.g),linear.b);
  linear*=1.+1.2*smoothstep(.73,1.,peak);
  float d=abs(uv.y-params.x)*params.y;
  float bar=params.z*(1.-smoothstep(.63,1.2,d));
  color=vec4(mix(linear*tex.a,vec3(2.9,3.28,4.),bar)*params.w,mix(tex.a,1.,bar));
}`;
export const GLOW = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D src;
uniform vec4 pass;
out vec4 color;
vec3 hit(vec2 t){
  vec3 c=texture(src,t).rgb;
  if(pass.z<0.)return c;
  float y=dot(c,vec3(.2126,.7152,.0722));
  return c*smoothstep(pass.z,pass.z+pass.w,y);
}
void main(){
  vec2 s=pass.xy;
  vec3 c=hit(uv)*4.;
  c+=2.*(hit(uv+s.xy)+hit(uv-s.xy));
  c+=2.*(hit(uv+vec2(s.x,-s.y))+hit(uv+vec2(-s.x,s.y)));
  c+=hit(uv+vec2(s.x*2.,0.))+hit(uv-vec2(s.x*2.,0.));
  c+=hit(uv+vec2(0.,s.y*2.))+hit(uv-vec2(0.,s.y*2.));
  color=vec4(c*(1./16.),1.);
}`;
export const OUTPUT = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D image;
uniform sampler2D nearTex;
uniform sampler2D midTex;
uniform sampler2D farTex;
uniform vec4 opts;
out vec4 color;
vec3 toDisplay(vec3 x){
  vec3 c=1.-exp(-max(x,vec3(0.))*1.08);
  return mix(12.92*c,1.055*pow(c,vec3(1./2.4))-.055,step(vec3(.0031308),c));
}
void main(){
  vec4 s=texture(image,uv);
  vec3 bloom=vec3(0.);
  if(opts.x>0.) {
    bloom=texture(nearTex,uv).rgb*.19+texture(midTex,uv).rgb*.13+texture(farTex,uv).rgb*.079;
    bloom*=opts.x*opts.y;
  }
  float dist=abs(uv.y-opts.z)*opts.w;
  // A cool reflection along the rail. The core is never blurred.
  bloom+=vec3(.08,.21,1.15)*exp(-dist*.23)*min(1.,opts.x*2.);
  vec3 c=toDisplay(s.rgb*opts.y/max(.0001,s.a));
  vec3 glow=toDisplay(bloom);
  float g=max(glow.r,max(glow.g,glow.b));
  float a=s.a+g*(1.-s.a);
  color=vec4(c*s.a+glow*(1.-s.a)+(1.-c)*glow*glow*s.a,a);
}`;
