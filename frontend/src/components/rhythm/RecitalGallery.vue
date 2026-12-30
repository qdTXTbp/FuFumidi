<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import Icon from '../Icon.vue';
import RecitalSwatch from './RecitalSwatch.vue';
import RecitalCoin from './RecitalCoin.vue';
import { THEME_PRICE } from '../../core/rhythm/rewards.js';
import { get,save } from '../../core/rhythm/archive.js';
import { recital } from '../../core/rhythm/recitals.js';
import { THEME_CATALOG } from '../../core/rhythm/theme.js';
import { galleryOrder,moveCover } from '../../core/rhythm/theme-transform.js';
import { useThemeSorter } from './useThemeSorter.js';
import { t } from '../../core/i18n.js';

const props=defineProps({
  selected:Object,
  // "cabinet" is the full four-column collection. "rail" is its floating
  // film strip. The compact default is used by the song picker dialog.
  mode:{type:String,default:'compact'},
  personal:{type:Array,default:()=>[]},
  hasTheme:Function,
  appliedVersion:Number,
  applied:String
});
const emit=defineEmits(['choose']);
const filter=ref('all'),rail=ref(null),stars=ref([]),error=ref(false),loading=ref(true);
const query=ref('');
const sort=ref('manual'),order=ref([]),before=ref([]),after=ref([]),sorting=ref(false),sortError=ref(false);
const sorts=computed(()=>({manual:t('手动排序'),name:t('按名称'),favorite:t('收藏优先'),owned:t('已拥有优先')}));
// Keep all revisions in the editor. The shelf displays the newest cover
// per design so repeated editing never fills the collection with copies.
const personal=computed(()=>{
  const latest=new Map();
  for(const entry of props.personal){
    if(!entry?.id||entry.id.startsWith('preset-'))continue;
    if(!latest.has(entry.id)||latest.get(entry.id).version<entry.version)latest.set(entry.id,entry);
  }
  return [...latest.values()];
});
const collection=computed(()=>personal.value.length?[...THEME_CATALOG,...personal.value]:THEME_CATALOG);
const fullOrder=computed(()=>galleryOrder(collection.value.map(v=>v.id),order.value));
const tabs=computed(()=>[
  ['all',t('全部'),'list'],
  ...(props.hasTheme?[['owned',t('可用主题'),'check']]:[]),
  ['concert',t('协奏系列'),'music'],
  ['stage',t('合奏'),'performance'],
  ['solo',t('独奏'),'mic'],
  ...(personal.value.length?[['mine',t('个人预设'),'palette']]:[]),
  ['saved',t('收藏'),'heart-o']
].map(([id,name,icon])=>[id,name,icon,subset(id).length]));
const subset=id=>id==='mine'?personal.value:id==='all'?collection.value:id==='owned'?
  collection.value.filter(v=>props.hasTheme(v.source)):id==='saved'?
  collection.value.filter(v=>stars.value.includes(v.id)):THEME_CATALOG.filter(v=>recital(v.source).family===id);
const active=v=>props.applied===v.id&&(!props.appliedVersion||props.appliedVersion===v.version);
const visible=computed(()=>{
  const q=query.value.trim().toLowerCase();
  const ids=new Map(fullOrder.value.map((id,i)=>[id,i]));
  const rows=subset(filter.value).filter(v=>!q||v.name.toLowerCase().includes(q)||t(v.name).toLowerCase().includes(q));
  return rows.sort((a,b)=>{
    const prior=ids.get(a.id)-ids.get(b.id);
    if(sort.value==='name')return t(a.name).localeCompare(t(b.name))||prior;
    if(sort.value==='favorite')return Number(stars.value.includes(b.id))-Number(stars.value.includes(a.id))||prior;
    if(sort.value==='owned'&&props.hasTheme)return Number(props.hasTheme(b.source))-Number(props.hasTheme(a.source))||prior;
    return prior;
  });
});
const canSort=computed(()=>props.mode==='cabinet'&&sort.value==='manual'&&!loading.value&&!sorting.value);
async function storeOrder(next,mode=sort.value,direction=0){
  if(loading.value||sorting.value)return;
  const prior={ids:[...order.value],mode:sort.value};
  sorting.value=true;sortError.value=false;
  order.value=next;sort.value=mode;
  try{
    await save('profile','recitalOrder',{ids:[...next],mode});
    if(direction===0)after.value=[];
    const stack=direction<0?after:before;
    stack.value=[...stack.value.slice(-23),prior];
    if(direction)(direction<0?before:after).value.pop();
  }catch{order.value=prior.ids;sort.value=prior.mode;sortError.value=true;}
  finally{sorting.value=false;}
}
function rewind(direction){
  if(sorter.cancel())return;
  const entry=(direction<0?before:after).value.at(-1);
  if(entry)storeOrder(entry.ids,entry.mode,direction);
}
async function moveCoverTo(from,to,step=0){
  if(!canSort.value)return;
  const ids=fullOrder.value;
  const next=moveCover(ids,visible.value.map(v=>v.id),from,to);
  if(next===ids)return;
  await storeOrder(next);
  await nextTick();
  const item=[...rail.value?.children||[]].find(row=>row.dataset.sortId===from);
  // Keep repeated clicks and keyboard activation on the moved card. At an
  // edge the opposite action remains available, including in search results.
  const control=step && (item?.querySelector('[data-cover-step="'+step+'"]:enabled') ||
    item?.querySelector('[data-cover-step]:enabled'));
  (control || item?.querySelector('.rc-grip'))?.focus({preventScroll:true});
  if(item)reveal(item);
}
function stepCover(id,step){
  if(!canSort.value||sorter.active)return;
  const index=visible.value.findIndex(v=>v.id===id);
  const target=index>=0&&visible.value[index+step];
  if(target)moveCoverTo(id,target.id,step);
}
const sorter=useThemeSorter({container:rail,allowed:()=>canSort.value,commit:moveCoverTo});
watch([filter,query,sort,()=>props.mode,()=>visible.value.map(v=>v.id).join('|')],()=>sorter.cancel());
function historyKey(e) {
  if(props.mode!=='cabinet'||!(e.ctrlKey||e.metaKey)||e.target.closest('input,select,textarea')||e.repeat)return;
  const k=e.key.toLowerCase();
  if(k!=='z'&&k!=='y')return;
  e.preventDefault();e.stopPropagation();rewind(k==='z'&&!e.shiftKey?-1:1);
}
function moveTo(event,step,vertical=false){
  const item=event.target.closest('article');
  if(!item)return;
  const items=[...rail.value.querySelectorAll('article')],index=items.indexOf(item);
  const cols=vertical?getComputedStyle(rail.value).gridTemplateColumns.split(' ').length:1;
  if(event.target.closest('.rc-grip')||event.shiftKey&&canSort.value){
    const to=items[index+step*cols];
    if(to)moveCoverTo(item.dataset.sortId,to.dataset.sortId);
    return;
  }
  const i=((index+step*cols)%items.length+items.length)%items.length;
  const key=event.target.closest('.rc-star')?'.rc-star':'.rc-choose';
  items[i]?.querySelector(key)?.focus({preventScroll:true});reveal(items[i]);
  if(props.mode==='rail'&&visible.value[i])emit('choose',visible.value[i]);
}
function reveal(tile=null,force=false){
  const node=rail.value;
  if(!node)return;
  tile=tile||node.querySelector('.is-current');
  if(!tile)return;
  const top=tile.offsetTop,height=tile.offsetHeight;
  if(force||top<node.scrollTop||top+height>node.scrollTop+node.clientHeight){
    if(props.mode==='cabinet'){
      // Keep the first visible row whole when returning from a preview or
      // resizing the keyboard-focused collection. Avoid snapping wheel input.
      const style=getComputedStyle(node),gap=parseFloat(style.rowGap)||0;
      const padding=parseFloat(style.paddingTop)||0;
      const stride=height+gap||1;
      const rows=Math.max(1,Math.floor((node.clientHeight-padding*2+gap)/stride));
      node.scrollTop=Math.max(0,Math.round(top-padding-Math.floor(rows/2)*stride));
    }else node.scrollTop=Math.max(0,top-(node.clientHeight-height)/2);
  }
}
function changeFilter(id,clear=false){
  filter.value=id;
  if(clear)query.value='';
  if(rail.value)rail.value.scrollTop=0;
}
async function favorite(id,event){
  if(loading.value||sorting.value)return;
  sorter.cancel();
  const restore=document.activeElement===event.currentTarget;
  const index=visible.value.findIndex(v=>v.id===id),mode=props.mode;
  const before=stars.value;
  stars.value=before.includes(id)?before.filter(v=>v!==id):[...before,id];
  loading.value=true;error.value=false;
  try{await save('profile','recitalFavorites',[...stars.value]);}
  catch{stars.value=before;error.value=true;}
  finally{loading.value=false;}
  await nextTick();
  if(!restore||props.mode!==mode||!rail.value||document.activeElement!==document.body)return;
  const rows=[...rail.value.querySelectorAll('article')];
  const target=rows.find(v=>v.dataset.sortId===id)||rows[Math.min(index,rows.length-1)];
  if(target){target.querySelector('.rc-star')?.focus({preventScroll:true});reveal(target);}
  else rail.value.querySelector('.rc-empty button')?.focus();
}
async function focus(){
  await nextTick();
  let item=rail.value?.querySelector('.is-current');
  if(!item&&props.mode==='rail'){
    changeFilter('all',true);await nextTick();item=rail.value?.querySelector('.is-current');
  }
  reveal(item,true);
  item?.querySelector('.rc-choose')?.focus({preventScroll:true});
}
defineExpose({focus});
let resize;
onBeforeUnmount(()=>resize?.disconnect());
onMounted(async()=>{
  resize=new ResizeObserver(()=>{
    sorter.cancel();
    if(props.mode!=='cabinet'||!rail.value?.contains(document.activeElement))return;
    const tile=document.activeElement.closest('article');
    if(tile)reveal(tile,true);
  });
  resize.observe(rail.value);
  const [ids,memory]=await Promise.all([get('profile','recitalFavorites').catch(()=>[]),get('profile','recitalOrder').catch(()=>null)]);
  if(memory&&Array.isArray(memory.ids)){
    order.value=memory.ids.filter(v=>typeof v==='string'&&/^[a-z0-9_-]{1,64}$/i.test(v));
    if(Object.hasOwn(sorts.value,memory.mode))sort.value=memory.mode;
  }
  // Do not discard a favorite if another picker only shows built-ins.
  stars.value=Array.isArray(ids)?[...new Set(ids.filter(v=>typeof v==='string'&&/^[a-z0-9_-]{1,64}$/i.test(v)))]:[];
  loading.value=false;
  // Start full collections at the first engraved cover. In the compact
  // pickers show the current choice immediately, even for a legacy preset.
  if(props.mode!=='cabinet')reveal();
});
watch(()=>props.mode,async mode=>{if(mode==='rail'||mode==='cabinet')await focus();},{flush:'post'});
watch(()=>props.selected?.id,()=>reveal(),{flush:'post'});
watch(query,()=>{if(rail.value)rail.value.scrollTop=0;});
</script>
<template>
  <section class="rc-gallery" :class="['rc-'+mode,{'rc-shop':!!hasTheme}]" :aria-label="t('谱面主题')" @keydown="historyKey">
    <aside v-show="mode!=='rail'" class="rc-index">
      <div v-if="mode==='cabinet'&&!hasTheme" class="rc-index-name">
        <svg viewBox="0 0 40 40" role="presentation">
          <path d="M1 31L14 6H26L39 31H1ZM20 7V31M8 31L17 6M32 31L23 6"/>
          <path d="M13 18H26M8 25H31" stroke-opacity=".5"/>
          <circle cx="18" cy="18" r="2.2"/><circle cx="25" cy="25" r="2.2"/>
        </svg>
        <b>{{t('谱面主题')}}</b>
      </div>
      <label class="rc-find" v-if="mode==='cabinet'">
        <Icon name="search" :size="17"/>
        <input type="search" v-model="query" :aria-label="t('搜索主题')" :placeholder="t('搜索主题')">
      </label>
      <div v-if="mode==='cabinet'" class="rc-sort">
        <select :value="sort" :aria-label="t('主题排序')" :disabled="sorting||loading" @change="storeOrder(order,$event.target.value)">
          <option v-for="(name,id) in sorts" :key="id" :value="id">{{name}}</option>
        </select>
        <button :aria-label="t('撤销排序')" :title="t('撤销排序')" :disabled="!before.length||sorting" @click="rewind(-1)"><Icon name="undo" :size="15"/></button>
        <button :aria-label="t('重做排序')" :title="t('重做排序')" :disabled="!after.length||sorting" @click="rewind(1)"><Icon name="redo" :size="15"/></button>
      </div>
      <small v-if="sortError" role="alert">{{t('排序保存失败')}}</small>
      <div class="rc-filters">
        <button v-for="[id,name,icon,total] in tabs" :key="id" :aria-pressed="filter===id" @click="changeFilter(id)" :data-filter="id">
          <Icon v-if="mode==='cabinet'" :name="icon" :size="17"/>
          <b>{{name}}</b><span>{{total}}</span>
        </button>
      </div>
      <slot name="footer"></slot>
    </aside>
    <div ref="rail" class="rc-rail rt-palettes" @keydown.left.stop.prevent="moveTo($event,-1)" @keydown.right.stop.prevent="moveTo($event,1)"
         @keydown.up.stop.prevent="moveTo($event,-1,true)" @keydown.down.stop.prevent="moveTo($event,1,true)">
      <article v-for="(v,index) in visible" :key="v.id" :data-sort-id="v.id" :class="{'is-current':v.id===selected?.id,'is-applied':active(v)}"
        :style="{'--rc-a':v.keys[0].color,'--rc-b':v.holdColor||v.keys[5].color}">
        <button class="rc-choose" :data-owned="hasTheme?!!hasTheme(v.source):undefined" :data-preset="v.id.startsWith('preset-')?v.source:undefined" :data-theme-id="v.id" :aria-pressed="v.id===selected?.id" @click="$emit('choose',v)"
                :aria-label="t(v.name)" :title="t(v.name)+(hasTheme&&!hasTheme(v.source)?' · '+t('兑换')+' '+THEME_PRICE+' '+t('千音币'):'')" :aria-description="hasTheme?(hasTheme(v.source)?t('已拥有'):THEME_PRICE+' '+t('千音币')):undefined">
          <RecitalSwatch :theme="v" lazy/>
          <span class="rc-name"><span>{{t(v.name)}}</span></span>
          <span v-if="hasTheme&&mode!=='rail'" class="rc-price">
            <template v-if="hasTheme(v.source)"><Icon name="check" :size="16"/>{{active(v)?t('已应用'):t('已拥有')}}</template>
            <template v-else><Icon name="lock" :size="13"/><RecitalCoin/>{{THEME_PRICE}}</template>
          </span>
          <i v-else-if="active(v)||mode==='compact'&&v.id===selected?.id" class="rc-tick" :aria-label="t('已应用')"><Icon name="check" :size="16"/></i>
        </button>
        <button v-if="mode==='cabinet'&&sort==='manual'" class="rc-grip" :disabled="!canSort||visible.length<2"
          :aria-label="t('拖动或用方向键排序')+' · '+t(v.name)" :title="t('拖动或用方向键排序')" @pointerdown="canSort&&sorter.down($event)">
          <Icon name="drag" :size="17"/>
        </button>
        <div v-if="mode==='cabinet'&&sort==='manual'&&visible.length>1" class="rc-steps" role="group" :aria-label="t('主题排序')+' · '+t(v.name)">
          <button v-for="step in [-1,1]" :key="step" type="button" :data-cover-step="step"
            :disabled="!canSort||!visible[index+step]" :title="step<0?t('前移一位'):t('后移一位')"
            :aria-label="(step<0?t('前移一位'):t('后移一位'))+' · '+t(v.name)" @click="stepCover(v.id,step)">
            <Icon name="chevron" :size="15"/>
          </button>
        </div>
        <button class="rc-star" :aria-pressed="stars.includes(v.id)" :disabled="loading||sorting"
                :title="(stars.includes(v.id)?t('取消收藏'):t('收藏'))+' · '+t(v.name)"
                :aria-label="(stars.includes(v.id)?t('取消收藏'):t('收藏'))+' · '+t(v.name)" @click="favorite(v.id,$event)">
          <Icon :name="stars.includes(v.id)?'heart':'heart-o'" :size="16"/>
        </button>
      </article>
      <div v-if="!visible.length" class="rc-empty">
        <Icon :name="query?'search':'heart-o'" :size="23"/>
        {{query?t('没有匹配的主题'):t('点击谱面名称旁的爱心收藏主题')}}
        <button @click="changeFilter('all',true)">{{t('全部')}}</button>
      </div>
    </div>
    <small v-if="error" role="alert">{{t('收藏保存失败')}}</small>
  </section>
</template>
<style scoped>
.rc-gallery{
  --rc-cream:var(--ink);--rc-base:var(--surface);
  --rc-gold:var(--hall-link);--rc-soft:var(--hall-muted);
  --rc-rim:var(--hall-edge);--rc-wash:var(--hall-glass);
  display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0;min-width:0;gap:var(--sp-2);
  container:collection / inline-size;
}
.rc-gallery button{font:inherit;appearance:none;border:0;background:none;cursor:pointer;display:flex;align-items:center;justify-content:center;min-width:0;color:inherit;padding:0;}
.rc-gallery button:focus-visible{outline:2px solid var(--rc-gold);outline-offset:-1px;}
.rc-gallery .rc-filters{display:flex;gap:var(--sp-1);align-items:center;flex-wrap:wrap;}
.rc-filters button{gap:var(--sp-2);padding:6px 10px;font-size:var(--fs-sm);border-radius:var(--r-pill);}
.rc-filters button:hover{background:color-mix(in srgb,var(--rc-soft) 18%,transparent);}
.rc-filters button[aria-pressed=true]{background:var(--rc-gold);color:var(--rc-base);}
.rc-filters b{font-weight:550;}
.rc-filters span{font-size:.85em;font-variant-numeric:tabular-nums;opacity:.79;}
.rc-rail{align-content:start;display:grid;position:relative;grid-template-columns:repeat(4,minmax(0,1fr));min-height:0;min-width:0;gap:var(--sp-3);overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:6px 12px 7px 6px;scrollbar-width:thin;scrollbar-color:var(--rc-gold) var(--rc-rim);scrollbar-gutter:stable;}
.rc-compact .rc-rail{max-height:clamp(120px,calc(100vh - 412px),426px);}
.rc-rail article{position:relative;min-width:0;border:1px solid var(--rc-rim);background:var(--rc-wash);border-radius:var(--r-md);color:var(--rc-cream);isolation:isolate;}
.rc-rail article:hover{border-color:var(--hall-rim);box-shadow:var(--hall-depth);}
.rc-sort{display:flex;align-items:center;gap:2px;}
.rc-sort select{min-width:0;flex:1;height:32px;padding:0 5px;color:var(--rc-cream);border:1px solid var(--rc-rim);border-radius:var(--r-sm);font-size:var(--fs-sm);background:var(--ui-field);}
.rc-sort button,.rc-rail .rc-grip{display:grid;place-items:center;height:28px;width:28px;border-radius:var(--r-sm);}
.rc-sort button:disabled,.rc-grip:disabled{opacity:.4;}
.rc-sort button:enabled:hover{background:var(--ui-hover);}
.rc-rail .rc-grip{position:absolute;top:5px;left:5px;touch-action:none;cursor:grab;background:var(--glass-dark);color:var(--rh-white);}
.rc-rail .rc-grip:disabled{cursor:not-allowed;}
.rc-rail .rc-grip:active{cursor:grabbing;}
.rc-steps{position:absolute;top:5px;right:5px;display:flex;background:var(--glass-dark);color:var(--rh-white);border-radius:var(--r-sm);}
.rc-steps button{width:28px;height:28px;border-radius:var(--r-sm);}
.rc-steps button:disabled{opacity:.42;cursor:default;}
.rc-steps button:enabled:hover{background:color-mix(in srgb,currentColor 18%,transparent);}
.rc-steps button:focus-visible{outline:2px solid currentColor;outline-offset:-2px;}
.rc-steps button:first-child svg{transform:rotate(180deg);}
.rc-rail article[data-dragging]{z-index:3;opacity:.88;box-shadow:var(--hall-depth);pointer-events:none;}
.rc-rail article[data-drop=allow]{outline:2px dashed var(--accent);outline-offset:2px;}
.rc-rail article.is-current{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent);}
.rc-rail article:has(.rc-choose:focus-visible) {outline:2px solid var(--hall-link);outline-offset:3px;}
.rc-rail article .rc-choose:focus-visible{outline:none;}
.rc-rail .rc-choose{width:100%;height:100%;flex-direction:column;align-items:stretch;justify-content:stretch;border-radius:inherit;overflow:hidden;text-align:center;background:transparent;}
.rc-rail article.is-current .rc-choose{background:var(--ui-hover);}
@media(prefers-reduced-motion:no-preference) {
  .rh-page:not(.rh-still) .rc-rail article {transition:border-color var(--dur-1),box-shadow var(--dur-1);}
}
.rc-choose .rc-swatch{display:block;width:100%;flex-shrink:0;aspect-ratio:1.82;object-fit:fill;}
.rc-name{display:flex;align-items:center;justify-content:center;gap:var(--sp-2);min-height:34px;flex:1;padding:5px 28px;text-align:center;font-size:var(--fs-md);font-weight:650;letter-spacing:.023em;line-height:1.3;border-top:1px solid var(--rc-rim);background:transparent;}
.rc-name span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.rc-rail .rc-star{position:absolute;bottom:0;right:0;width:30px;height:32px;color:var(--rc-cream);}
.rc-rail .rc-star:is(:hover,[aria-pressed=true]){color:var(--rc-gold);filter:drop-shadow(0 0 5px var(--rc-b));}
.rc-tick{position:absolute;bottom:3px;left:4px;display:grid;place-items:center;width:25px;height:27px;color:var(--hall-link);}
.rc-empty{display:grid;grid-column:1/-1;justify-items:center;gap:var(--sp-3);font-size:var(--fs-md);padding:clamp(18px,7cqw,88px);text-align:center;}
.rc-empty button{border:1px solid var(--rc-rim);border-radius:var(--r-pill);padding:6px 22px;}
.rc-gallery.rc-cabinet{grid-template-columns:clamp(142px,16%,235px) minmax(0,1fr);grid-template-rows:minmax(0,1fr);height:100%;gap:var(--sp-4);}
.rc-cabinet .rc-index{background:var(--rc-wash);border:1px solid var(--rc-rim);border-radius:var(--r-lg);display:flex;flex-direction:column;gap:var(--sp-3);padding:clamp(8px,1.02cqw,17px);overflow:auto;min-width:0;min-height:0;color:var(--rc-cream);scrollbar-width:thin;}
.rc-index-name{display:flex;align-items:center;gap:var(--sp-2);font-weight:650;color:var(--rc-gold);font-size:var(--fs-lg);letter-spacing:.05em;line-height:1.4;}
.rc-index-name svg{fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round;width:clamp(26px,2.75cqw,44px);flex-shrink:0;}
.rc-find{min-width:0;width:100%;display:flex;align-items:center;gap:var(--sp-1);border-bottom:1px solid var(--rc-rim);color:var(--hall-muted);padding:0 4px;}
.rc-find:focus-within{border-color:var(--rc-gold);}
.rc-find input[type=search]{height:32px;min-height:30px;min-width:0;width:0;flex:1;background:transparent;border:none;outline:none;padding:0 3px;box-shadow:none;color:var(--rc-cream);}
.rc-cabinet .rc-filters{display:grid;gap:var(--sp-2);align-items:stretch;}
.rc-cabinet .rc-filters button{position:relative;justify-content:flex-start;padding:var(--sp-2) 10px;font-size:var(--fs-sm);border-radius:var(--r-sm);gap:var(--sp-2);line-height:1.45;}
.rc-cabinet .rc-filters b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.rc-cabinet .rc-filters button:hover{background:var(--ui-hover);}
.rc-cabinet .rc-filters button[aria-pressed=true]{background:var(--hall-action);color:var(--on-accent);}
.rc-cabinet .rc-filters span{margin-left:auto;}
.rc-cabinet .rc-rail{gap:var(--sp-4);padding:5px var(--sp-3) var(--sp-2) 5px;scrollbar-width:thin;scrollbar-color:var(--border-strong) transparent;}
.rc-cabinet .rc-name{min-height:34px;font-size:var(--fs-md);letter-spacing:0;}
.rc-cabinet .rc-star,.rc-cabinet .rc-tick{height:clamp(34px,3.05cqw,46px);bottom:0;}
.rc-cabinet .rc-star{width:36px;}
.rc-price{display:flex;align-items:center;justify-content:center;gap:var(--sp-1);min-height:27px;padding:1px 24px 2px;font-weight:600;font-size:var(--fs-sm);color:var(--rc-gold);font-variant-numeric:tabular-nums;}
.rc-price svg{width:20px;height:20px;}
.rc-choose[data-owned=true] .rc-price{color:var(--hall-link);font-size:var(--fs-sm);}
.rc-choose[data-owned=true] .rc-price svg{width:16px;height:16px;}
.rc-shop .rc-name{padding-block:3px;min-height:28px;}
.rc-shop.rc-cabinet .rc-rail{gap:var(--sp-3);padding-bottom:6px;}
.rc-shop.rc-cabinet .rc-swatch{aspect-ratio:2.08;}
.rc-shop .rc-star{height:30px;bottom:2px;right:2px;border-radius:var(--r-sm);}
.rc-shop .rc-star:focus-visible{outline-offset:-2px;}
.rc-shop .rc-choose[data-owned=true] .rc-price{color:var(--ui-muted);}
.rc-shop .is-applied .rc-choose[data-owned=true] .rc-price{color:var(--brand-text);}
.rc-shop .rc-price{margin-block-end:var(--sp-1);}
.rc-cabinet .rc-find{border:1px solid var(--ui-edge);background:var(--ui-field);border-radius:var(--r-sm);padding-inline:var(--sp-2);}
.rc-cabinet .rc-find:focus-within{border-color:var(--accent);}
.rc-cabinet .rc-find input[type=search]{min-width:0;}
.rc-shop .rc-star:hover{color:var(--lib-coral);}
.rc-shop .rc-index{gap:var(--sp-2);}
.rc-shop .rc-filters{gap:var(--sp-1);}
.rc-shop.rc-compact .rc-price{padding-inline:18px;}
.rc-gallery.rc-rail{display:block;padding:0;background:transparent;overflow:visible;scrollbar-gutter:auto;}
.rc-gallery.rc-rail>.rc-rail{grid-template-columns:minmax(0,1fr);gap:var(--sp-3);height:100%;padding:6px 13px 6px 9px;}
.rc-gallery.rc-rail article{border-radius:var(--r-sm);}
.rc-gallery.rc-rail .rc-name,.rc-gallery.rc-rail .rc-tick,.rc-gallery.rc-rail .rc-star{display:none;}
.rc-gallery.rc-rail .is-current::before{content:'';position:absolute;top:calc(50% - 4px);left:-8px;width:8px;height:8px;transform:rotate(45deg);background:var(--rc-cream);}
@container collection (max-width:1100px){
  .rc-cabinet .rc-rail{gap:var(--sp-3);}
  .rc-cabinet .rc-name{font-size:var(--fs-md);}
  .rc-cabinet .rc-filters button{font-size:var(--fs-sm);padding:7px;}
  .rc-cabinet .rc-filters{gap:var(--sp-1);}
  .rc-cabinet .rc-filters:has(button:nth-child(6)) button{padding-block:5px;}
  .rc-shop .rc-filters{gap:calc(var(--sp-1) / 2);}
  .rc-shop .rc-price{min-height:24px;}
  .rc-shop .rc-name{min-height:27px;padding-block:2px;padding-inline:5px;}
}
@container collection (max-width:830px){
  .rc-cabinet .rc-rail{grid-template-columns:repeat(3,minmax(0,1fr));}
  .rc-cabinet .rc-index-name{font-size:var(--fs-md);}
  .rc-compact .rc-name{font-size:var(--fs-sm);}
}
@container collection (max-width:680px){
  .rc-compact .rc-rail{grid-template-columns:repeat(3,minmax(0,1fr));}
  .rc-cabinet .rc-index-name,.rc-cabinet .rc-filters svg{display:none;}
  .rc-cabinet .rc-filters button{padding:5px 6px;gap:var(--sp-1);}
  .rc-cabinet .rc-rail{grid-template-columns:repeat(2,minmax(0,1fr));}
}
@container collection (max-width:480px){
  .rc-compact .rc-rail{grid-template-columns:repeat(2,minmax(0,1fr));}
  .rc-cabinet .rc-rail{grid-template-columns:minmax(0,1fr);}
  .rc-filters span{display:none;}
}
</style>
