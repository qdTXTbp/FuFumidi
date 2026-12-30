import {ref,watch,nextTick,onBeforeUnmount} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {panelBounds,movePanel,sizePanel} from '../../core/viz/view-motion.js';

// Position and size use existing local preferences. A dock is just a named
// edge in those coordinates, so old free-floating positions remain valid.
export function useVizPanel(savePrefs){
  const fxPanel=ref(false),fxPanelEl=ref(null);
  const fxPanelPos=ref({x:0,y:0,dock:'free'}),fxPanelSize=ref({w:0,h:0});
  const dragging=ref(false);
  const panelFields=ref(false), fieldValues=ref({});
  function syncFields() {
    if(panelFields.value && fxPanelEl.value)fieldValues.value=read();
  }
  function editField(key,input){
    if(drag.active || !['x','y','w','h'].includes(key))return;
    const rect=read(), value=input.valueAsNumber;
    if(Number.isFinite(value)){
      const size=key==='w' || key==='h';
      const next=panelBounds({...rect,[key]:value,dock:size?rect.dock:'free'},...screen());
      place(next,size);
      input.value=String(next[key]);
      savePrefs();
    }else input.value=String(rect[key]);
  }
  watch([fxPanelPos,fxPanelSize,panelFields],syncFields,{flush:'post'});
  watch(fxPanel,shown=>{if(!shown)panelFields.value=false;});
  const screen=()=>[window.innerWidth,window.innerHeight];
  function read(){
    const el=fxPanelEl.value;
    return {...fxPanelPos.value,w:el?.offsetWidth||560,h:el?.offsetHeight||260};
  }
  function place(rect,size=false){
    fxPanelPos.value={x:rect.x,y:rect.y,dock:rect.dock};
    if(size)fxPanelSize.value={w:rect.w,h:rect.h};
  }
  function fit(){
    if(!fxPanelEl.value||drag.active)return;
    const rect=read();
    syncFields();
    if(!rect.x&&!rect.y)Object.assign(rect,{x:(innerWidth-rect.w)/2,y:innerHeight*.14});
    const next=panelBounds(rect,...screen());
    if(next.x!==rect.x||next.y!==rect.y||next.dock!==rect.dock)place(next);
  }
  const drag=pointerDrag({
    start(e){
      const size=e.target.closest('[data-panel-resize]');
      if(!size&&e.target.closest('button,select,input,label'))return false;
      return {original:read(),priorSize:fxPanelSize.value,size:!!size};
    },
    move(e,s){
      dragging.value=true;
      const {original:p,size}=s.payload;
      const next=size?sizePanel(p,s.dx,s.dy,...screen()):movePanel(p,s.dx,s.dy,...screen(),!e.altKey);
      place(next,size);
    },
    commit(){dragging.value=false;savePrefs();},
    cancel(_,s){
      if(dragging.value){
        place(s.payload.original);
        fxPanelSize.value=s.payload.priorSize;
      }
      dragging.value=false;
    }
  });
  function dockPanel(dock){
    if(drag.active)return;
    const p=read();
    if(dock==='free'&&p.dock!=='free'){
      p.x=(innerWidth-p.w)/2;p.y=innerHeight*.14;
    }
    place(panelBounds({...p,dock},...screen()));
    savePrefs();
  }
  function keyPanel(e){
    if(e.target!==e.currentTarget||drag.active)return;
    if(e.key==='Home'){e.preventDefault();resetPanelPos();return;}
    const dir={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowRight:[1,0],ArrowLeft:[-1,0]}[e.key];
    if(!dir)return;
    e.preventDefault();e.stopPropagation();
    const [dx,dy]=dir.map(d=>d*(e.shiftKey?24:4));
    const size=e.target.hasAttribute('data-panel-resize');
    place(size?sizePanel(read(),dx,dy,...screen()):movePanel(read(),dx,dy,...screen(),false),size);
    savePrefs();
  }
  async function resetPanelPos(){
    drag.cancel();
    fxPanelSize.value={w:0,h:0};fxPanelPos.value={x:0,y:0,dock:'free'};
    await nextTick();fit();savePrefs();
  }
  let opener=null;
  function toggleFxPanel(event){
    if(fxPanel.value){hidePanel(event);return;}
    opener=event?.currentTarget || document.activeElement;
    fxPanel.value=true;
    nextTick(()=>{
      if(fxPanel.value)fxPanelEl.value?.querySelector('.fx-panel-head')?.focus({preventScroll:true});
    });
  }
  function fitPanel(){drag.cancel();fit();}
  function hidePanel(event){
    const restore=event && opener;
    opener=null;
    drag.cancel();
    fxPanel.value=false;
    // A tab change, unmount or a newly opened overlay keeps its own focus.
    if(restore)nextTick(()=>{
      if(!fxPanel.value && restore.isConnected && !restore.disabled && restore.getClientRects().length &&
         (!document.activeElement || document.activeElement===document.body || document.activeElement===restore)){
        restore.focus({preventScroll:true});
      }
    });
  }
  watch(fxPanelEl,(el,_,cleanup)=>{
    if(!el)return;
    fit();
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(fit);
    observer?.observe(el);
    cleanup(()=>{observer?.disconnect();drag.cancel();});
  },{flush:'post'});
  onBeforeUnmount(()=>drag.cancel());
  return {fxPanel,fxPanelEl,fxPanelPos,fxPanelSize,dragging,panelFields,fieldValues,editField,toggleFxPanel,fitPanel,hidePanel,
    dockPanel,keyPanel,resetPanelPos,onPanelDown:drag.down};
}
