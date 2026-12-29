import { RECITALS, recital, LAYOUTS, BURSTS, TAILS } from './recitals.js';
import { RHYTHM_STAGE_COLORS, RHYTHM_INK } from '../palette.js';
import { concert, DEFAULT_THEME_SOURCE, FIRST_CONCERT, isRecitalSkin } from './concert.js';
export { DEFAULT_THEME_SOURCE, isRecitalSkin };
import { clamp, digest } from './score.js';
import { poseFields } from './theme-transform.js';

export const THEME_NAMES=RECITALS.map(x=>x.name);
export const SHAPES=['signature','capsule','star','diamond','petal','pulse','disk','pearl','bud','hex'];
export const LAYERS=['back','tracks','tails','heads','caps','ring','grade'];
export const EASE=['linear','out','soft'];
const choice=(a,k,f)=>a.includes(k)?k:f;
const value=(n,min,max,f)=>typeof n==='number'&&Number.isFinite(n)?clamp(n,min,max):f;
const color=(s,f)=>typeof s==='string'&&/^#[0-9a-fA-F]{6}$/.test(s)?s:f;
const text=(s,max=64)=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
const layer=k=>({key:k,locked:false,visible:true,opacity:1,scale:1,frames:[]});
export function preset(index=DEFAULT_THEME_SOURCE) {
  const i=Number.isInteger(index)&&index>=0&&index<RECITALS.length?index:0;
  const skin=concert(i);
  if(skin){
    return {id:'preset-'+i,version:1,base:skin.top,fade:skin.foot,ink:RHYTHM_INK.sailLight,
      name:skin.name,source:i,author:'FuFumidi',parent:'',license:'personal',
      holdColor:skin.hold,layout:'line',burst:skin.burst,tail:skin.tail,hints:false,arc:0,glow:.56,
      particles:5,hold:.81,size:1,decay:415,
      keys:Array.from({length:6},()=>({color:skin.tap,shape:'signature',curve:0})),
      layers:['back','tracks','caps','tails','heads','ring','grade'].map(layer)};
  }
  const [base,fade,left,right,ink]=RHYTHM_STAGE_COLORS[i];
  const {layout,burst,tail}=recital(i),group=i%6;
  return {id:'preset-'+i,version:1,base,fade,ink,name:THEME_NAMES[i],source:i,author:'FuFumidi',parent:'',
    license:'personal',layout,burst,tail,hints:false,arc:layout==='line'?0:layout==='fan'?1.5:4,glow:[.55,.76,.45,.35,.85,0][group],particles:[4,6,3,5,4,0][group],
    hold:[.55,.23,.28,.64,.38,.44][group],size:1,decay:[385,330,475,420,210,290][group],
    keys:Array.from({length:6},(_,k)=>({color:k<3?left:right,shape:'signature',curve:0})),
    layers:LAYERS.map(layer)};
}
export const THEMES=THEME_NAMES.map((_,i)=>preset(i));
// The extra gallery-only design was added last. Insert it in the visual
// order without changing the source numbers of the existing scores.
const galleryOrder=theme=>concert(theme.source)?.id==='frost'?45.5:theme.source;
export const THEME_CATALOG=[...THEMES.slice(FIRST_CONCERT).sort((a,b)=>galleryOrder(a)-galleryOrder(b)),
  ...THEMES.slice(0,FIRST_CONCERT)];
// Repertoire order is independent of the gallery and the IDs stored by old saves.
const recommended=[48,45,46,33,30,39,43,47,50,26,32,34,27,49,37,36,35,48,31];
export const recommendedTheme=i=>preset(Number.isInteger(i)?recommended[i]:DEFAULT_THEME_SOURCE);
function keyframe(raw) {
  return {at:Math.round(value(raw?.at,0,1000,0)),color:color(raw?.color,''),scale:value(raw?.scale,.55,1.45,1),
    opacity:value(raw?.opacity,.25,1,1),ease:choice(EASE,raw?.ease,'linear')};
}
export function cleanTheme(raw) {
  const base=preset(raw?.source??0);
  if(!raw||!Array.isArray(raw.keys)||raw.keys.length!==6||!Array.isArray(raw.layers)||raw.layers.length!==LAYERS.length||
    new Set(raw.layers.map(x=>x?.key)).size!==LAYERS.length)throw Error('invalid');
  const id=text(raw.id,64);
  return {id:/^[0-9a-z_-]+$/i.test(id)?id:'custom',name:text(raw.name)||base.name,version:Math.round(value(raw.version,1,1e6,1)),
    author:text(raw.author),parent:text(raw.parent,192),license:choice(['CC0','CC BY 4.0','personal','CC BY-ND 4.0'],raw.license,'personal'),
    source:base.source,base:color(raw.base,base.base),fade:color(raw.fade,base.fade),ink:color(raw.ink,base.ink),
    ...(isRecitalSkin(base.source)?{holdColor:color(raw.holdColor,base.holdColor)}:{}),
    layout:choice(LAYOUTS,raw.layout,base.layout),burst:choice(BURSTS,raw.burst,base.burst),
    tail:choice(TAILS,raw.tail,base.tail),hints:!!raw.hints,
    // Keep the canonical payload of existing .futheme files byte-for-byte stable.
    ...(raw.guides===false?{guides:false}:{}),...(raw.centerGuide===true?{centerGuide:true}:{}),
    ...(raw.chordLinks===false?{chordLinks:false}:{}),...(raw.comboFx===false?{comboFx:false}:{}),
    arc:value(raw.arc,0,5,base.arc),glow:value(raw.glow,0,1,base.glow),particles:Math.round(value(raw.particles,0,8,base.particles)),
    hold:value(raw.hold,.1,.95,base.hold),size:value(raw.size,.65,1.35,1),decay:Math.round(value(raw.decay,100,850,base.decay)),
    keys:raw.keys.map((key,i)=>({color:color(key?.color,base.keys[i].color),curve:value(key?.curve,-.32,.32,0),
      shape:choice(SHAPES,key?.shape,base.keys[i].shape)})),
    layers:raw.layers.map(v=>{
      if(!LAYERS.includes(v?.key)||!Array.isArray(v.frames)||v.frames.length>24)throw Error('invalid');
      return {key:v.key,visible:v.visible!==false,locked:!!v.locked,opacity:value(v.opacity,.12,1,1),
        scale:value(v.scale,.55,1.45,1),...poseFields(v),frames:v.frames.map(keyframe).sort((a,b)=>a.at-b.at)};
    })};
}
function blend(from,to,k){
  if(!from||!to)return from||to||'';
  let result='#';
  for(let i=1;i<7;i+=2)result+=Math.round(parseInt(from.slice(i,i+2),16)*(1-k)+parseInt(to.slice(i,i+2),16)*k).toString(16).padStart(2,'0');
  return result;
}
export function styleAt(item,ms){
  if(!item.frames.length)return item;
  let a=item.frames[0],b=item.frames.at(-1);
  for(const f of item.frames){if(f.at>ms){b=f;break;}a=f;}
  let k=clamp((ms-a.at)/Math.max(1,b.at-a.at),0,1);
  if(a.ease==='out')k=1-(1-k)**3;
  if(a.ease==='soft')k=k*k*(3-2*k);
  return {...item,color:blend(a.color,b.color,k),scale:a.scale+(b.scale-a.scale)*k,opacity:a.opacity+(b.opacity-a.opacity)*k};
}
export function arcAt(s,i,height=100){
  const unit=isRecitalSkin(s?.source)?height*.0075:1;
  return -(s?.arc??2.75)*((i-2.5)**2-.25)*unit;
}
export function keyStyle(theme,index,contrast=false){
  if(!theme?.keys[index])return {};
  const cap=theme.layers.find(x=>x.key==='caps');
  return {'--arc':arcAt(theme,index)+(isRecitalSkin(theme.source)?'vh':'px'),'--key-opacity':contrast?1:cap.visible?Math.max(.4,cap.opacity):.22,
    '--key-color':contrast?'var(--rh-ice)':theme.keys[index].color,
    '--cap-radius':theme.source===4?'4px':theme.source===2?'10px':'24px'};
}
export function publicBackground(raw={}) {
  return {type:choice(['author','sleeve','color','gradient','stone','light','image','video'],raw?.type,'author'),
    color:color(raw?.color,THEMES[0].base),fit:raw?.fit==='contain'?'contain':'cover',
    brightness:value(raw?.brightness,.2,1.4,.85),mask:value(raw?.mask,0,.9,.26),blur:value(raw?.blur,0,22,0),
    motion:value(raw?.motion,0,1,.6),frozen:!!raw?.frozen};
}
// An explicit personal choice wins. Only visual chart assets have a background
// of their own. An audio sample on its own still gets the track's sleeve.
export function performanceBackground(saved, assets = []) {
  if (saved) return publicBackground(saved);
  const supplied = assets?.some(asset => asset?.role === 'backdrop' || asset?.role === 'video');
  return publicBackground({ type: supplied ? 'author' : 'sleeve' });
}
export const chooseLook=(state,key,session)=>session||state?.songs?.[key]||state?.global||null;
export async function themePackage(raw){
  const theme=cleanTheme(raw);
  const hash=await digest(JSON.stringify(theme));
  const hasOptions=['guides','centerGuide','chordLinks','comboFx'].some(key=>Object.hasOwn(theme,key));
  const positioned=theme.layers.some(layer=>layer.angle||layer.dx||layer.dy);
  return {format:'fu-theme',schema:1,minimum:positioned?'7.8.3':hasOptions?'7.8.1':'7.7.2',theme,hash};
}
export async function importTheme(value){
  if(value?.format!=='fu-theme'||value.schema!==1||!value.theme)throw Error('invalid');
  const safe=await themePackage(value.theme);
  // Refuse extra fields such as custom CSS, URLs and embedded user paths.
  const canonical=obj=>Array.isArray(obj)?obj.map(canonical):obj&&typeof obj==='object'?
    Object.fromEntries(Object.keys(obj).sort().map(key=>[key,canonical(obj[key])])):obj;
  if(value.hash!==safe.hash||JSON.stringify(canonical(value))!==JSON.stringify(canonical(safe)))throw Error('invalid');
  return safe.theme;
}
