import { computed, ref, shallowRef, watch } from 'vue';
import { t } from '../../core/i18n.js';
import { inspect, isLevel, reserve, signature, validHost, saveStatus } from '../../core/rhythm/submission.js';
import { get, save, remove, updateDownloads, storeSong } from '../../core/rhythm/archive.js';
import { findLocalMidi } from '../../core/rhythm/match.js';
import { label } from '../../core/rhythm/labels.js';
import { preset, publicBackground } from '../../core/rhythm/theme.js';

const MiB=1024*1024;
export const cacheChoices=[128,256,512,1024,2048,4096];
export function kindName(kind){
  return ({theme:t('谱面外观'),sfx:t('按键音效'),midi:t('原创 MIDI'),background:t('舞台背景')})[kind]||label(kind);
}
export function shelfState(state){
  return ({draft:t('本地草稿'),uploading:t('上传中'),review:t('待审核'),listed:t('已上架'),changes:t('需修改'),
    manual:t('已导出投稿包'),hosted:t('已托管，待提交')})[state]||t('本地草稿');
}
export function useCommunityShelf(r,{operate,info,object,guard,api,begin}){
  const saved=shallowRef([]),pins=shallowRef([]),receipts=shallowRef([]),quota=ref(512);
  const platform=ref('default'),repo=ref(''),preferences=ref(false);
  const cached=computed(()=>new Map(saved.value.map(row=>[signature(row),row])));
  const pinned=computed(()=>new Set([...pins.value,...(r.personalSfx?[signature(r.personalSfx)]:[])]));
  const usage=computed(()=>reserve(saved.value,null,Infinity,pinned.value).size);
  const pinnedPlan=computed(()=>reserve(saved.value,null,0,pinned.value));
  const valid=computed(()=>platform.value==='default'||validHost(repo.value));
  const listed=computed(()=>new Set(r.communityRows.map(signature)));
  const stateOf=row=>listed.value.has(signature(row))?'listed':row.state;
  const prefs=()=>save('profile','communityOptions',{quota:quota.value,pins:pins.value});
  const pinnedByUser=row=>pins.value.includes(signature(row));
  function source(){
    if(!valid.value)throw Error('invalidHost');
    return platform.value==='default'?undefined:{platform:platform.value,repo:repo.value};
  }
  async function loadReceipts(){
    receipts.value=await get('profile','submissions')||[];
  }
  async function open(){
    const config=await get('profile','communityOptions');
    if(cacheChoices.includes(config?.quota))quota.value=config.quota;
    if(Array.isArray(config?.pins))pins.value=config.pins;
    const prior=await get('profile','market');
    if(prior?.directory){
      platform.value=prior.directory.platform;repo.value=prior.directory.repo;
    }
    const local=await get('profile','communityDownloads')||[];
    saved.value=local.filter(row=>row.kind!=='midi'||r.local.some(item=>item.key===row.musicKey));
    await loadReceipts();
  }
  async function commit(plan,items,file=null){
    if(!plan.allowed)throw Error('cacheFull');
    const drops=new Set(plan.drop);
    const keep=items.filter(row=>!drops.has(row.hash)||row.kind==='midi');
    await updateDownloads(keep,plan.drop,file);
    saved.value=keep;
  }
  function pin(row){
    return operate('pin',async()=>{
      const k=signature(row),next=new Set(pins.value);
      if(next.has(k))next.delete(k);else next.add(k);
      pins.value=[...next];await prefs();
    });
  }
  async function receive(row){
    const already=cached.value.has(signature(row)),items=saved.value;
    const plan=reserve(items,row,quota.value*MiB,pinned.value);
    if(!plan.allowed)throw Error('cacheFull');
    let data=row.kind==='midi'?await findLocalMidi(row.musicKey):await get('profile','communityFile:'+row.hash);
    guard();
    if(!data){
      begin(row.size);
      data=await object(row.hash);
    }
    guard();
    const decoded=await inspect(row,data);
    guard();
    if(row.kind==='midi'&&!already&&!r.local.some(item=>item.key===row.musicKey)){
      await storeSong(decoded,data);await r.refresh();
    }
    const next=[{...row,at:Date.now()},...items.filter(item=>signature(item)!==signature(row))];
    await commit(plan,next,row.kind==='midi'?null:{hash:row.hash,data});
    return {decoded,data};
  }
  function install(row,use=false){
    return operate(row.hash,async()=>{
      if(use&&row.kind==='sfx'&&r.personalSfx?.hash===row.hash){
        await remove('profile','personalSfx');r.personalSfx=null;info(t('已恢复默认音色'));return;
      }
      const {decoded,data}=await receive(row);
      guard();
      if(!use){info(t('已安装到本机'));return;}
      if(row.kind==='midi'){
        await r.choose(data,{title:row.title,sequence:row.sequence});
      }else if(row.kind==='theme'){
        r.themeIncoming=decoded;r.setTab('themes');
      }else if(row.kind==='sfx'){
        await save('profile','personalSfx',row);r.personalSfx=row;info(t('已设为演奏音色'));
      }else if(row.kind==='background'){
        await r.applyLook(r.look?.theme||preset(),publicBackground({type:row.mime.startsWith('video/')?'video':'image'}),decoded,'song');
        info(t('已用于当前曲目'));
      }
    });
  }
  function check(row){
    return operate('receipt',async()=>{
      const res=await api.receipt(row.issue);
      guard();
      if(!res?.ok)throw Error(res.error||'downloadError');
      await saveStatus(row,{...row,state:res.state,at:Date.now()});await loadReceipts();
    });
  }
  function trim(all){
    return operate('trim',async()=>{
      const plan=reserve(saved.value,null,all?0:quota.value*MiB,pinned.value);
      if(all)plan.allowed=true;
      await commit(plan,saved.value);
      await prefs();info(t('缓存设置已保存'));
    });
  }
  watch(()=>r.publishForm,form=>{if(!form)r.safe(loadReceipts)();});
  return {pins,saved,cached,receipts,quota,usage,pinnedPlan,preferences,platform,repo,valid,open,
    pin,pinnedByUser,source,trim,install,check,stateOf};
}
