// Analytic fillet normals, world-space area shadow, contact attenuation and
// material lighting. There are no image textures or composited glow sprites.
export const vertex=`#version 300 es
precision highp float;
layout(location=0) in vec3 edge;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 centerAngle;
layout(location=3) in vec4 halfSize;
layout(location=4) in vec4 tint;
layout(location=5) in vec4 details;
layout(location=6) in vec4 contact;
uniform vec4 axis,frame;
uniform vec3 range;
uniform vec2 lightSlope;
uniform int pass;
out vec3 world,local,N;
flat out vec4 size,color,info,foot;

void main(){
  size=halfSize;color=tint;info=details;foot=contact;
  float cs=cos(centerAngle.w),sn=sin(centerAngle.w);
  mat2 rotation=mat2(cs,sn,-sn,cs);
  local=edge*(halfSize.xyz-halfSize.w)+normal*halfSize.w;
  world=centerAngle.xyz+vec3(rotation*local.xy,local.z);
  N=vec3(rotation*normal.xy,normal.z);
  if(pass==2){
    vec2 corner=vec2(float(gl_VertexID&1),float(gl_VertexID>>1))*2.-1.;
    local=vec3(corner*(size.xz+.7),0.);
    vec2 anchor=centerAngle.xz-vec2(0.,range.x);
    gl_Position=vec4((anchor+local.xy)/range.z,0.,1.);
  }else if(pass==1){
    vec2 p=world.xz-lightSlope*world.y-vec2(0.,range.x);
    gl_Position=vec4(p/range.z,.95-.24*world.y,1.);
  }else{
    vec3 p=world-vec3(0.,range.yx);
    float depth=dot(p.xz,vec2(-axis.y,axis.x));
    float eye=depth*axis.z+axis.w*p.y, w=1.-eye*.0075;
    vec2 uv=vec2(dot(p.xz,axis.xy),axis.z*p.y-axis.w*depth);
    gl_Position=vec4(frame.xy*w+uv*frame.zw,-eye*.009,w);
  }
}`;

export const depth=`#version 300 es
precision highp float;
void main(){}`;

export const ambient=`#version 300 es
precision highp float;
in vec3 local;
flat in vec4 size;
out vec4 frag;
void main(){
  vec2 d=max(abs(local.xy)-size.xz+.018,vec2(0.));
  float a=length(d);
  float shade=.56*exp(-a*15.)+.26*exp(-a*3.7);
  frag=vec4(0.,0.,0.,shade);
}`;

export const material=`#version 300 es
precision highp float;
in vec3 world,local,N;
flat in vec4 size,color,info,foot;
out vec4 frag;
uniform vec4 axis;
uniform vec3 range;
uniform vec2 lightSlope;
uniform sampler2D depthMap,aoMap,grain;
uniform float shift;
uniform int style,lod;
uniform bool background;

float sat(float x){return clamp(x,0.,1.);}
float noise(vec2 pos){return texture(grain,pos/256.).r;}
float band(float x,float w){
  float aa=max(.0005,fwidth(x)*.66);
  return 1.-smoothstep(max(0.,w-aa),w+aa,abs(x));
}
float shadow(vec3 n,vec3 L){
  vec2 coord=(world.xz-world.y*lightSlope-vec2(0.,range.x))/(2.*range.z)+.5;
  if(any(greaterThan(abs(coord-.5),vec2(.497))))return 1.;
  float bias=.0014+.003*(1.-max(0.,dot(n,L)));
  float z=.975-.12*world.y-bias;
  float depth=texture(depthMap,coord).r;
  float radius=.014+min(.088,max(0.,(z-depth)*.38))+.022*(1.-smoothstep(0.,.35,world.y));
  // A small constant disc in physical units keeps soft edges stable when
  // switching between portrait and landscape.
  vec2 offset=vec2(1.,0.);
  int samples=lod==2?8:14;
  float lit=0.;
  for(int i=0;i<14;i++){
    if(i>=samples)break;
    vec2 uv=coord+offset*(sqrt((float(i)+.5)/float(samples))*radius/(2.*range.z));
    lit+=smoothstep(z-.001,z+.0008,texture(depthMap,uv).r);
    offset=mat2(-.73737,.67549,-.67549,-.73737)*offset;
  }
  return lit/float(samples);
}

float mineral(vec2 p,float detail){
  vec2 q=vec2(p.x+.36*p.y,p.y-.2*p.x);
  float cloud=.58*noise(q*1.5)+.26*noise(q*4.6)+.16*noise(q*12.);
  float sheet=q.y*4.1+q.x*1.6+6.*cloud+.12*noise(q*35.);
  float hair=1.-smoothstep(.015,.095+fwidth(sheet),abs(sin(sheet)));
  return .155*(cloud-.5)-.115*hair*smoothstep(.28,.65,cloud)+detail*.046;
}
float rectangle(vec2 p,vec2 extent){
  vec2 d=abs(p)-extent;
  return length(max(vec2(0.),d))+min(max(d.x,d.y),0.);
}

void main(){
  vec3 n=normalize(N),L=normalize(vec3(lightSlope.x,1.,lightSlope.y));
  vec3 eye=vec3(-axis.y*axis.z,axis.w,axis.x*axis.z);
  vec3 V=normalize(eye-(world-vec3(0.,range.yx))*.0075);
  vec3 R=reflect(-V,n);
  float lit=shadow(n,L);
  bool floorPlane=info.x<.5,actor=info.x>1.5;
  bool opera=style==1,onyx=style==2;
  vec3 metal=onyx?vec3(.68,.76,.82):vec3(.89,.68,.35);
  vec3 stone=onyx?vec3(.265,.304,.354):opera?vec3(.56,.315,.204):vec3(.944,.886,.784);
  vec3 key=onyx?vec3(.92,1.04,1.25):opera?vec3(1.44,.91,.48):vec3(1.12,1.02,.86);
  vec3 sky=onyx?vec3(.68,.82,1.1):opera?vec3(.92,.66,.56):vec3(.84,.91,1.06);
  float rough=actor?.23:onyx?.29:opera?.38:.52;
  float mask=0.,ao=1.,polish=0.;
  vec3 base=stone;
  vec2 wp=world.xz+vec2(shift,0.);
  float high=lod>1?1.:0.;
  if(floorPlane){
    vec2 screen=(world.xz-vec2(0.,range.x))/(2.*range.z)+.5;
    ao=texture(aoMap,screen).r;
    if(background){
      frag=vec4(.014,.016,.02,sat(1.-ao*(.55+.45*lit)));
      return;
    }
    vec2 tile=wp*.28;
    float fleck=noise(wp*112.)-.5;
    if(opera){
      float plank=floor(wp.y*2.);
      float grainy=noise(vec2(wp.x*2.,wp.y*80.))+noise(vec2(wp.x*.3,wp.y*23.));
      float v=.31+.12*noise(vec2(plank*127.,0.))+.07*grainy;
      base=vec3(v,v*.53,v*.33);
      base*=1.-.34*band(fract(wp.y*2.)-.5,.014);
      rough=.37;
    }else{
      base=onyx?vec3(.16,.195,.245):vec3(.82,.792,.725);
      base*=1.+mineral(wp*.58,fleck)*.45;
      vec2 joint=abs(fract(tile)-.5);
      base*=1.-.064*band(min(joint.x,joint.y),.0017);
    }
  }else{
    vec2 p=local.xz+local.y*vec2(.43,1.2)+info.y*123.;
    float microscopic=noise(p*91.)-.5;
    vec3 toEdge=max(vec3(0.),size.xyz-abs(local));
    // A true bevel shares the substrate roughness. Only brass receives a
    // sharper lobe. Actors have lacquer and a flush, rotating maker's mark.
    if(actor){
      base=clamp(color.rgb*(1.085+.1*info.w)-.072,vec3(.028),vec3(1.));
      base*=.975+.084*microscopic+.044*noise(p*5.);
      vec3 q=abs(local)/size.xyz;
      vec2 face=q.z>max(q.y,q.x)?q.xy:q.y>q.x?q.xz:q.zy;
      mask=.87*band(max(face.x,face.y)-.719,.019);
      float mark=band(face.x+face.y-.28,.028);
      mask=max(mask,mark*.85);
      mask=max(mask,.78*(1.-smoothstep(.065,.116,face.x+face.y)));
      ao=.9+.10*smoothstep(.0,.17,world.y-foot.z);
    }else{
      float mineralVein=mineral(p,microscopic);
      float lip=size.y-local.y,low=local.y+size.y;
      float side=1.-max(0.,n.y);
      float seam=band(lip-.136,.013);
      float inset=smoothstep(.131,.173,lip)*(1.-smoothstep(.18,.193,lip));
      base*=1.+mineralVein*(onyx?.53:1.);
      base*=1.-.32*inset*side-.28*(1.-smoothstep(.05,.134,low));
      if(opera||onyx){
        float axisCoord=abs(n.z)>.5?local.x:local.z;
        float groove=opera?cos(axisCoord*59.):cos(lip*111.);
        float maskFlute=smoothstep(.22,.25,lip)*smoothstep(.15,.185,low);
        base*=1.+.055*groove*maskFlute*side*high;
        if(opera)base*=.98+.11*noise(vec2(axisCoord*14.,lip*2.));
      }
      mask=seam*side*.96;
      if(onyx||opera)mask=max(mask,band(low-.075,.013)*side);
      float downbeat=info.z;
      float keyline=band(toEdge.z-.115,.0085)*smoothstep(.07,.11,toEdge.x);
      float top=max(0.,n.y);
      mask=max(mask,keyline*top*(.25+.67*downbeat));
      float energy=color.w;
      float inlay=band(lip-.061,.034)*side;
      float head=smoothstep(.03,.18,local.x+size.x)*(1.-smoothstep(.41,.64,local.x+size.x));
      base=mix(base,color.rgb,(.55*top+.26*side)*energy);
      base=mix(base,color.rgb,.72*inlay*(.14+energy*.86));
      // Chord heads are separate flush cuts, never airborne extra blocks.
      if(info.w>1.5){
        float u=local.z/.91+.5;
        float count=min(info.w,8.);
        float teeth=step(.0,u)*step(u,1.)*band(fract(u*count)-.5,.3);
        mask=max(mask,top*head*teeth*band(local.x+size.x-.202,.026)*.94);
      }
      if(foot.w>.0){
        float dist=rectangle(local.xz-vec2(foot.x,0.),foot.yw*.84);
        ao*=1.-.67*top*exp(-max(0.,dist)*12.)*exp(-abs(foot.z)*4.6);
      }
      float adjacent=(1.-smoothstep(.0,.23,toEdge.x))*.085;
      ao*=(1.-adjacent*top)*(1.-.52*exp(-world.y*4.35));
    }
  }
  rough=mix(rough,.206,mask);
  base=mix(base,metal,mask);
  vec3 albedo=pow(max(vec3(.002),base),vec3(2.2));
  float ndl=max(0.,dot(n,L)),ndl2=max(0.,dot(n,normalize(vec3(.4,.52,1.))));
  // Wide clerestory and mullions. The window is fixed to the room, so the
  // performers travel through a soft pool of light, not a camera flash.
  float across=world.x-.74*world.z-world.y*.38;
  float room=1.-.47*smoothstep(2.1,8.6,abs(across-.82));
  float frame=abs(fract((across+.52)/6.5)-.5);
  float window=1.-.24*(1.-smoothstep(.018,.08,frame));
  float beam=room*window;
  float falloff=length((world.xz-vec2(0.,range.x))*vec2(.092,.097));
  float vignette=1.-(opera?.56:onyx?.42:.24)*smoothstep(.18,1.38,falloff);
  vec3 bounce=sky*(.295+.19*max(0.,n.y)+.132*ndl2);
  vec3 direct=key*ndl*1.56*lit*mix(.47,1.,beam);
  float facing=pow(1.-max(dot(n,V),0.),4.);
  // Reflections come from broad studio panels, not from the note colour.
  float panel=pow(max(0.,dot(R,normalize(vec3(.37,.74,-.52)))),6./rough);
  float strip=pow(max(0.,dot(R,normalize(vec3(-.67,.71,.3)))),15./rough);
  float glint=pow(max(0.,dot(R,L)),4./(rough*rough));
  vec3 spec=(key*glint*lit*.64+sky*(.39*panel+.62*strip+.19*facing))*(.08+.72*mask+(actor?.53:onyx?.34:.09));
  vec3 linear=(albedo*(bounce+direct)*ao+spec*ao)*vignette;
  if(actor)linear+=albedo*.16;
  vec3 result=pow(vec3(1.)-exp(-linear*(onyx?1.64:1.34)),vec3(.46));
  frag=vec4(result,1.);
}`;
