<script setup>
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { t } from '../../core/i18n.js';
import { pointerDrag } from '../../core/direct-manipulation.js';
import { themeColor } from '../../core/palette.js';
import { noteName } from '../../core/util.js';
import { iterBars } from '../../core/timeline.js';
import { clipShift, inClip, editClipNotes, shapeBend, drawController } from '../../core/arrange_detail.js';
import GuitarPanel from './GuitarPanel.vue';

const p=defineProps({
  track:Object,tracks:Array,clip:Object,clips:Array,revision:Number,picked:Array,
  timeline:Object,tpb:Number,grid:Number,head:Number,playTick:Number,zoom:Number,left:Number,locked:Boolean
});
const emit=defineEmits(['patch','select','seek','pan','zoom','loop','interacting']);
const surface=ref(null),board=ref(null),lane=ref(0),guitar=ref(false),depth=ref(1),cycles=ref(3);
const hint=ref(''),row=ref(15),width=ref(0),height=ref(0),top=ref(76);
const pitchSteps=computed(()=>Math.max(3,Math.floor((height.value-ruler-62)/row.value)));
const base=computed(()=>top.value-pitchSteps.value+1);
const floor=computed(()=>ruler+pitchSteps.value*row.value);
const ruler=24;
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const shift=computed(()=>clipShift(p.clip));
const sourceNotes=computed(()=>{void p.revision;return p.track.notes;});
const items=computed(()=>{
  const list=[];
  for(const [i,n] of sourceNotes.value.entries())if(inClip(p.clip,n))list.push({i,n});
  return list;
});
const selected=computed(()=>p.picked.map(i=>sourceNotes.value[i]).filter(n=>n&&inClip(p.clip,n)));
const first=computed(()=>selected.value[0]);
const at=tick=>p.head+(tick-p.left)*p.zoom;
const local=x=>Math.round((x-p.head)/p.zoom+p.left-shift.value);
const pitch=y=>clamp(top.value-Math.floor((y-ruler)/row.value),0,127);
const laneY=v=>height.value-6-clamp(v,0,127)/127*(height.value-floor.value-16);
const atPitch=midi=>ruler+(top.value-midi)*row.value;
const snap=dt=>Math.round(dt/p.grid)*p.grid;
const headX=computed(()=>at(p.playTick));
let observer,themeObserver,frame=0,gesture=null;
function center(){
  let lo=127,hi=0;
  for(const {n} of items.value){lo=Math.min(lo,n.midi);hi=Math.max(hi,n.midi);}
  if(lo>hi)lo=hi=60;
  top.value=clamp(Math.round((lo+hi+pitchSteps.value-1)/2),pitchSteps.value-1,127);
}
function updateSize(){
  width.value=surface.value.clientWidth;
  height.value=surface.value.clientHeight;
  center();cancelAnimationFrame(frame);paint();
}
function edit(opts,ids=p.picked){
  if(p.locked)return;
  const result=editClipNotes(p.track,p.clip,ids,opts);
  if(!result){hint.value=t('检查片段边界或重叠音符');return;}
  hint.value='';
  emit('patch',{notes:result.notes},result.picked);
}
function bend(kind){
  if(!first.value||p.locked||selected.value.length!==1)return;
  const events=shapeBend(p.track,first.value,kind,depth.value,cycles.value);
  if(!events){hint.value=t('同通道有重叠音符');return;}
  hint.value='';emit('patch',{events});
}
function playback(){
  let start=Infinity,end=0;
  for(const n of selected.value){start=Math.min(n.start,start);end=Math.max(n.end,end);}
  if(end>start)emit('loop',[start+shift.value,end+shift.value]);
}
function copy(){
  let start=Infinity,end=0;
  for(const n of selected.value){start=Math.min(n.start,start);end=Math.max(n.end,end);}
  if(end>start)edit({copy:true,move:Math.ceil((end-start)/p.grid)*p.grid});
}
function queueDraw(){if(!frame)frame=requestAnimationFrame(paint);}
function paint(){
  frame=0;
  const canvas=board.value,W=width.value,H=height.value,Y=floor.value;
  if(!canvas||W<=0||H<=0)return;
  const scale=window.devicePixelRatio||1;
  if(canvas.width!==Math.round(W*scale)||canvas.height!==Math.round(H*scale)){
    canvas.width=Math.round(W*scale);canvas.height=Math.round(H*scale);
  }
  const g=canvas.getContext('2d');
  g.setTransform(scale,0,0,scale,0,0);
  const color=themeColor('--accent-sky','#6ab7ef'),sel=themeColor('--accent-gold','#f9c059');
  const ink=themeColor('--text','#f9fbff'),muted=themeColor('--muted','#9ca5b8');
  const soft=themeColor('--surface-soft','#222938'),line=themeColor('--hairline','#383e51');
  g.fillStyle=themeColor('--surface','#191e29');g.fillRect(0,0,W,H);
  g.textBaseline='middle';g.font='11px system-ui';
  const dim=themeColor('--piano-dim','#06091560'),noteText=themeColor('--piano-note-label','#111827'),handle=themeColor('--piano-note-grip','#15191f88');
  const blackKey=themeColor('--piano-key-black','#293042'),whiteKey=themeColor('--piano-key-white','#e4e8f0');
  for(let n=base.value;n<=top.value;n++){
    const y=atPitch(n);
    const black=[1,3,6,8,10].includes(n%12);
    if(black){g.fillStyle=soft;g.fillRect(0,y,W,row.value);}
    g.fillStyle=line;g.fillRect(0,y+row.value-1,W,1);
    g.fillStyle=black?blackKey:whiteKey;
    g.fillRect(0,y,black?p.head*.68:p.head,row.value-1);
    g.fillStyle=black?whiteKey:blackKey;
    if(n%12===0||row.value>=14)g.fillText(noteName(n),10,y+row.value/2);
    if(n%12===0){g.save();g.globalAlpha=.17;g.fillStyle=color;g.fillRect(p.head,y+row.value-1,W,1);g.restore();}
  }
  g.fillStyle=muted;g.fillText(p.track.name||t('校对'),10,ruler/2,p.head-14);
  g.fillStyle=ink;g.fillText(lane.value?'CC '+lane.value:t('力度'),10,Y+20);
  g.save();g.beginPath();g.rect(p.head,0,W-p.head,H);g.clip();
  const bars=p.timeline?iterBars(p.timeline,p.left,p.left+(W-p.head)/p.zoom):[];
  for (const bar of bars){
    const x=Math.round(at(bar.tick));
    g.globalAlpha=.26;g.fillStyle=muted;g.fillRect(x,0,1,H);g.globalAlpha=1;
    if(bar.ticks*p.zoom>24||bar.bar%4===0){g.fillStyle=ink;g.fillText(String(bar.bar+1),x+5,ruler/2);}
    if(bar.ticks*p.zoom/bar.num>9)for(let j=1;j<bar.num;j++){
      g.fillStyle=line;g.fillRect(Math.round(at(bar.tick+j*bar.ticks/bar.num)),ruler,1,H);
    }
  }
  g.fillStyle=dim;
  const a=clamp(at(p.clip.startTick),p.head,W),b=clamp(at(p.clip.endTick),p.head,W);
  g.fillRect(p.head,ruler,a-p.head,H);g.fillRect(b,ruler,W-b,H);
  g.fillStyle=line;g.fillRect(p.head,Y,W,1);
  const active=new Set(p.picked);
  const pos=shift.value;
  for(const {n,i} of items.value){
    const x=at(n.start+pos),right=at(n.end+pos);
    if(x>W||right<=p.head)continue;
    const w=Math.max(2,right-x-1),y=atPitch(n.midi);
    const selected=active.has(i);
    g.fillStyle=selected?sel:n.muted||n.locked?muted:color;
    if(!lane.value){
      const h=laneY(n.vel);
      g.fillRect(x,h,2,H-4-h);g.beginPath();g.arc(x+1,h,3,0,Math.PI*2);g.fill();
    }
    if(y<ruler||y>=Y)continue;
    g.globalAlpha=selected?1:.54+.46*clamp(n.vel,1,127)/127;
    g.fillRect(x,y+1,w,row.value-2);g.globalAlpha=1;
    if(w>32&&row.value>=13){g.fillStyle=noteText;g.fillText(noteName(n.midi),x+3,y+row.value/2,w-4);}
    if(selected&&w>12){g.fillStyle=handle;g.fillRect(x+w-4,y+3,2,row.value-6);}
  }
  if(lane.value){
    let last;
    g.strokeStyle=color;g.lineWidth=1.5;g.beginPath();
    const points=(p.track.ccs||[]).filter(e=>e.cc===lane.value&&(e.ch??p.track.ch)===p.track.ch);
    for(const e of points){
      const x=at(e.tick+pos),y=laneY(e.cv??e.val);
      if(last!=null){g.lineTo(x,last);g.lineTo(x,y);}else g.moveTo(x,y);
      if(x>W)break;
      g.fillStyle=color;g.fillRect(x-2,y-2,4,4);last=y;
    }
    if(last!=null)g.lineTo(W,last);
    g.stroke();
  }
  // Draw the pitch-bend envelope over the focused note.
  if(first.value){
    const n=first.value;
    const y=atPitch(n.midi)+row.value/2;
    g.save();g.beginPath();g.rect(p.head,ruler,W-p.head,Y-ruler);g.clip();
    g.strokeStyle=ink;g.lineWidth=1.5;g.beginPath();g.moveTo(at(n.start+pos),y);
    for(const e of p.track.events||[]){
      if(e.type!=='bend'||e.tick<n.start||e.tick>n.end||(e.ch??p.track.ch)!==(n.ch??p.track.ch))continue;
      g.lineTo(at(e.tick+pos),y-(e.val-8192)/4096*row.value);
    }
    g.stroke();g.restore();
  }
  if(gesture?.moved){
    const d=gesture;
    g.strokeStyle=sel;g.fillStyle=sel;g.lineWidth=1.5;
    if(d.mode==='cc'){
      g.beginPath();
      for(const a of d.points)g.lineTo(at(a.tick+pos),laneY(a.cv));
      g.stroke();
    }else if(d.mode==='box'){
      g.strokeRect(d.x,d.y,d.dx,d.dy);g.globalAlpha=.2;g.fillRect(d.x,d.y,d.dx,d.dy);
    }else if(d.mode==='move'||d.mode==='end'){
      for(const n of selected.value){
        const start=n.start+(d.edit.move||0);
        const y=atPitch(n.midi+(d.edit.shift||0));
        g.strokeRect(at(start+pos),y,Math.max(2,(n.end-n.start+(d.edit.extend||0))*p.zoom),row.value-1);
      }
    }else if(d.mode==='velocity')g.fillRect(p.head,laneY(d.vel),W,1);
  }
  g.restore();
}
function where(e){
  const rect=board.value.getBoundingClientRect();
  return {x:e.clientX-rect.left,y:e.clientY-rect.top};
}
function hit(x,y){
  const tick=local(x);
  const vel=y>=floor.value;
  for(let j=items.value.length-1;j>=0;j--){
    const {n,i}=items.value[j];
    if(vel?Math.abs(tick-n.start)*p.zoom<=5:n.midi===pitch(y)&&tick>=n.start&&tick<=n.end+1/p.zoom)
      return {n,i};
  }
  return null;
}
function velAt(y){return clamp(Math.round((height.value-6-y)/(height.value-floor.value-16)*127),1,127);}
function point(x,y){
  return {tick:clamp(local(x),p.clip.offsetTick,p.clip.endTick-shift.value-1),cv:y>=height.value-6?0:velAt(y)};
}
function down(e){
  if(gesture)return false;
  board.value.focus({preventScroll:true});
  hint.value='';
  const {x,y}=where(e);
  if(x<p.head)return false;
  if(y<ruler){emit('seek',local(x)+shift.value);return false;}
  let mode='box',points=[];
  const additive=e.ctrlKey||e.shiftKey||e.metaKey;
  const found=hit(x,y);
  if(e.button===1)mode='pan';
  else if(y>=floor.value&&lane.value){
    if(p.locked)return false;
    mode='cc';points=[point(x,y)];
  }else if(found){
    const {n,i}=found;
    if(additive&&p.picked.includes(i)){emit('select',p.picked.filter(j=>j!==i));return false;}
    if(!p.picked.includes(i))emit('select',additive?[...p.picked,i]:[i]);
    if(p.locked)return false;
    mode=y>=floor.value?'velocity':Math.abs(at(n.end+shift.value)-x)<5?'end':'move';
  }else if(!additive)emit('select',[]);
  if(y>=floor.value&&mode==='box')return false;
  gesture={mode,points,x,y,dx:0,dy:0,vel:velAt(y),id:e.pointerId,base:additive?p.picked:[],
    prior:p.picked,left:p.left,clip:p.clip,track:p.track,revision:p.revision};
  emit('interacting',true);
  return gesture;
}
function move(e){
  const d=gesture,{x,y}=where(e);
  if(!d||e.pointerId!==d.id)return;
  const last=d.dx;
  d.dx=x-d.x;d.dy=y-d.y;
  if(Math.abs(d.dx)+Math.abs(d.dy)<3&&!d.moved)return;
  d.moved=true;
  const dt=e.altKey?Math.round(d.dx/p.zoom):snap(d.dx/p.zoom);
  if(d.mode==='move')d.edit={move:dt,shift:-Math.round(d.dy/row.value)};
  if(d.mode==='end')d.edit={extend:dt};
  if(d.mode==='velocity')d.vel=velAt(y);
  if(d.mode==='cc')d.points.push(point(x,y));
  if(d.mode==='pan')emit('pan',(last-d.dx)/p.zoom);
  queueDraw();
}
function up(e){
  if(!gesture||e.pointerId!==gesture.id)return;
  const {x,y}=where(e);
  if(gesture.mode!=='pan'&&(x<p.head||x>=width.value||y<ruler||y>=height.value))return rollback('outside');
  if(gesture.clip!==p.clip||gesture.track!==p.track||gesture.revision!==p.revision)return rollback('change');
  const d=gesture;gesture=null;
  emit('interacting',false);
  if(d.mode==='cc'){
    const ccs=drawController(p.track,lane.value,d.points);
    if(ccs)emit('patch',{ccs});
  }else if(d.mode==='velocity')edit({velocity:d.vel});
  else if(d.moved&&d.mode==='box'){
    const a=local(d.x),b=local(d.x+d.dx),u=pitch(d.y),v=pitch(d.y+d.dy);
    const ids=new Set(d.base);
    for(const {i,n} of items.value)if(n.start<=Math.max(a,b)&&n.end>Math.min(a,b)&&n.midi>=Math.min(u,v)&&n.midi<=Math.max(u,v))ids.add(i);
    emit('select',[...ids]);
  }else if(d.edit&&(d.edit.move||d.edit.shift||d.edit.extend))edit(d.edit);
  queueDraw();
}
function rollback(reason){
  const d=gesture;
  if(!d)return;
  gesture=null;
  emit('interacting',false);
  if(reason!=='change'&&reason!=='route'&&d.track===p.track&&d.clip===p.clip&&d.revision===p.revision){
    if(d.mode==='pan')emit('pan',d.left-p.left);
    else emit('select',d.prior);
  }
  queueDraw();
}
const bindDrag=button=>pointerDrag({button,threshold:3,start:down,move,tap:up,commit:up,cancel:rollback});
const editGesture=bindDrag(0),panGesture=bindDrag(1);
function startGesture(e){(e.button===1?panGesture:editGesture).down(e);}
function cancel(reason='escape'){editGesture.cancel(reason);panGesture.cancel(reason);}
function insert(e){
  const {x,y}=where(e);
  if(p.locked||x<p.head||y<ruler||y>=floor.value||hit(x,y))return;
  const tick=local(x)+shift.value;
  const start=clamp((e.altKey?tick:snap(tick))-shift.value,p.clip.offsetTick,p.clip.endTick-shift.value-1);
  edit({insert:{start,midi:pitch(y),length:p.grid===1?Math.max(1,Math.round(p.tpb/2)):p.grid}},[]);
}
function wheel(e){
  if(gesture)return;
  if(e.ctrlKey||e.metaKey)emit('zoom',e.deltaY<0?1.2:1/1.2);
  else if(e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY))emit('pan',(e.deltaX||e.deltaY)/p.zoom);
  else top.value=clamp(top.value-3*Math.sign(e.deltaY),pitchSteps.value-1,127);
}
function key(e){
  if(e.isComposing||gesture&&e.key!=='Escape')return;
  const mod=e.ctrlKey||e.metaKey;
  if(e.key==='Escape'){if(gesture)cancel();else emit('select',[]);}
  else if(mod&&e.key.toLowerCase()==='a')emit('select',items.value.map(x=>x.i));
  else if(mod&&e.key.toLowerCase()==='d')copy();
  else if(e.key==='Delete'||e.key==='Backspace')edit({remove:true});
  else if(e.key==='ArrowUp'||e.key==='ArrowDown')edit({shift:(e.shiftKey?12:1)*(e.key==='ArrowUp'?1:-1)});
  else if(e.key==='ArrowLeft'||e.key==='ArrowRight')edit({[e.shiftKey?'extend':'move']:p.grid*(e.key==='ArrowRight'?1:-1)});
  else return;
  e.preventDefault();e.stopPropagation();
}
watch([()=>p.clip.id,()=>p.track],()=>{cancel('change');hint.value='';center();});
watch([()=>p.revision,()=>p.locked,()=>p.clip,()=>p.zoom,()=>p.grid,()=>p.head,lane],()=>cancel('change'));
watch([()=>p.zoom,()=>p.left,()=>p.picked,()=>p.clip,()=>p.revision,top,row,lane],queueDraw);
onMounted(()=>{
  observer=new ResizeObserver(updateSize);observer.observe(surface.value);updateSize();
  themeObserver=new MutationObserver(queueDraw);
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class','style','data-theme']});
});
onDeactivated(()=>cancel('route'));
onBeforeUnmount(()=>{cancel('route');observer?.disconnect();themeObserver?.disconnect();cancelAnimationFrame(frame);});
</script>

<template>
  <div class="detail card" data-guide="clip-review">
    <div class="tools">
      <strong>{{track.name||t('校对')}}</strong>
      <span>{{selected.length}} / {{items.length}}</span>
      <span v-if="locked">{{t('轨道已锁定')}}</span>
      <select v-model.number="lane" :aria-label="t('控制器')">
        <option :value="0">{{t('力度')}}</option>
        <option :value="1">CC1 · {{t('调制')}}</option>
        <option :value="7">CC7 · {{t('音量')}}</option>
        <option :value="10">CC10 · {{t('声像')}}</option>
        <option :value="11">CC11 · {{t('表情')}}</option>
        <option :value="64">CC64 · {{t('踏板')}}</option>
        <option :value="74">CC74 · {{t('亮度')}}</option>
      </select>
      <button @click="center">{{t('音域居中')}}</button>
      <button :aria-pressed="guitar" @click="guitar=!guitar">{{t('双吉他')}}</button>
      <template v-if="first">
        <b>{{noteName(first.midi)}}</b>
        <button @click="playback">{{t('循环选区')}}</button>
        <template v-if="!locked">
          <button :aria-label="t('降半音')" @click="edit({shift:-1})">−1</button>
          <button :aria-label="t('升半音')" @click="edit({shift:1})">+1</button>
          <label>{{t('力度')}}<input type="number" min="1" max="127" :value="first.vel" @change="edit({velocity:$event.target.valueAsNumber})"></label>
          <label>{{t('长度')}}<input type="number" min="1" :value="first.end-first.start" @change="edit({length:$event.target.valueAsNumber})"></label>
          <button @click="copy">{{t('复制')}}</button>
          <button @click="edit({remove:true})">{{t('删除')}}</button>
        </template>
      </template>
    </div>
    <div class="piano" ref="surface">
      <canvas ref="board" tabindex="0" :aria-label="t('钢琴卷帘')" @keydown="key" @pointerdown="startGesture"
        @wheel.prevent="wheel" @dblclick="insert" />
      <i v-if="headX>=head&&headX<width" :style="{left:headX+'px'}"></i>
      <span v-if="hint" role="status">{{hint}}</span>
    </div>
    <div v-if="!locked&&!track.isDrum" class="tools expression">
      <span>{{t('奏法')}}</span>
      <button v-for="(label,key) in {legato:t('连奏'),staccato:t('断奏'),tenuto:t('保持音'),accent:t('重音'),pizzicato:t('拨奏'),marcato:t('强奏'),reset:t('还原奏法')}" :key="key"
        :disabled="!first" :aria-pressed="first?.articulation===key" @click="edit({articulation:key})">{{label}}</button>
      <label>{{t('幅度')}}<input type="number" v-model.number="depth" min=".05" max="2" step=".05" @change="depth=clamp(depth,.05,2)"></label>
      <label>{{t('周期数')}}<input type="number" v-model.number="cycles" min="1" max="10" step="1" @change="cycles=clamp(Math.round(cycles),1,10)"></label>
      <button :disabled="selected.length!==1" @click="bend('bend')">{{t('推弦')}}</button>
      <button :disabled="selected.length!==1" @click="bend('vibrato')">{{t('揉弦')}}</button>
      <button :disabled="selected.length!==1" @click="bend('slideUp')">{{t('上滑音')}}</button>
      <button :disabled="selected.length!==1" @click="bend('slideDown')">{{t('下滑音')}}</button>
      <button :disabled="selected.length!==1" @click="bend('reset')">{{t('清除弯音')}}</button>
    </div>
    <GuitarPanel v-if="guitar" :clips="clips" :tracks="tracks" :clip="clip" :note="first" :tick="playTick"
      :locked="locked" :tpb="tpb" :revision="revision" @seek="emit('seek',$event)" @string="edit({string:$event})"/>
  </div>
</template>

<style scoped>
.detail{display:flex;flex:1;flex-direction:column;padding:0;min-height:258px;min-width:0;overflow:auto}
.piano{position:relative;flex:1;min-height:180px;overflow:hidden;outline:1px solid var(--hairline)}
.piano canvas{display:block;position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair}
.piano canvas:focus-visible{outline:1px solid var(--accent-sky);outline-offset:-1px}
.piano i{position:absolute;top:0;bottom:0;width:2px;pointer-events:none;background:var(--accent-gold,#f5bf59)}
.piano span{position:absolute;right:10px;top:30px;padding:6px 10px;background:var(--surface);color:var(--accent-gold,#f5bf59);border-radius:var(--r-sm);pointer-events:none}
.tools,.tools label{display:flex;align-items:center;gap:var(--sp-2)}
.tools{font-size:var(--fs-sm);flex:none;flex-wrap:wrap;padding:6px 10px;color:var(--text2);font-variant-numeric:tabular-nums}
.tools strong{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;max-width:18ch;color:var(--text)}
.tools b{color:var(--accent-sky)}
.tools button,.tools input,.tools select{border:1px solid var(--hairline);color:var(--text);background:var(--canvas);border-radius:var(--r-sm);font:inherit;padding:4px 7px}
.tools input{width:8ch}
.tools button{cursor:pointer}
.tools button:hover:not(:disabled),.tools button[aria-pressed=true]{background:color-mix(in srgb,var(--accent-sapphire) 20%,var(--surface));border-color:var(--accent-sky)}
.tools button:disabled{opacity:.4;cursor:default}
.tools span{color:var(--muted)}
</style>
