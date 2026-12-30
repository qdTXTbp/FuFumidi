<script setup>
import { surfaceScale } from '../../core/rhythm/surface-scale.js';
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch, nextTick } from 'vue';
import Icon from '../Icon.vue';
import { rhythm } from './useRhythm.js';
import StageBackground from './StageBackground.vue';
import StageControls from './StageControls.vue';
import RhythmScenery from './RhythmScenery.vue';
import RecitalGallery from './RecitalGallery.vue';
import RecitalSwatch from './RecitalSwatch.vue';
import RecitalExchange from './RecitalExchange.vue';
import RecitalCoin from './RecitalCoin.vue';
import { THEME_PRICE } from '../../core/rhythm/rewards.js';
import { movable,rotatable,moveLayer,applyScale,poseFields,mutatePose } from '../../core/rhythm/theme-transform.js';
import { useThemeCanvas } from './useThemeCanvas.js';
import { fieldLocked,themeFields } from '../../core/rhythm/theme-fields.js';
import { useThemeSorter } from './useThemeSorter.js';
import { LAYOUTS, BURSTS, TAILS, recital } from '../../core/rhythm/recitals.js';
import { get, save } from '../../core/rhythm/archive.js';
import { uid } from '../../core/rhythm/score.js';
import { readJSON, saveFile } from '../../core/rhythm/package.js';
import { preset, THEMES, SHAPES, cleanTheme, publicBackground, themePackage, importTheme } from '../../core/rhythm/theme.js';
import { drawSix, drawDesign, stageBackdrop, shadeMedia } from '../../core/rhythm/stage-art.js';
import { keyName, SIX_KEYS } from '../../core/rhythm/input.js';
import { t } from '../../core/i18n.js';

const r=rhythm();
const area=ref('cabinet'),still=ref(true),stageBox=ref(null);
const details=ref(false);
const keyLabels=computed(()=>(r.sixKeys||SIX_KEYS).map(keyName));
const cabinet=computed(()=>area.value==='cabinet');
const closeup=computed(()=>area.value==='rail');
const editing=computed(()=>area.value==='edit');
const appliedTheme=computed(()=>r.look?.theme||preset());
const nowApplied=computed(()=>appliedTheme.value.id);
const draft=ref(cleanTheme(r.look?.theme||preset())),bg=ref(publicBackground(r.look?.background));
const local=shallowRef(r.look?.blob||null),background=ref(null),display=ref(null);
const mediaInput=ref(null),themeInput=ref(null);
const preview=computed(()=>({theme:draft.value,background:bg.value,blob:local.value}));
const base=shallowRef(cleanTheme(draft.value)),comparison=ref(false),playing=ref(true);
const active=ref('heads'),key=ref(3),link=ref('one'),phase=ref(670),scope=ref(r.music?'song':'global');
const undo=ref([]),redo=ref([]),saved=ref(''),mine=ref(''),issue=ref(''),backup=shallowRef(null),busy=ref(false);
const layer=computed(()=>draft.value.layers.find(v=>v.key===active.value));
const originKey=v=>v.id+'/'+v.version;
const external=ref([]);
const pendingImport=ref('');
const incoming=computed(()=>pendingImport.value===originKey(draft.value));
const imported=computed(()=>incoming.value||external.value.includes(originKey(draft.value)));
const offer=shallowRef(null),milestone=ref('');
const redeemed=computed(()=>r.wallet.owned.length);
const owned=computed(()=>r.hasTheme(draft.value.source));
function explain(){
  issue.value='';
  offer.value={};
}
function protect(action,perform){
  if(busy.value||offer.value)return;
  milestone.value='';issue.value=saved.value='';
  if(owned.value)return run(perform);
  // A quote is an in-memory UI action. Never persist or reuse it across
  // screens and never debit on preview, editing, import or cancellation.
  offer.value={theme:snapshot(),action,perform};
}
async function redeem(){
  const requested=offer.value;
  if(!requested?.theme||busy.value||requested.theme.source!==draft.value.source||r.wallet.balance<THEME_PRICE)return;
  const before=redeemed.value;
  await run(async()=>{
    if(!owned.value&&!await r.redeemTheme(requested.theme.source)){
      issue.value=t('兑换未完成，请重试');return;
    }
    if(offer.value!==requested||!owned.value)return;
    offer.value=null;
    milestone.value=before<5&&redeemed.value>=5?t('已兑换满 5 套主题'):t('已兑换，可在本机重复使用');
    await requested.perform();
  });
}
function tryTheme(){
  return run(()=>r.launch({preview:true,look:{
    theme:snapshot(),background:publicBackground(bg.value),
    blob:['image','video'].includes(bg.value.type)?local.value:null
  }}));
}
const noCopy=computed(()=>imported.value&&draft.value.license==='CC BY-ND 4.0');
const readOnly=computed(()=>imported.value||comparison.value||busy.value);
const locked=computed(()=>layer.value.locked||readOnly.value);
const sharedLocked=field=>fieldLocked(draft.value,field);
const curveLocked=computed(()=>sharedLocked('curve'));
const frame=computed(()=>layer.value.frames.find(f=>f.at===phase.value));
const labels=computed(()=>({back:t('舞台光效'),tracks:t('轨迹'),tails:t('长按条'),heads:t('音头'),caps:t('键帽'),ring:t('命中光环'),grade:t('判定文字')}));
const shapes=computed(()=>({signature:t('主题原型'),capsule:t('圆角'),star:t('星芒'),diamond:t('菱形'),petal:t('花瓣'),pulse:t('切角'),disk:t('圆盘'),pearl:t('珍珠'),hex:t('六边形'),bud:t('花苞')}));
const panes=computed(()=>({score:t('谱面'),layers:t('图层'),scene:t('背景'),share:t('分享')}));
const pane=ref('score'),panel=ref(null);
watch(pane,()=>{if(panel.value)panel.value.scrollTop=0;});
const designs=computed(()=>({
  line:t('平行'),arc:t('弧线'),fan:t('扇形'),
  ripple:t('涟漪'),bloom:t('绽放'),prism:t('棱镜'),streak:t('流星'),
  ribbon:t('丝带'),lace:t('蕾丝'),twin:t('双弦'),thread:t('丝线')
}));
const systemMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const reduced=ref(systemMotion.matches);
function updateMotion(e){reduced.value=e.matches;}
const quiet=computed(()=>reduced.value||r.o.reduceMotion||r.feel?.flash===false);
const own=computed(()=>r.themes.filter(s=>s.id===draft.value.id).sort((a,b)=>b.version-a.version));
const media=computed(()=>bg.value.type!=='author');
const flat=computed(()=>bg.value.type==='sleeve'||bg.value.type==='color');
const dirty=ref(false);
let handle=0,lastFrame=0,storageTimer,observer;
const snapshot=()=>cleanTheme(draft.value);
function checkpoint(before){
  if(imported.value)return;
  const current=before?.layers?before:snapshot();
  if(JSON.stringify(undo.value.at(-1))!==JSON.stringify(current))undo.value=[...undo.value.slice(-49),current];
  redo.value=[];dirty.value=true;saved.value='';
}
const fields=themeFields(snapshot,checkpoint,before=>{draft.value=before;glide=null;});
function beginField(e){
  if(readOnly.value||!e.target.closest('[data-theme-field]')||!e.target.matches('input,select'))return;
  fields.begin(e.target);
}
function commitField(e){
  if(fields.finish(e.target))saveLater();
}
function travel(back){
  if(busy.value||canvas.cancel()||sorter.cancel())return;
  fields.finish();
  const [from,to]=back?[undo,redo]:[redo,undo];
  if(!from.value.length)return;
  to.value.push(snapshot());draft.value=from.value.pop();dirty.value=true;saved.value='';
  comparison.value=false;
}
function setTheme(v){
  canvas.cancel();sorter.cancel();fields.finish();
  glide=null;rangeKey='';
  if(dirty.value)writeDraft();
  if(v.source!==draft.value.source)milestone.value='';
  pendingImport.value='';
  base.value=cleanTheme(v);draft.value=cleanTheme(v);comparison.value=false;
  mine.value=r.themes.some(x=>originKey(x)===originKey(v))?originKey(v):'';
  undo.value=[];redo.value=[];dirty.value=false;issue.value=saved.value='';
  if(draft.value.license==='CC BY-ND 4.0')active.value='heads';
}
function copy(blank=false){
  if(!blank&&noCopy.value)return;
  const source=blank?preset():snapshot();
  source.id=uid();source.version=1;
  source.parent=blank?'':[source.author,source.name,source.parent].filter(Boolean).join(' · ').slice(0,192);
  source.name=blank?t('新建主题'):t(source.name)+' · '+t('副本');
  source.author='';source.license='personal';
  if(blank){source.glow=source.particles=0;source.arc=0;for(const k of source.keys)k.shape='capsule';}
  setTheme(source);dirty.value=true;
}
function setKeys(prop,val){
  if(readOnly.value||sharedLocked(prop))return;
  draft.value.keys.forEach((k,i)=>{
    if(link.value==='all'||key.value===i||link.value==='hand'&&Math.floor(i/3)===Math.floor(key.value/3))k[prop]=val;
  });
}
// Preview geometry is transient. Saves, exports, hit tests and undo only see the chosen layout.
let glide=null,rangeKey='',drawerSlide=null;
function appearanceAt(now){
  const source=comparison.value?base.value:draft.value;
  if(!glide)return source;
  const elapsed=Math.max(0,now-glide.start)/310;
  if(elapsed>=1||quiet.value||comparison.value){glide=null;return source;}
  const k=(1-elapsed)**3,spread=Number(source.layout==='fan');
  return {...source,previewSpread:spread+(glide.from-spread)*k,arc:source.arc+(glide.arc-source.arc)*k};
}
function drawerAt(now){
  const end=Number(details.value);
  if(!drawerSlide)return end;
  const t=Math.max(0,now-drawerSlide.start)/260;
  if(t>=1||quiet.value||!closeup.value){drawerSlide=null;return end;}
  return end+(drawerSlide.from-end)*(1-t)**3;
}
watch(area,()=>{details.value=false;glide=drawerSlide=null;rangeKey='';});
watch(details,(on,was)=>{
  if(quiet.value||!closeup.value){drawerSlide=null;return;}
  const start=performance.now();
  const from=drawerSlide?drawerSlide.from+(Number(was)-drawerSlide.from)*(1-(1-Math.min(1,(start-drawerSlide.start)/260))**3):Number(was);
  drawerSlide={start,from};
});
function setLayout(value){
  if(readOnly.value||sharedLocked('layout')||!['fan','line','arc'].includes(value)||value===draft.value.layout)return;
  const start=performance.now(),old=appearanceAt(start);
  glide=quiet.value||comparison.value?null:{start,from:old.previewSpread??Number(old.layout==='fan'),arc:old.arc};
  draft.value.layout=value;
  draft.value.arc=value==='line'?0:value==='arc'?4:3.45;
}
function editBackdrop(){
  if(!owned.value)setTheme(appliedTheme.value);
  openDesk('scene');
}
function openDesk(tab='score'){
  area.value='edit';pane.value=tab;comparison.value=false;
  still.value=false;playing.value=!quiet.value;
  if(!r.music)scope.value='global';
  nextTick(()=>{draw();panel.value?.scrollTo(0,0);});
}
function openCover(v){
  const start=!closeup.value;
  // While browsing a series, preserve the player's chosen lane geometry.
  // Selecting a saved or imported design still restores the complete design.
  if(v){
    const {layout:kind,arc}=draft.value;
    const keep=!start&&v.id?.startsWith('preset-')&&draft.value.id.startsWith('preset-');
    setTheme(v);
    if(keep){draft.value.layout=kind;draft.value.arc=arc;}
  }
  if(!r.music)scope.value='global';
  area.value='rail';comparison.value=false;
  if(start){still.value=quiet.value;playing.value=!quiet.value;}
  nextTick(draw);
}
function leavePreview(){
  canvas.cancel();sorter.cancel();
  if(editing.value){openCover();return;}
  area.value='cabinet';playing.value=false;still.value=true;comparison.value=false;
}
function goBack(e){
  if(editing.value&&fields.cancel()){e.preventDefault();e.stopPropagation();return;}
  if(details.value&&!e.defaultPrevented){e.preventDefault();e.stopPropagation();details.value=false;return;}
  if(e.defaultPrevented||offer.value||cabinet.value||r.run||r.result||r.settingsPage||r.publishForm||e.target.matches('input,select,textarea'))return;
  e.stopPropagation();e.preventDefault();leavePreview();
}
function changeFormat(id){
  if(readOnly.value||sharedLocked('layout')||id===draft.value.layout)return;
  checkpoint();
  setLayout(id);
  r.playCue?.('select');
}
function quickOption(id,value){
  if(readOnly.value||sharedLocked(id))return;
  if(id==='glow'||id==='back'){
    const back=draft.value.layers.find(v=>v.key==='back');
    if(!Number.isFinite(value)||(id==='back'&&back.locked))return;
    if(rangeKey!==id)checkpoint();
    rangeKey=id;
    const level=Math.min(1,Math.max(0,value));
    if(id==='glow')draft.value.glow=level;
    else{
      back.visible=level>0;
      if(back.visible)back.opacity=Math.max(.12,level);
    }
  }else if(['guides','centerGuide','chordLinks','comboFx','hints'].includes(id)){
    rangeKey='';
    checkpoint();
    draft.value[id]=!!value;
    r.playCue?.('select');
  }
}
function motionPreview(){
  if(still.value){still.value=false;playing.value=true;}
  else if(playing.value)playing.value=false;
  else {still.value=true;playing.value=false;}
  nextTick(draw);
}
function setScenery({blob}){
  if(!(blob instanceof Blob))return;
  local.value=blob;bg.value.type='image';issue.value='';
  saved.value='';
}
function mirror(){
  if(readOnly.value||sharedLocked('color'))return;
  const before=snapshot();
  draft.value.keys=draft.value.keys.slice().reverse().map(k=>({...k,curve:-k.curve}));
  if(JSON.stringify(snapshot())!==JSON.stringify(before))checkpoint(before);
  key.value=5-key.value;
}
const canvas=useThemeCanvas({display,draft,layer,key,active,playing,editing,comparison,imported:readOnly,
  snapshot,setKeys,checkpoint,repaint,saveLater,curveLocked});
const snap=canvas.mode;
const layerRows=computed(()=>[draft.value.layers.find(v=>v.key==='back'),...draft.value.layers.filter(v=>v.key!=='back')]);
const canMove=(from,to)=>!readOnly.value&&!canvas.busy.value&&moveLayer(layerRows.value,from,to)!==layerRows.value;
function toggleLayer(id,field){
  if(readOnly.value||canvas.busy.value||sorter.active)return;
  const item=draft.value.layers.find(v=>v.key===id);
  if(!item||field==='visible'&&item.locked)return;
  checkpoint();item[field]=!item[field];
}
function selectLayer(id){
  if(canvas.busy.value)return;
  // Show a fresh hit when selecting a transient effect on a quiet frame.
  if(id==='grade'||id==='ring')jump(210);
  canvas.focus(id,key.value);
}
function orderLayers(from,to){
  if(!canMove(from,to))return;
  checkpoint();
  draft.value.layers=moveLayer(layerRows.value,from,to);
  selectLayer(from);
}
const sorter=useThemeSorter({container:panel,allowed:canMove,commit:orderLayers});
function hotkey(e){
  if(!editing.value||!e.ctrlKey&&!e.metaKey||e.target.closest('input:not([type=range]):not([type=checkbox]),textarea,[contenteditable=true]'))return;
  const k=e.key.toLowerCase();
  if(k!=='z'&&k!=='y')return;
  e.preventDefault();e.stopPropagation();
  if(!e.repeat)travel(k==='z'&&!e.shiftKey);
}
function resetDesign(){
  if(readOnly.value||draft.value.layers.some(v=>v.locked))return;
  const {id,author,name,version,license,parent}=draft.value;
  const next={...preset(draft.value.source),id,author,name,version,license,parent};
  if(JSON.stringify(snapshot())===JSON.stringify(cleanTheme(next)))return;
  checkpoint();
  draft.value=next;
  comparison.value=false;
}
function resizeLayer(scale){
  const initial=(fields.initial||snapshot()).layers.find(v=>v.key===active.value);
  applyScale(layer.value,initial,scale/initial.scale);
}
const percent=value=>Math.round((value||0)*10000)/100;
function poseNumber(v,id){
  return id==='angle'?v.angle||0:id==='scale'?Math.round(v.scale*100):percent(v[id]);
}
const poseControls=computed(()=>{
  const v=layer.value,rows=[];
  function add(id,label,min,max,step,grid){
    rows.push({id,label,min,max,step,grid,key:v.key,value:poseNumber(v,id),unit:id==='angle'?'°':'%'});
  }
  // Derive the editor bounds from the same pose rules as canvas gestures.
  // Fixed judgement geometry must never acquire position fields.
  if(movable(v.key)){
    const low=poseFields({key:v.key,dx:-1,dy:-1}),high=poseFields({key:v.key,dx:1,dy:1});
    add('dx',t('水平位置'),percent(low.dx),percent(high.dx),.01,2.5);
    add('dy',t('垂直位置'),percent(low.dy),percent(high.dy),.01,2.5);
  }
  add('scale',t('图层缩放'),55,145,1,5);
  if(rotatable(v.key))add('angle',t('旋转'),-180,179.9,.1,15);
  return rows;
});
function setPoseNumber(field,value){
  const v=layer.value;
  if(!Number.isFinite(value)||field.key!==v.key||locked.value||!v.visible||canvas.busy.value||sorter.active)return;
  const n=Math.max(field.min,Math.min(field.max,value));
  if(field.id==='scale'){resizeLayer(Math.round(n)/100);return;}
  const source=(fields.initial||snapshot()).layers.find(item=>item.key===v.key);
  if(field.id==='angle'&&rotatable(v.key))mutatePose(v,source,'rotate',n-(source.angle||0),0);
  else if(movable(v.key))mutatePose(v,source,'move',
    field.id==='dx'?n/100-(source.dx||0):0,field.id==='dy'?n/100-(source.dy||0):0);
}
function enterPose(field,input){
  setPoseNumber(field,input.valueAsNumber);
  input.value=poseNumber(layer.value,field.id);
}
function stepPose(field,direction){
  fields.finish();
  const before=snapshot(),value=poseNumber(layer.value,field.id);
  const next=snap.value==='grid'?
    ((direction>0?Math.floor:Math.ceil)(value/field.grid)+direction)*field.grid:
    value+direction*(snap.value==='fine'?field.step:1);
  setPoseNumber(field,next);
  if(JSON.stringify(before)!==JSON.stringify(snapshot())){checkpoint(before);saveLater();}
}
function discardDesign(){
  canvas.cancel();sorter.cancel();fields.cancel();clearTimeout(storageTimer);
  draft.value=cleanTheme(base.value);comparison.value=false;
  undo.value=[];redo.value=[];dirty.value=false;saved.value='';
}
const handleHint=computed(()=>{
  if(comparison.value)return t('原版对照');
  if(imported.value)return t('复制并编辑');
  if(layer.value.locked)return t('锁定');
  if(!layer.value.visible)return t('已隐藏');
  if(movable(active.value))return t('拖动位置');
  if(['tracks','tails','heads'].includes(active.value))return curveLocked.value?t('请先解锁图层'):t('横拖调节轨迹');
  return t('判定位置固定');
});
const readout=computed(()=>{
  const v=layer.value;
  const pos=movable(v.key)?'X '+Math.round((v.dx||0)*100)+'%  Y '+Math.round((v.dy||0)*100)+'%':
    ['tracks','tails','heads'].includes(v.key)?keyLabels.value[key.value]+'  '+draft.value.keys[key.value].curve.toFixed(2):'';
  return [pos,Math.round(v.scale*100)+'%',rotatable(v.key)?(v.angle||0)+'°':''].filter(Boolean).join('  ·  ');
});
watch([area,pane,()=>r.active,()=>r.run],()=>{canvas.cancel();sorter.cancel();});
function toggleFrame(){
  if(locked.value||!layer.value.visible||!frame.value&&layer.value.frames.length>=24)return;
  checkpoint();playing.value=false;
  if(frame.value)layer.value.frames=layer.value.frames.filter(x=>x.at!==phase.value);
  else {
    layer.value.frames.push({at:phase.value,scale:layer.value.scale,opacity:layer.value.opacity,ease:'out',color:draft.value.keys[key.value].color});
    layer.value.frames.sort((a,b)=>a.at-b.at);
  }
}
watch(()=>r.stageMedia, value=>{
  if(!value)return;
  r.stageMedia=null;
  editBackdrop();
  acceptMedia(value);
},{immediate:true});
function chooseFile(e){
  const file=e.target.files?.[0];e.target.value='';if(file)acceptMedia(file);
}
function acceptMedia(file){
  if(!['image/png','image/jpeg','image/webp','video/mp4','video/webm'].includes(file.type)||file.size>256*1024*1024){
    issue.value=t('请选择 256 MB 以内的图片或视频');return;
  }
  issue.value=saved.value='';local.value=file.slice(0,file.size,file.type);
  bg.value.type=file.type.includes('video')?'video':'image';
}
async function run(fn){
  if(busy.value)return;
  issue.value=saved.value='';busy.value=true;
  try{await fn();}catch(e){if(e.message!=='canceled')issue.value=e.message==='invalid'?t('主题包无效'):e.message;}
  finally{busy.value=false;}
}
async function receive(entry){
  setTheme(entry);
  if(owned.value)return persist(true);
  // A restricted import remains a read-only preview until the user
  // chooses to save it. A CC BY-ND import cannot be modified in this state.
  pendingImport.value=originKey(entry);saved.value=t('免费预览和试玩，应用或保存前需要兑换。');
}
async function importFile(e){
  const file=e.target.files?.[0];e.target.value='';if(!file)return;
  await run(async()=>{
    const entry=await importTheme(readJSON(await r.readFile(file,128*1024),128*1024));
    if(entry.id.startsWith('preset-')||entry.license==='personal'||!entry.author)throw Error('invalid');
    if(r.themes.some(v=>originKey(v)===originKey(entry))){issue.value=t('已保留本地同版本');return;}
    await receive(entry);
  });
}
async function apply(){
  if(!r.music)scope.value='global';
  const blob=['image','video'].includes(bg.value.type)?local.value:null;
  await r.applyLook(snapshot(),bg.value,blob,scope.value);
  saved.value=scope.value==='global'&&r.look?.theme.id!==draft.value.id?
    t('全局外观已应用，本曲继续使用单曲设置'):t('外观已应用');
}
async function persist(importing=false){
  if(!owned.value)throw Error('invalid');
  const theme=snapshot();
  if(!importing&&theme.id.startsWith('preset-')){
    theme.id=uid();theme.parent='FuFumidi · '+t(THEMES[theme.source].name);
    if(theme.author==='FuFumidi')theme.author='';
  }
  const older=own.value[0];
  if(!importing&&imported.value)throw Error(t('请复制后再编辑'));
  if(!importing&&older)theme.version=Math.max(older.version,theme.version)+1;
  if(theme.version>1e6)throw Error('invalid');
  if(importing&&r.themes.some(v=>v.id===theme.id&&v.version===theme.version)){
    issue.value=t('已保留本地同版本');return;
  }
  const all=[theme,...r.themes.map(cleanTheme)];
  if(importing){
    external.value=[...new Set([...external.value,originKey(theme)])];
    await save('profile','externalThemes',[...external.value]);
  }
  await save('profile','stageThemes',all);
  dirty.value=false;r.themes=all;setTheme(theme);mine.value=theme.id+'/'+theme.version;saved.value=t('已保存');
}
function requestShare(){
  const source=draft.value;
  if(!source.author.trim()||source.license==='personal'||source.author==='FuFumidi'&&source.id.startsWith('preset-')){
    issue.value=t('请填写作者并选择分享许可');return;
  }
  protect(t('导出主题'),share);
}
async function share(){
  if(!draft.value.author.trim()||draft.value.author==='FuFumidi'&&draft.value.id.startsWith('preset-')||draft.value.license==='personal'){issue.value=t('请填写作者并选择分享许可');return;}
  if(dirty.value||!own.value.length)await persist(incoming.value);
  const pkg=await themePackage(snapshot());
  await saveFile(pkg.theme.name+'.futheme',pkg);
  saved.value=t('主题只含样式和署名，个人背景已排除');
}
async function thumbnail(){
  const blob=await new Promise(resolve=>display.value.toBlob(resolve,'image/png'));
  if(!blob)throw Error(t('生成失败'));
  await saveFile(draft.value.name+'.png',new Uint8Array(await blob.arrayBuffer()));
}
async function reset(){
  await r.resetLook(scope.value);setTheme(r.look.theme);bg.value=publicBackground(r.look.background);local.value=r.look.blob;
}
function jump(k){playing.value=false;phase.value=k;}
// A silent demonstration of targets and gestures. It never starts a song or adds a score.
const pattern=[[0,0],[1,160],[3,320],[5,320],[2,500,1050],[4,640],[5,790],[3,910]];
const targets=[];
for(let repeat=-1;repeat<=2;repeat++)for(const [lane,at,end] of pattern){
  targets.push({lane,at:at+repeat*1000,end:(end||at)+repeat*1000,kind:end?'hold':'tap',refs:[]});
}
const sim={options:{speed:1,reduceMotion:false},mode:'fall',stats:{combo:0},music:{bars:[{at:0,end:3000,num:6,beat:500}]},
  chart:{targets},begin:0,limit:targets.length,status:new Uint8Array(targets.length),holds:new Map(),hits:[],now:0,
  visualAt:i=>targets[i].at>sim.now};
function draw(){
  const cv=display.value;
  if(cabinet.value||!cv||!cv.clientWidth||!cv.clientHeight)return;
  const w=cv.clientWidth,h=cv.clientHeight,dpr=surfaceScale(w,h,Math.min(devicePixelRatio||1,1.7));
  const width=Math.floor(w*dpr),height=Math.floor(h*dpr);
  if(cv.width!==width||cv.height!==height){cv.width=width;cv.height=height;}
  const c=cv.getContext('2d');
  c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,w,h);
  const currentTime=performance.now(),theme=appearanceAt(currentTime);
  const now=phase.value;sim.now=now;sim.holds.clear();sim.hits=[];
  const pressed=new Set();
  for(const [i,v] of targets.entries()){
    if(v.at<=now&&v.end>now)sim.holds.set(i,{i});
    if(v.at<=now&&v.end+90>now)pressed.add(v.lane);
    if(v.at<=now&&v.at+theme.decay>now)sim.hits.push({at:v.at,lane:v.lane,points:1,grade:'perfect',delta:0});
  }
  sim.options.reduceMotion=quiet.value;
  sim.options.veil=!!r.o.veil;
  sim.options.noteMode=r.o.noteMode;
  const fieldHeight=closeup.value?Math.max(h*.8,h-56):h;
  const railWidth=Math.min(w*.931,w-(stageBox.value?.offsetWidth||0)+Math.min(96,w*.075));
  const drawerWidth=w<=520?Math.min(300,w*.9):w<=800?Math.min(300,w*.56):Math.min(335,w*.42);
  const fieldWidth=closeup.value?railWidth+(Math.max(w*.44,w-drawerWidth)-railWidth)*drawerAt(currentTime):w;
  const keys=r.sixKeys||SIX_KEYS;
  if(!media.value&&!still.value)stageBackdrop(c,w,h,theme,now,quiet.value||bg.value.frozen?0:bg.value.motion,phase.value);
  else if(media.value){
    background.value?.render(now,still.value||!playing.value);
    shadeMedia(c,w,h);
  }
  const regions=editing.value?[]:undefined;
  if(still.value&&!editing.value){
    drawDesign(c,w,h,theme,{keys,media:media.value,flat:flat.value,fieldWidth,fieldHeight,feel:r.feel});
    return;
  }
  drawSix(c,w,h,sim,{theme,beat:500,grades:{perfect:t('完美')},phase:now,pressed,preview:true,regions,feel:r.feel,
    media:media.value,flat:flat.value,motion:bg.value.frozen?0:bg.value.motion,keys,fieldWidth,fieldHeight},v=>keyName(keys[v.lane]));
  if(regions)canvas.draw(c,regions,w,h);
}
function frameLoop(ms){
  handle=0;
  if(cabinet.value||!display.value||!r.active||r.run)return;
  const live=!still.value&&playing.value;
  if(!live&&!glide&&!drawerSlide)return;
  if(glide||drawerSlide||!lastFrame||ms-lastFrame>=(quiet.value?70:15)){
    if(lastFrame&&live)phase.value=Math.round((phase.value+Math.max(0,Math.min(90,ms-lastFrame))*.55)%1000);
    draw();lastFrame=ms;
  }
  if(live||glide||drawerSlide)handle=requestAnimationFrame(frameLoop);
  else lastFrame=0;
}
function repaint(){
  if(!display.value)return;
  if(cabinet.value||!r.active||r.run){
    background.value?.suspend();
    cancelAnimationFrame(handle);handle=lastFrame=0;
    return;
  }
  if(still.value||!playing.value){
    draw();
    if(!glide&&!drawerSlide){cancelAnimationFrame(handle);handle=lastFrame=0;return;}
  }
  if(!handle)handle=requestAnimationFrame(frameLoop);
}
watch(quiet,on=>{if(on){glide=drawerSlide=null;playing.value=false;}});
watch([draft,bg],repaint,{deep:true,flush:'post'});
watch([area,details,still,local,comparison,playing,quiet,key,active,snap,()=>r.active,()=>r.run],repaint,{flush:'post'});
watch(phase,()=>{if(!playing.value)repaint();},{flush:'post'});
function writeDraft(){
  clearTimeout(storageTimer);
  if(!dirty.value||!owned.value||canvas.busy.value||fields.initial)return;
  const current=snapshot();
  save('profile','stageDraft',current).then(()=>{backup.value=current;}).catch(e=>{issue.value=e.message;});
}
function saveLater(){
  clearTimeout(storageTimer);
  if(dirty.value&&!canvas.busy.value)storageTimer=setTimeout(writeDraft,450);
}
watch(draft,saveLater,{deep:true});
onMounted(async()=>{
  systemMotion.addEventListener('change',updateMotion);
  observer=new ResizeObserver(()=>{canvas.cancel();sorter.cancel();repaint();});
  observer.observe(display.value);
  if(quiet.value||cabinet.value)playing.value=false;
  repaint();
  external.value=await get('profile','externalThemes').catch(()=>[])||[];
  backup.value=await get('profile','stageDraft').catch(()=>null);
  if(r.themeIncoming){
    const value=r.themeIncoming;r.themeIncoming=null;
    const existing=r.themes.find(x=>originKey(x)===originKey(value));
    if(existing)setTheme(existing);else await run(()=>receive(value));
    openDesk();
  }
});
onBeforeUnmount(()=>{systemMotion.removeEventListener('change',updateMotion);observer?.disconnect();cancelAnimationFrame(handle);fields.finish();writeDraft();});
</script>

<template>
  <section class="rh-flow rt-desk" :class="['rt-'+area,{'rt-details':details,'rt-quiet':quiet}]" @keydown.esc="goBack" @keydown="hotkey"
           @input.capture="beginField" @change.capture="beginField" @change="commitField" @focusout="commitField">
    <RecitalExchange v-if="offer" :wallet="r.wallet" :offer="offer" :busy="busy" :issue="issue" @dismiss="offer=null" @redeem="redeem"/>
    <header v-if="cabinet" class="rt-collection">
      <h3><Icon name="music" :size="20"/>{{t('千音藏品')}}</h3>
      <button class="rt-achievement" :class="{reached:redeemed>=5}" type="button" @click="explain">
        <Icon :name="redeemed>=5?'check':'heart-o'" :size="17"/>
        {{redeemed>=5?t('成就达成'):t('已兑换')}} <b>{{Math.min(redeemed,5)}} / 5</b>
      </button>
      <button class="rt-balance" type="button" data-wallet @click="explain" :title="t('获取千音币')">
        <RecitalCoin/><b>{{r.wallet.balance}}</b><span>{{t('千音币')}}</span><Icon name="help" :size="15"/>
      </button>
    </header>
    <RecitalGallery v-show="!editing" :inert="details" :personal="r.themes" :applied-version="appliedTheme.version" :has-theme="r.hasTheme" :selected="draft" :applied="nowApplied" :mode="closeup?'rail':'cabinet'" @choose="openCover">
      <template #footer v-if="cabinet">
        <div class="rt-footer">
          <button class="rt-current" data-theme-active @click="openCover(appliedTheme)" :title="t(appliedTheme.name)">
            <RecitalSwatch :theme="appliedTheme"/>
            <span><small>{{t('已应用')}}</small><b>{{t(appliedTheme.name)}}</b></span>
            <Icon name="play" :size="14"/>
          </button>
          <button class="rt-command" data-theme-bg :data-editor-pane="cabinet?'scene':undefined" @click="editBackdrop"><Icon name="wallpaper" :size="17"/>{{t('舞台背景')}}</button>
          <button class="rt-command" data-theme-new @click="copy(true);openDesk()"><Icon name="plus" :size="17"/>{{t('新建主题')}}</button>
          <button class="rt-command rt-filled" data-theme-edit @click="openDesk()"><Icon name="sliders" :size="17"/>{{t('编辑外观')}}</button>
        </div>
      </template>
    </RecitalGallery>
    <div v-show="editing" class="rh-row rt-bar">
      <button class="rh-btn soft" data-theme-back @click="leavePreview"><Icon name="back" :size="15"/>{{t('预览')}}</button>
      <button class="rh-btn icon" @click="copy(true)" :aria-label="t('新建主题')"><Icon name="plus" :size="15"/></button>
      <button class="rh-btn" :disabled="noCopy||comparison||busy" @click="protect(t('复制并编辑'),()=>copy())">{{t('复制并编辑')}}</button>
      <select v-model="mine" :aria-label="t('个人预设')" @change="setTheme(r.themes.find(x=>x.id+'/'+x.version===mine))">
        <option value="" disabled>{{t('个人预设')}}</option>
        <option v-for="v in r.themes" :key="v.id+'/'+v.version" :value="v.id+'/'+v.version">{{v.name}} · {{v.version}}</option>
      </select>
      <button class="rh-btn text" v-if="backup" @click="setTheme(backup)">{{t('恢复草稿')}}</button>
      <button class="rh-btn icon text rh-push" :disabled="!undo.length||busy" :aria-label="t('撤销')" @click="travel(true)"><Icon name="undo"/></button>
      <button class="rh-btn icon text" :disabled="!redo.length||busy" :aria-label="t('重做')" @click="travel(false)"><Icon name="redo"/></button>
      <button v-if="dirty" class="rh-btn text" data-theme-discard @click="discardDesign">{{t('取消编辑')}}</button>
    <div class="rh-row rt-actions">
      <span role="alert" v-if="issue">{{issue}}</span><span role="status" v-if="saved">{{saved}}</span>
      <button class="rh-btn" @click="protect(t('保存预设'),()=>persist(incoming))" :disabled="comparison||busy||imported&&!incoming">{{t('保存预设')}}</button>
      <select v-model="scope" :aria-label="t('应用范围')"><option value="song" :disabled="!r.music">{{t('本曲')}}</option><option value="global">{{t('全局')}}</option><option value="once" :disabled="!r.music">{{t('仅本局')}}</option></select>
      <button class="rh-btn text" :disabled="busy" @click="run(reset)">{{t('清除该设置')}}</button>
      <button class="rh-btn primary" :disabled="comparison||busy" @click="protect(t('应用外观'),apply)">
        <template v-if="!owned"><RecitalCoin class="rt-coin"/>{{THEME_PRICE}}</template>{{t('应用外观')}}
      </button>
      <button class="rh-btn" :disabled="comparison||busy||!r.chart" data-theme-trial @click="tryTheme">{{t('试玩')}}</button>
    </div>
    </div>
    <small v-if="editing&&milestone" class="rt-notice" role="status">{{milestone}}</small>
    <small v-if="editing&&imported">{{noCopy?t('原作许可不允许改编'):t('请复制后再编辑')}}</small>
    <div v-show="!cabinet" class="rt-grid">
      <main class="rt-center">
        <div class="rt-stage">
          <StageBackground v-if="media" :quiet="quiet" ref="background" :look="preview" :bytes="r.bytes" :music="r.music" @fallback="issue=t('背景不可用，已回退到纯色')"/>
          <div v-if="closeup" class="rt-preview-tools">
            <button class="rt-command" data-theme-return @click="leavePreview"><Icon name="back" :size="18"/>{{t('谱面主题')}}</button>
            <div class="rt-preview-end">
              <button class="rt-command" data-theme-try :disabled="busy||!r.chart" @click="tryTheme">{{t('免费试玩')}}</button>
              <button class="rt-command" data-theme-motion @click="motionPreview"><Icon :name="still?'play':playing?'pause':'eye'" :size="16"/>{{still?t('动态预览'):playing?t('暂停'):t('静态预览')}}</button>
              <button class="rt-command" @click="openDesk('scene')"><Icon name="wallpaper" :size="16"/>{{t('背景')}}</button>
              <button class="rt-command rt-filled" data-theme-modify @click="openDesk()"><Icon name="sliders" :size="16"/>{{t('编辑外观')}}</button>
            </div>
          </div>
          <StageControls v-if="closeup" :theme="draft" :locked="imported" :details="details" :quiet="quiet"
              @layout="changeFormat" @details="details=$event" @option="quickOption" @commit="rangeKey=''"/>
          <div v-if="closeup" class="rt-confirm" ref="stageBox">
            <small v-if="issue" role="alert">{{issue}}</small>
            <small v-else-if="saved||milestone" role="status">{{[milestone,saved].filter(Boolean).join(' · ')}}</small>
            <b aria-live="polite" :title="t(draft.name)">{{t(draft.name)}}</b>
            <select v-model="scope" :aria-label="t('应用范围')">
              <option value="song" :disabled="!r.music">{{t('本曲')}}</option><option value="global">{{t('全局')}}</option><option value="once" :disabled="!r.music">{{t('仅本局')}}</option>
            </select>
            <button class="rt-command rt-filled" data-theme-apply :disabled="busy" @click="protect(t('应用外观'),apply)">
              <template v-if="!owned"><RecitalCoin class="rt-coin"/>{{THEME_PRICE}} {{t('兑换主题')}}</template>
              <template v-else><Icon name="check" :size="16"/>{{t('应用外观')}}</template>
            </button>
          </div>
          <div v-if="editing" class="rt-titling">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path :d="recital(draft.source).path"/></svg>
            <strong>{{comparison?t(base.name):t(draft.name)}}</strong>
            <span v-if="comparison||playing">{{comparison?t('原版对照'):t('实时预览')}}</span>
            <div v-else class="rt-geometry">
              <span>{{labels[active]}} · {{handleHint}}</span><output>{{readout}}</output>
            </div>
          </div>
          <canvas ref="display" :tabindex="editing?0:-1" :aria-label="editing?t('主题编辑画布'):t('实时预览')"
            :data-selected-layer="editing?active:undefined" :aria-description="editing?handleHint+' · '+t('方柄缩放，圆柄旋转'):undefined"
            @pointerdown="canvas.down" @pointermove="canvas.move" @pointercancel="canvas.endTouch" @pointerup="canvas.endTouch"
            @lostpointercapture="canvas.endTouch" @keydown="canvas.keyboard" @wheel="canvas.wheel"></canvas>
        </div>
        <div class="rh-row rt-timing" v-if="editing">
          <button class="rh-btn icon" @click="playing=!playing" :aria-label="playing?t('暂停'):t('预览')"><Icon :name="playing?'pause':'play'"/></button>
          <button class="rh-btn text" :aria-label="t('前一帧')" @click="jump(Math.max(0,phase-16))">−</button>
          <input type="range" min="0" max="1000" :value="phase" @input="jump(+$event.target.value)" :aria-label="t('时间轴')">
          <button class="rh-btn text" :aria-label="t('后一帧')" @click="jump(Math.min(1000,phase+16))">+</button>
          <small>{{phase}} ms</small>
          <button class="rh-btn text" :aria-pressed="comparison" @click="comparison=!comparison">{{t('原版对照')}}</button>
        </div>
        <div class="rh-row" v-if="editing&&pane==='layers'">
          <button class="rh-btn" :disabled="locked||!layer.visible||(!frame&&layer.frames.length>=24)" @click="toggleFrame">{{frame?t('删除关键帧'):t('添加关键帧')}}</button>
          <button class="rh-btn text" v-for="f in layer.frames" :key="f.at" :aria-pressed="f===frame" @click="jump(f.at)">{{f.at}}</button>
        </div>
        <div class="rh-row" v-if="editing&&pane==='layers'&&!playing&&frame&&layer.visible&&!locked" data-theme-field>
          <input type="color" v-model="frame.color" :aria-label="t('颜色')">
          <label>{{t('缩放')}} <input type="range" min=".55" max="1.45" step=".01" v-model.number="frame.scale"></label>
          <label>{{t('透明度')}} <input type="range" min=".25" max="1" step=".01" v-model.number="frame.opacity"></label>
          <select v-model="frame.ease" :aria-label="t('缓动')"><option value="linear">{{t('线性')}}</option><option value="out">{{t('减速')}}</option><option value="soft">{{t('平滑')}}</option></select>
        </div>
        <small v-if="editing&&pane==='layers'">{{t('场景装饰只读')}} · {{t('方柄缩放，圆柄旋转')}}</small>
      </main>
      <aside v-show="editing" class="rt-panel">
        <div class="rh-seg rt-tabs">
          <button v-for="(text,id) in panes" :key="id" :data-editor-pane="id" :aria-pressed="pane===id" @click="pane=id">{{text}}</button>
        </div>
        <div class="rt-content" ref="panel">
      <div v-show="pane==='score'" class="rt-sliders">
        <fieldset class="rt-design" :disabled="readOnly" data-theme-field>
          <label>{{t('轨道布局')}}<select :disabled="sharedLocked('layout')" :title="sharedLocked('layout')?t('请先解锁图层'):undefined" :value="draft.layout" @change="setLayout($event.target.value)">
            <option v-for="id in LAYOUTS" :key="id" :value="id">{{designs[id]}}</option></select></label>
          <label>{{t('长按条')}}<select :disabled="sharedLocked('tail')" :title="sharedLocked('tail')?t('请先解锁图层'):undefined" v-model="draft.tail"><option v-for="id in TAILS" :key="id" :value="id">{{designs[id]}}</option></select></label>
          <label>{{t('命中光环')}}<select :disabled="sharedLocked('burst')" :title="sharedLocked('burst')?t('请先解锁图层'):undefined" v-model="draft.burst"><option v-for="id in BURSTS" :key="id" :value="id">{{designs[id]}}</option></select></label>
          <label class="rh-check"><input :disabled="sharedLocked('hints')" :title="sharedLocked('hints')?t('请先解锁图层'):undefined" type="checkbox" v-model="draft.hints">{{t('音符显示键名')}}</label>
        </fieldset>
        <div class="rt-lane-title"><b>{{t('按键')}}</b><small>{{labels[active]}}{{locked?' · '+t('锁定'):''}}</small></div>
        <div class="rh-row rt-keys"><button v-for="(k,i) in draft.keys" :key="i" class="rh-btn icon" :aria-pressed="key===i" @click="key=i"><i :style="{'--tone':k.color}">{{keyLabels[i]}}</i></button></div>
        <fieldset :disabled="locked" data-theme-field>
          <div class="rh-row">
            <select v-model="link" :aria-label="t('联动')"><option value="one">{{t('单键')}}</option><option value="hand">{{t('同手')}}</option><option value="all">{{t('六键联动')}}</option></select>
            <input :disabled="sharedLocked('color')" :title="sharedLocked('color')?t('请先解锁图层'):undefined" type="color" :value="draft.keys[key].color" @input="setKeys('color',$event.target.value)" :aria-label="t('颜色')">
            <label v-if="draft.holdColor">{{t('长按颜色')}} <input :disabled="sharedLocked('holdColor')" :title="sharedLocked('holdColor')?t('请先解锁图层'):undefined" type="color" v-model="draft.holdColor" :aria-label="t('长按颜色')"></label>
            <button :disabled="sharedLocked('color')" :title="sharedLocked('color')?t('请先解锁图层'):undefined" class="rh-btn text" @click="mirror">{{t('镜像')}}</button>
          </div>
          <label>{{t('音符形状')}}<select :disabled="sharedLocked('shape')" :title="sharedLocked('shape')?t('请先解锁图层'):undefined" :value="draft.keys[key].shape" @change="setKeys('shape',$event.target.value)" :aria-label="t('音符形状')"><option v-for="shape in SHAPES" :key="shape" :value="shape">{{shapes[shape]}}</option></select></label>
          <label>{{t('轨迹')}} <input :disabled="sharedLocked('curve')" :title="sharedLocked('curve')?t('请先解锁图层'):undefined" type="range" min="-.32" max=".32" step=".01" :value="draft.keys[key].curve" @input="setKeys('curve',+$event.target.value)"></label>
          <label>{{t('弧度')}} <input :disabled="sharedLocked('layout')" :title="sharedLocked('layout')?t('请先解锁图层'):undefined" type="range" v-model.number="draft.arc" @input="draft.layout==='line'&&(draft.layout='arc')" min="0" max="5" step=".25"></label>
          <label>{{t('图层不透明度')}} <input type="range" v-model.number="layer.opacity" min=".12" max="1" step=".01"></label>
          <label>{{t('图层缩放')}} <input type="range" :value="layer.scale" min=".55" max="1.45" step=".01" @input="resizeLayer(+$event.target.value)"></label>
          <label>{{t('音符大小')}} <input :disabled="sharedLocked('size')" :title="sharedLocked('size')?t('请先解锁图层'):undefined" type="range" v-model.number="draft.size" min=".65" max="1.35" step=".05"></label>
          <label>{{t('长按宽度')}} <input :disabled="sharedLocked('hold')" :title="sharedLocked('hold')?t('请先解锁图层'):undefined" type="range" v-model.number="draft.hold" min=".1" max=".95" step=".05"></label>
          <label>{{t('光效')}} <input :disabled="sharedLocked('glow')" :title="sharedLocked('glow')?t('请先解锁图层'):undefined" type="range" v-model.number="draft.glow" min="0" max="1" step=".05"></label>
          <label>{{t('粒子')}} <input :disabled="sharedLocked('particles')" :title="sharedLocked('particles')?t('请先解锁图层'):undefined" type="range" v-model.number="draft.particles" min="0" max="8"></label>
          <label>{{t('光环时长')}} <input :disabled="sharedLocked('decay')" :title="sharedLocked('decay')?t('请先解锁图层'):undefined" type="range" v-model.number="draft.decay" min="100" max="850" step="10"></label>
          <div class="rh-row"><label v-for="(v,k) in {base:t('底色'),fade:t('渐变'),ink:t('文字')}" :key="k">{{v}}<input :disabled="sharedLocked('color')" :title="sharedLocked('color')?t('请先解锁图层'):undefined" type="color" v-model="draft[k]"></label></div>
        </fieldset>
      </div>
      <div v-show="pane==='layers'" class="rt-layers">
        <div class="rh-row">
          <b>{{t('图层')}}</b>
          <select v-model="snap" class="rh-push" :aria-label="t('画布调整')">
            <option value="free">{{t('自由移动')}}</option>
            <option value="grid">{{t('网格吸附')}}</option>
            <option value="fine">{{t('精细调节')}}</option>
          </select>
          <button class="rh-btn text" :disabled="locked||!layer.visible||comparison" @click="canvas.reset">{{t('复位变换')}}</button>
        </div>
        <div v-for="(v,i) in layerRows" :key="v.key" class="rh-row rt-layer" :data-sort-id="v.key"
          :class="{'rt-focused':active===v.key,'rt-hidden':!v.visible}">
          <button class="rh-btn text icon rt-grip" :disabled="v.key==='back'||v.locked||readOnly"
            :title="v.key==='back'?t('固定在底层'):v.locked?t('锁定'):readOnly?handleHint:t('拖动或用方向键排序')"
            :aria-label="labels[v.key]+' · '+t('拖动或用方向键排序')" @pointerdown="sorter.down"
            @keydown.up.prevent="orderLayers(v.key,layerRows[i-1]?.key)" @keydown.down.prevent="orderLayers(v.key,layerRows[i+1]?.key)">
            <Icon :name="v.key==='back'?'lock':'drag'" :size="16"/>
          </button>
          <button class="rh-btn text rt-layer-name" :aria-pressed="active===v.key" @click="selectLayer(v.key)">{{labels[v.key]}}</button>
          <button class="rh-btn text icon" :aria-label="t('可见')+' · '+labels[v.key]" :aria-pressed="v.visible" :disabled="v.locked||readOnly" @click="toggleLayer(v.key,'visible')"><Icon :name="v.visible?'eye':'eye-off'" :size="14"/></button>
          <button class="rh-btn text icon" :aria-label="t('锁定')+' · '+labels[v.key]" :aria-pressed="v.locked" :disabled="readOnly" @click="toggleLayer(v.key,'locked')"><Icon :name="v.locked?'lock':'unlock'" :size="14"/></button>
          <button class="rh-btn text icon" :disabled="!canMove(v.key,layerRows[i-1]?.key)" @click="orderLayers(v.key,layerRows[i-1]?.key)" :aria-label="t('上移')+' · '+labels[v.key]">↑</button>
          <button class="rh-btn text icon" :disabled="!canMove(v.key,layerRows[i+1]?.key)" @click="orderLayers(v.key,layerRows[i+1]?.key)" :aria-label="t('下移')+' · '+labels[v.key]">↓</button>
        </div>
        <fieldset class="rt-pose" :disabled="locked||!layer.visible||comparison||canvas.busy.value" data-theme-field :key="active">
          <legend>{{labels[active]}} · {{t('画布调整')}}</legend>
          <div v-for="field in poseControls" :key="field.id" class="rt-pose-row" :data-pose="field.id">
            <span>{{field.label}}</span>
            <button class="rh-btn text icon" type="button" :disabled="field.value<=field.min"
              :aria-label="t('减少')+' · '+field.label" @click="stepPose(field,-1)">−</button>
            <input type="number" :value="field.value" :min="field.min" :max="field.max" :step="field.step"
              :aria-label="field.label+' ('+field.unit+')'" @change="enterPose(field,$event.target)"
              @keydown.enter.stop.prevent="$event.target.blur()" @keydown.esc.stop.prevent="$event.target.value=field.value;fields.cancel()">
            <span class="rt-unit">{{field.unit}}</span>
            <button class="rh-btn text icon" type="button" :disabled="field.value>=field.max"
              :aria-label="t('增加')+' · '+field.label" @click="stepPose(field,1)">+</button>
            <input v-if="field.id==='scale'||field.id==='angle'" type="range" :aria-label="field.label"
              :value="field.value" :min="field.min" :max="field.max" :step="field.step"
              @input="setPoseNumber(field,$event.target.valueAsNumber)">
          </div>
        </fieldset>
        <label>{{t('主题名称')}}<input :disabled="readOnly" v-model="draft.name" maxlength="64" data-theme-field></label>
        <button class="rh-btn text" :disabled="readOnly||draft.layers.some(v=>v.locked)" :title="draft.layers.some(v=>v.locked)?t('请先解锁图层'):undefined"
          @click="resetDesign">{{t('恢复默认')}}</button>
      </div>
          <div v-show="pane==='scene'" class="rt-scene">
            <RhythmScenery @use="setScenery"/>
      <small>{{t('个人媒体仅保存在当前设备')}}</small>
      <div class="rh-row">
        <select v-model="bg.type" :aria-label="t('背景')"><option v-for="(v,k) in {sleeve:t('封面配色'),author:t('谱师背景'),color:t('纯色'),gradient:t('动态渐变'),stone:t('镜头石阶'),light:t('光尾')}" :key="k" :value="k">{{v}}</option>
          <option v-if="local" :value="local.type.startsWith('video')?'video':'image'">{{t('本地媒体')}}</option></select>
        <button class="rh-btn" @click="mediaInput.click()"><Icon name="wallpaper" :size="15"/>{{t('自选背景')}}</button>
        <input ref="mediaInput" hidden type="file" :aria-label="t('自选背景')" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm" @change="chooseFile">
        <input v-if="bg.type!=='sleeve'" type="color" v-model="bg.color" :aria-label="t('底色')">
        <select v-if="['image','video'].includes(bg.type)" v-model="bg.fit" :aria-label="t('适应')"><option value="cover">{{t('裁切')}}</option><option value="contain">{{t('适应')}}</option></select>
        <label>{{t('冻结')}}<input type="checkbox" v-model="bg.frozen"></label>
      </div>
      <div class="rh-row">
        <label>{{t('遮罩')}}<input type="range" v-model.number="bg.mask" min="0" max=".9" step=".01"></label>
        <label>{{t('亮度')}}<input type="range" v-model.number="bg.brightness" min=".2" max="1.4" step=".01"></label>
        <label>{{t('模糊')}}<input type="range" v-model.number="bg.blur" min="0" max="22"></label>
        <label>{{t('动效强度')}}<input type="range" v-model.number="bg.motion" min="0" max="1" step=".01"></label>
      </div>
      <small>{{t('镜头石阶')}} · 音跃Animato　 {{t('光尾')}} · Maple-Kaede</small>

          </div>
          <div v-show="pane==='share'" class="rt-share" data-mcp-sensitive>
      <b>{{t('导入与分享主题')}}</b>
      <div class="rh-row">
        <button class="rh-btn" @click="themeInput.click()"><Icon name="import" :size="15"/>{{t('导入主题')}}</button>
        <input ref="themeInput" hidden type="file" :aria-label="t('导入主题')" accept=".futheme,.json" @change="importFile">
        <input type="text" maxlength="64" :aria-label="t('作者')" :placeholder="t('作者')" :disabled="readOnly" v-model="draft.author" data-theme-field>
        <select :disabled="readOnly" v-model="draft.license" data-theme-field :aria-label="t('许可')">
          <option value="personal">{{t('仅个人使用')}}</option><option>CC0</option><option>CC BY 4.0</option><option>CC BY-ND 4.0</option>
        </select>
        <button class="rh-btn" @click="requestShare">{{t('导出主题')}}</button>
        <button class="rh-btn" :disabled="busy||dirty||imported||!own.length||draft.license==='personal'||!draft.author" @click="protect(t('上传作品'),()=>{r.publishForm={kind:'theme',theme:snapshot()}})">{{t('上传作品')}}</button>
        <button class="rh-btn" @click="protect(t('保存预览图'),thumbnail)">{{t('保存预览图')}}</button>
      </div>
      <small v-if="draft.parent">{{t('改编来源')}} · {{draft.parent}}</small>

          </div>
        </div>
      </aside>
    </div>
  </section>
</template>
<style scoped>
.rt-desk{min-width:0;container-type:inline-size;gap:var(--sp-2);}
.rt-bar{position:relative;gap:calc(var(--sp-1) * 1.5);}
.rt-bar h3{margin-right:10px;letter-spacing:.04em;}
.rt-bar>select{max-width:160px;}
.rt-actions{gap:calc(var(--sp-1) * 1.5);padding-left:10px;border-left:1px solid var(--hairline);}
.rt-actions [role]{color:var(--rh-main);font-size:var(--fs-sm);}
.rt-actions [role=alert]{color:var(--danger);max-width:230px;}
.rt-grid{--screen-h:clamp(246px,calc(100vh - 548px),520px);display:grid;grid-template-columns:minmax(0,1fr) clamp(300px,29%,410px);gap:var(--sp-3);align-items:start;}
.rt-center{display:grid;gap:var(--sp-2);min-width:0;}
.rt-center input[type=range]{flex:1;min-width:76px;}
.rt-stage{position:relative;height:var(--screen-h);overflow:hidden;border-radius:var(--r-lg);background:var(--rh-deep);}
.rt-stage canvas{position:absolute;width:100%;height:100%;inset:0;}
.rt-edit .rt-stage canvas{touch-action:none;}
.rt-edit .rt-stage canvas:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;}
.rt-geometry{display:flex;align-items:center;gap:var(--sp-1);pointer-events:none;margin-left:auto;min-width:0;font-size:var(--fs-sm);color:var(--rh-white);}
.rt-geometry output{flex-shrink:0;max-width:100%;}
.rt-geometry>*{background:var(--glass-dark);padding:3px 7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-radius:var(--r-sm);font-variant-numeric:tabular-nums;}
.rt-titling{position:absolute;top:0;left:0;right:0;z-index:1;pointer-events:none;display:flex;align-items:center;gap:calc((var(--sp-2) + var(--sp-3)) / 2);color:var(--rh-white);background:linear-gradient(var(--rh-deep),transparent);padding:13px 18px 20px;text-shadow:0 1px 5px var(--rh-deep);}
.rt-titling svg{stroke:currentColor;stroke-linejoin:round;stroke-linecap:round;fill:none;stroke-width:1.65;color:var(--rh-gold);flex-shrink:0;}
.rt-titling strong{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}
.rt-titling span{margin-left:auto;font-size:var(--fs-sm);color:var(--rh-ice);flex-shrink:0;}
.rt-panel{display:flex;flex-direction:column;gap:calc((var(--sp-2) + var(--sp-3)) / 2);background:var(--rh-bg);border:1px solid var(--hairline);border-radius:var(--r-lg);min-width:0;height:calc(var(--screen-h) + 43px);padding:10px;}
.rt-tabs{flex:none;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));}
.rt-tabs button{font-size:var(--fs-sm);padding:4px 2px;min-height:27px;}
.rt-content{min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-gutter:stable;padding:0 6px 6px 0;}
.rt-content :where(input[type=file],select,input[type=text]){max-width:100%;}
.rt-layers,.rt-sliders,.rt-scene,.rt-share,fieldset{display:grid;gap:var(--sp-2);min-width:0;}
.rt-layers .rh-row,.rt-sliders .rh-row{gap:var(--sp-1);}
.rt-layers .rt-layer-name{padding-inline:4px;flex:1;justify-content:flex-start;}
.rt-layers .rt-grip{touch-action:none;cursor:grab;}
.rt-layers .rt-grip:active{cursor:grabbing;}
.rt-layers .rt-grip:disabled{cursor:not-allowed;}
.rt-layers .rt-layer{position:relative;flex-wrap:nowrap;gap:2px;}
.rt-layer.rt-focused{background:var(--ui-hover);border-radius:var(--r-sm);}
.rt-layer.rt-hidden .rt-layer-name{opacity:.54;}
.rt-layer[data-dragging]{z-index:3;background:var(--ui-popover);box-shadow:var(--hall-depth);pointer-events:none;}
.rt-layer[data-drop=allow]{outline:2px dashed var(--accent);}
.rt-layer[data-drop=deny]{outline:1px solid var(--danger);}
.rt-pose legend{width:100%;padding:0 0 var(--sp-2);font-size:var(--fs-sm);font-weight:600;}
.rt-pose-row{display:grid;grid-template-columns:minmax(0,1fr) 28px 68px 1.15em 28px;align-items:center;gap:var(--sp-1);font-size:var(--fs-sm);overflow-wrap:anywhere;}
.rt-pose-row input[type=number]{appearance:textfield;min-height:28px;text-align:right;padding-inline:5px;font-variant-numeric:tabular-nums;}
.rt-pose-row input[type=number]::-webkit-inner-spin-button{appearance:none;}
.rt-pose-row input[type=range]{grid-column:1/-1;}
.rt-pose-row .rt-unit{color:var(--ui-muted);}
.rt-layers .icon,.rt-sliders .icon{min-height:28px;min-width:24px;padding:3px;}
.rt-layers input{min-width:0;width:100%;}
.rt-layers .rh-row{border-bottom:1px solid var(--hairline);padding-bottom:6px;}
.rt-layers .rh-btn[aria-pressed=true] svg{color:var(--rh-main);}
fieldset{border:none;padding:0;margin:0;}
.rt-sliders label,.rt-scene .rh-row label,.rt-lane-title{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2);font-size:var(--fs-sm);}
.rt-sliders input[type=range]{width:55%;min-width:0;}
.rt-sliders .rt-design{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-2) calc((var(--sp-2) + var(--sp-3)) / 2);padding-bottom:10px;border-bottom:1px solid var(--hairline);}
.rt-sliders .rt-design label{gap:var(--sp-1);justify-content:flex-start;flex-wrap:wrap;}
.rt-design select{padding:4px;flex:1;min-width:62px;min-height:28px;font-size:var(--fs-sm);}
.rt-keys{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));}
.rt-keys i{font-style:normal;line-height:1;color:var(--tone);background:var(--rh-deep);border-radius:var(--r-sm);width:100%;padding:5px 0;font-family:var(--mono);}
.rt-keys .rh-btn[aria-pressed=true]{outline:1.5px solid var(--accent);outline-offset:-1px;}
.rt-keys+.rt-sliders{gap:var(--sp-2);}
.rt-sliders input[type=color],.rt-scene input[type=color]{padding:2px;width:35px;min-height:26px;}
.rt-scene>.rh-row,.rt-share>.rh-row{gap:calc((var(--sp-2) + var(--sp-3)) / 2);}
.rt-scene>.rh-row label:not(:last-child:first-child){min-width:100%;}
.rt-scene input[type=range]{width:65%;}
.rt-scene input[type=file],.rt-share input[type=file]{width:100%;}
@container(max-width:1040px){
  .rt-bar .rh-btn{font-size:var(--fs-sm);padding:5px 7px;}
  .rt-bar>select{max-width:116px;}
  .rt-bar h3{font-size:var(--fs-md);margin-right:0;}
  .rt-grid{--screen-h:clamp(228px,calc(100vh - 480px),445px);}
}
@container(max-width:790px){
  .rt-grid{grid-template-columns:minmax(0,1fr);--screen-h:clamp(220px,36vh,390px);}
  .rt-panel{height:auto;}
  .rt-content{overflow:visible;}
  .rt-actions{border:none;padding-left:0;}
}
@container(max-width:460px){.rt-sliders .rt-design{grid-template-columns:minmax(0,1fr);}}
.rt-desk{position:relative;isolation:isolate;min-height:0;height:100%;--rt-rim:var(--hall-edge);--rt-fg:var(--ink);--rt-black:var(--hall-glass);--rt-rail:clamp(126px,16.6cqw,252px);}
.rt-desk.rt-rail{display:block;min-height:310px;}
.rt-desk.rt-cabinet{display:grid;grid-template-rows:auto minmax(0,1fr);min-height:310px;}
.rt-collection,.rt-collection h3,.rt-collection button{display:flex;gap:var(--sp-2);align-items:center;}
.rt-collection{min-height:34px;padding:0 var(--sp-2) var(--sp-3) 0;justify-content:flex-end;flex-wrap:wrap;}
.rt-collection h3{font-size:var(--fs-lg);font-weight:650;margin:0 auto 0 0;color:var(--ink);}
.rt-collection h3 svg{color:var(--brand-text);}
.rt-collection button{border-radius:var(--r-pill);border:1px solid var(--rt-rim);background:var(--rt-black);color:var(--ink);font-size:var(--fs-sm);cursor:pointer;padding:4px 11px;line-height:1.2;min-height:32px;}
.rt-collection button:hover{border-color:var(--hall-rim);background:var(--hall-wash);}
.rt-collection .reached{color:var(--lib-mint,var(--rh-ice));}
.rt-collection b{font-size:var(--fs-md);font-variant-numeric:tabular-nums;}
.rt-balance svg:first-child{width:22px;height:22px;}
.rt-coin{width:19px;height:19px;flex-shrink:0;}
.rt-notice{color:var(--ink);}
@container(max-width:840px){.rt-collection button{gap:var(--sp-1);padding-inline:7px;}.rt-collection .rt-balance span{display:none;}}
@container(max-width:620px){.rt-collection h3 svg,.rt-collection .rt-achievement svg{display:none;}.rt-preview-tools .rt-command svg{display:none;}}

.rt-command{appearance:none;height:34px;flex-shrink:0;display:flex;align-items:center;justify-content:center;gap:var(--sp-2);padding:6px 14px;color:var(--rt-fg);background:var(--rt-black);border:1px solid var(--rt-rim);border-radius:var(--r-pill);font-size:var(--fs-md);font-weight:600;white-space:nowrap;cursor:pointer;letter-spacing:.018em;}
.rt-command:hover,.rt-command:focus-visible{border-color:var(--hall-link);box-shadow:var(--hall-depth);}
.rt-command:disabled{opacity:.56;cursor:default;}
.rt-command.rt-filled{background:var(--hall-action);color:var(--on-accent);border-color:var(--accent);font-weight:650;}
.rt-footer{margin-top:auto;padding-top:10px;display:grid;gap:var(--sp-2);border-top:1px solid var(--rt-rim);}
.rt-footer .rt-command{padding-inline:7px;border-radius:var(--r-sm);font-size:var(--fs-sm);}
.rt-footer .rt-command:not(.rt-filled){background:var(--ui-inset);}
.rt-footer .rt-command:not(.rt-filled):hover{background:var(--ui-hover);}
.rt-current{display:grid;grid-template-columns:34% minmax(0,1fr) auto;gap:var(--sp-2);align-items:center;text-align:left;appearance:none;background:none;border:none;color:inherit;padding:2px 0 7px;cursor:pointer;}
.rt-current .rc-swatch{border-radius:var(--r-sm);border:1px solid var(--rt-rim);}
.rt-current small,.rt-current b{display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;line-height:1.42;}
.rt-current small{font-size:var(--fs-xs);color:var(--hall-muted);}
.rt-current:hover .rc-swatch,.rt-current:focus-visible .rc-swatch{outline:1px solid var(--hall-muted);outline-offset:2px;}
.rt-timing,.rt-edit .rt-panel{color:var(--ink);background:var(--hall-glass);}
.rt-timing{padding:5px 9px;border-radius:var(--r-md);}
.rt-timing small{min-width:52px;}
@media(max-height:815px){.rt-current{display:none;}}
.rt-rail>.rc-gallery{position:absolute;top:54px;bottom:139px;right:10px;width:var(--rt-rail);z-index:4;}
.rt-rail .rt-grid{height:100%;display:block;grid-template-columns:minmax(0,1fr);gap:0;}
.rt-rail .rt-center,.rt-rail .rt-stage{display:block;position:relative;height:100%;}
.rt-rail .rt-stage{border:1px solid var(--hall-edge);border-radius:var(--r-xl);}
.rt-rail .rt-stage canvas{cursor:default;touch-action:auto;}
.rt-preview-tools{position:absolute;inset:12px 18px auto 16px;display:flex;justify-content:space-between;align-items:center;gap:var(--sp-2);z-index:2;pointer-events:none;}
.rt-preview-end{display:flex;align-items:center;gap:var(--sp-2);}
.rt-preview-tools .rt-command{pointer-events:auto;background:var(--glass-dark);border-color:transparent;}
.rt-preview-tools .rt-command:not(.rt-filled){color:var(--lib-parchment);}
.rt-preview-tools .rt-command.rt-filled{background:var(--hall-action);}
.rt-desk.rt-details>.rc-gallery,.rt-details .rt-confirm,.rt-details .rt-preview-end {opacity:0;pointer-events:none;visibility:hidden;}
@media(prefers-reduced-motion:no-preference){
  .rt-rail:not(.rt-quiet) :is(.rt-confirm,.rt-preview-end),.rt-rail:not(.rt-quiet)>.rc-gallery {
    transition:opacity .18s ease,transform .24s cubic-bezier(.2,.8,.2,1),visibility .18s;
  }
  .rt-rail.rt-details:not(.rt-quiet) :is(.rt-confirm,.rt-preview-end),.rt-rail.rt-details:not(.rt-quiet)>.rc-gallery{transform:translateX(13px);}
  .rt-rail:not(.rt-quiet) .rt-preview-tools,.rt-rail:not(.rt-quiet) .rt-confirm {animation:rt-rise-in .28s cubic-bezier(.2,.8,.2,1);}
}
@keyframes rt-rise-in{from{opacity:0;translate:0 8px;}}
.rt-confirm{position:absolute;right:20px;bottom:12px;width:calc(var(--rt-rail) - 20px);display:grid;justify-content:stretch;gap:var(--sp-1);z-index:3;padding:9px 11px;border-radius:var(--r-md);background:var(--rt-black);border:1px solid var(--rt-rim);text-align:center;}
.rt-confirm b{font-size:var(--fs-lg);color:var(--ink);white-space:nowrap;text-overflow:ellipsis;overflow:hidden;}
.rt-confirm small{position:absolute;right:calc(100% + 12px);bottom:1px;padding:6px 14px;max-width:280px;width:max-content;font-size:var(--fs-sm);color:var(--ink);background:var(--rt-black);border-radius:var(--r-md);}
.rt-confirm select{font-size:var(--fs-sm);height:27px;min-height:27px;max-width:100%;background-color:transparent;}
.rt-confirm select option{background:var(--surface-soft);color:var(--ink);}
 .rt-confirm .rt-command{width:100%;min-width:0;min-height:32px;height:auto;gap:var(--sp-1);padding:6px 3px;white-space:normal;}
.rt-confirm{grid-template-columns:minmax(0,1fr);}
.rt-preview-end{flex-wrap:wrap;justify-content:flex-end;}
.rt-edit .rt-grid{--screen-h:clamp(280px,calc(100vh - 370px),750px);align-items:stretch;flex:1;min-height:0;}
.rt-edit .rt-center{display:flex;flex-direction:column;min-height:0;}
.rt-edit .rt-stage{min-height:234px;flex:1;height:auto;}
.rt-edit .rt-panel{height:100%;min-height:294px;}
.rt-edit .rt-panel .rh-btn,.rt-edit .rt-bar .rh-btn{white-space:nowrap;}
.rt-edit .rt-sliders .rt-keys+fieldset .rh-row label{min-width:0;}
.rt-edit .rt-content{overscroll-behavior:contain;}
@container (max-width:1040px){
  .rt-footer .rt-command,.rt-command{font-size:var(--fs-sm);height:30px;padding-inline:9px;}
  .rt-confirm{right:15px;width:calc(var(--rt-rail) - 14px);padding:7px 8px;bottom:8px;}
  .rt-confirm b{font-size:var(--fs-md);}
  .rt-rail>.rc-gallery{top:48px;bottom:118px;right:7px;}
  .rt-preview-tools{top:9px;right:14px;left:12px;}
  .rt-footer{gap:var(--sp-1);padding-top:6px;}
}
@container (max-width:790px){
  .rt-rail>.rc-gallery{width:116px;}
  .rt-edit .rt-panel{height:auto;}
  .rt-edit .rt-stage{min-height:230px;}
  .rt-edit .rt-grid{flex:none;}
  .rt-command{font-size:var(--fs-sm);padding-inline:8px;gap:var(--sp-1);}
  .rt-preview-end{gap:var(--sp-1);}
}
@container (max-width:515px){
  .rt-preview-tools .rt-command svg{display:none;}
  .rt-preview-tools{inset:8px 5px auto;gap:var(--sp-1);}
  .rt-preview-tools .rt-command{padding-inline:6px;}
  .rt-confirm{width:112px;right:6px;}
  .rt-rail>.rc-gallery{right:3px;}
}
</style>
