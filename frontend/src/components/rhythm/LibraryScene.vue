<script setup>
import { productionNames } from '../../core/rhythm/show-clock.js';
import {computed,nextTick,onBeforeUnmount,onMounted,ref,watch} from 'vue';
import {t} from '../../core/i18n.js';
import {useShelfDrag} from './useShelfDrag.js';
import {useLevelSwipe} from './useLevelSwipe.js';
import RecordPlatter from './RecordPlatter.vue';
import {recordWheel} from '../../core/rhythm/record-wheel.js';
import {label} from '../../core/rhythm/labels.js';
import {clock,LEVELS} from '../../core/rhythm/score.js';
import {LIBRARY} from '../../core/rhythm/repertoire.js';
import {levelOf} from '../../core/rhythm/difficulty.js';
import {preset} from '../../core/rhythm/theme.js';
import {albumGroups,catalogueLinks,filterSongs,highlights,libraryCover,neighbours,personalBests,
  playlistGroups,previewBands,recentSongs,sleeveCaption} from '../../core/rhythm/library.js';
import {libraryInk,sleeveColors,sleeveScene as printFor} from '../../core/rhythm/library-art.js';
import {usePlaylistStore} from '../../stores/playlist';
import {rhythm} from './useRhythm.js';
import Icon from '../Icon.vue';
import DotSprite from '../DotSprite.vue';
import RecitalSwatch from './RecitalSwatch.vue';
import LibraryCover from './LibraryCover.vue';
import LibraryStars from './LibraryStars.vue';
import LibraryNote from './LibraryNote.vue';
import LibraryPlaylistEditor from './LibraryPlaylistEditor.vue';
import RhythmDifficulty from './RhythmDifficulty.vue';
import RecitalCoin from './RecitalCoin.vue';

const props=defineProps({advanced:Boolean,importing:String,failures:Number,uploadEpoch:Number});
const emit=defineEmits(['advanced','import','gallery','play','remove','devices']);
const r=rhythm(),o=r.o,lists=usePlaylistStore();
const host=ref(null),search=ref(null),grid=ref(null),shelf=ref(null);
const page=ref('home'),playlistId=ref('all'),previous=ref(null),expanded=ref(false);
const lastGroup=ref(''),difficulty=ref(false);
const query=ref(''),order=ref('order'),playedOnly=ref(false),starsOnly=ref(false),filterOpen=ref(false);
const perPage=42,groupLimit=ref(6),pages=ref({}),editing=ref(null),pending=ref(''),busy=ref(false);
const playlistFiles=ref(null),importTo=ref(''),fileProgress=ref(''),fromPlayer=ref(null);
const now=new Date();
const turn=ref(now.getFullYear()*12+now.getMonth());
const pins=ref([]);
const picks=computed(()=>LIBRARY.map((row,i)=>({
  id:row.id,musicKey:row.key,origin:'selection',entry:row,title:row.title,artist:row.artist,album:row.album,style:[row.albumId==='album-0'?t(row.album):row.album,row.artist].filter(Boolean).join(' · ')||'MIDI',scene:printFor(row),
  count:row.count,bpm:row.bpm,length:row.length,meter:row.meter,cover:libraryCover(row.cover),i
})));
const records=computed(()=>playlistGroups(r.app.midiSongs,lists.playlists,r.local));
const players=computed(()=>{
  const out=new Map(),tags=r.app.tagsMap(),copies=records.value.copies;
  for(const [id,row] of records.value.players) {
    const details=tags[id]||{},copy=copies.get(id);
    out.set(id,{id,title:row.name,entry:row,origin:'player',artist:details.artist,style:[details.artist,details.genre].filter(Boolean).join(' · ')||'MIDI',
      album:details.album,scene:printFor(row),cover:libraryCover(details.cover),musicKey:copy?.key,count:copy?.count||row.song?.notes?.length,
      length:copy?.length||Math.round((row.meta?.dur||0)*1000)});
  }
  return out;
});
const imported=computed(()=>records.value.local.map(row=>({
  id:row.key,origin:'local',entry:row,title:row.title,style:row.recording?t('音频联动'):'MIDI',length:row.length,count:row.count,scene:printFor(row)
})));
const playerGroups=computed(()=>records.value.groups.map(group=>({
  ...group,name:group.playlist==='default'&&group.name==='默认歌单'?t('默认歌单'):group.name,
  items:group.items.map(row=>songs.value.get(row.id))
})));
const links=computed(()=>catalogueLinks(picks.value,players.value,imported.value));
const catalogue=computed(()=>picks.value.map(item=>{
  const row=links.value.aliases.get(item.id);
  return row?{...item,id:row.id,artId:item.id,cover:row.cover||item.cover,titleRaw:row.title}:item;
}));
const groups=computed(()=>{
  const free=records.value.loose.map(row=>songs.value.get(row.id));
  const result=playerGroups.value.filter(group=>group.items.length||group.playlist!=='default');
  if(free.length)result.push({id:'loose',name:t('未归类'),items:free});
  if(imported.value.length)result.push({id:'local',name:t('我的曲子'),items:imported.value.map(item=>songs.value.get(item.id))});
  for(const album of albumGroups(catalogue.value)){
    if(album.id==='selection')album.name=t('精选歌单');
    result.push(album);
  }
  return result;
});
const songs=computed(()=>{
  const out=new Map([...players.value,...imported.value.map(row=>[row.id,row])]);
  for(const item of picks.value){
    const linked=links.value.aliases.get(item.id);
    if(linked)out.set(linked.id,{...linked,titleRaw:item.title,artist:item.artist,artId:item.id,scene:item.scene});
    else out.set(item.id,item);
  }
  return out;
});
const marked=computed(()=>{
  const ids=new Set([...lists.favorites,...r.favorites.map(id=>links.value.aliases.get(id)?.id||id)]);
  for(const row of players.value.values())if(row.musicKey&&ids.has(row.musicKey))ids.add(row.id);
  return ids;
});
const favorites=computed(()=>[...new Set([...lists.favorites,...marked.value])].map(id=>songs.value.get(id)).filter(Boolean));
const shelfRows=computed(()=>[
  {id:'all',name:t('全部歌曲'),count:songs.value.size},
  {id:'favorites',name:t('我的收藏'),count:favorites.value.length,items:favorites.value},
  ...groups.value
]);
const activeGroup=computed(()=>shelfRows.value.find(x=>x.id===playlistId.value)||shelfRows.value[0]);
const track=computed(()=>{
  if(!r.music)return null;
  if(r.fixed)return {id:r.music.key,title:r.fixed.title||r.music.title,origin:'fixed',scene:printFor(r.fixed),style:r.fixed.author||t('作者谱面')};
  const selected=catalogue.value.find(item=>item.entry.id===r.official?.id);
  if(selected)return selected;
  const copy=r.local.find(x=>x.key===r.music.key);
  const match=fromPlayer.value?.key===r.music.key?fromPlayer.value.id:copy?.libraryId;
  return songs.value.get(match)||songs.value.get(r.music.key)||
    songs.value.get([...players.value.values()].find(x=>x.musicKey===r.music.key)?.id)||
    {id:r.music.key,title:r.music.title,origin:'temporary',scene:printFor(r.music),style:'MIDI'};
});
const current=computed(()=>track.value?.id||'');
const latest=computed(()=>{
  const played=recentSongs(r.records);
  for(const item of [...players.value.values(),...catalogue.value]){
    const at=Math.max(played.get(item.id)||0,played.get(item.musicKey)||0,played.get(item.entry.id)||0);
    if(at)played.set(item.id,at);
  }
  return played;
});
const gradeKey=computed(()=>o.rawNotes?'original':String(levelOf(o.level)));
const recommendations=computed(()=>pins.value.map(id=>id===current.value?track.value:songs.value.get(id)).filter(Boolean));
// Move the highlight on input. Art and metadata change together when the track is ready.
const focusPick=computed(()=>{
  const rows=recommendations.value;
  const next=pending.value?rows.findIndex(row=>row.id===pending.value):-1;
  return next>=0?next:rows.findIndex(selected);
});
function shuffle(){
  const choices=[...songs.value.values()];
  pins.value=highlights(choices,track.value,turn.value++).map(row=>row.id);
}
watch([current,()=>songs.value.size],([id,n])=>{if((id&&!pins.value.includes(id))||(!pins.value.length&&n))shuffle();},{immediate:true});
watch(()=>recommendations.value.length,n=>{if(n<3&&n<songs.value.size&&current.value)shuffle();});
const grades=computed(()=>personalBests(r.records,{musicKey:r.music?.key,official:r.official?.id,mode:o.mode,lanes:r.keys.length,
  fixed:!!r.fixed,noteMode:o.noteMode,noMiss:o.noMiss,veil:o.veil,normalize:levelOf}));

const bandRows=computed(()=>previewBands(grades.value,levelOf(o.level),o.rawNotes,
  r.fixed?Infinity:r.rewardFor(r.music?.key)));
const album=computed(()=>activeGroup.value.items||[]);
const position=computed(()=>album.value.findIndex(row=>row.id===current.value));
const railSteps=ref(null),railRemainder=ref(0);
const sliding=computed(()=>railSteps.value!==null);
const railIndex=computed(()=>{
  if(!album.value.length)return -1;
  const base=pending.value?album.value.findIndex(x=>x.id===pending.value):position.value;
  if(base<0)return position.value;
  const n=album.value.length;
  return ((base+(railSteps.value||0))%n+n)%n;
});
const railTrack=computed(()=>album.value[railIndex.value]||track.value);
const around=computed(()=>neighbours(album.value,railTrack.value));
const railEnabled=computed(()=>page.value==='album' && position.value>=0 && album.value.length>1 &&
  r.active && r.tab==='library' && !r.run && !r.result && !difficulty.value && !props.advanced &&
  !r.settingsPage && !r.pending && !props.importing && !fileProgress.value && editing.value===null);
const wheel=recordWheel({
  count:()=>album.value.length,
  spacing:()=>host.value.clientHeight*.12,
  enabled:()=>railEnabled.value,
  preview:previewTrack,
  choose:seek,
});
function previewTrack(steps,remainder){railSteps.value=steps;railRemainder.value=remainder;}
function releaseRail(){wheel.cancel();}
watch([railEnabled,playlistId,()=>album.value.length],releaseRail);
onMounted(()=>window.addEventListener('blur',releaseRail));
onBeforeUnmount(()=>{releaseRail();window.removeEventListener('blur',releaseRail);});
const canLaunch=computed(()=>!!r.chart&&!r.loading&&!r.preparing&&!busy.value&&!props.importing&&!pending.value);
const currentDisplay=computed(()=>currentVisible.value?track.value:
  page.value==='album'?album.value[0]:filtered.value.find(group=>group.items.length)?.items[0]);
const currentVisible=computed(()=>page.value==='home'||(page.value==='album'?position.value>=0:filtered.value.some(g=>g.items.some(selected))));
const realPlay=computed(()=>canLaunch.value&&currentVisible.value);
const loadedTitle=computed(()=>track.value?.title||t('选择曲目'));
const caption=computed(()=>sleeveCaption(track.value));
// Give short bilingual titles a natural break. Excessively long titles
// still use the two-line clamp, with the unabridged filename on hover.
const coverTitle=computed(()=>caption.value.title.replace(
  /^(?=.{21,}$)([\x20-\x7e]{3,28})\s+([\u3040-\u30ff\u3400-\u9fff].{1,13})$/u,'$1\n$2'));
const previewCaption=computed(()=>sleeveCaption(currentDisplay.value));
const template=computed(()=>r.look?.theme||preset());
const chosenColor=computed(()=>sleeveColors(track.value?.scene)[1]);
const sourceItems=computed(()=>{
  if(activeGroup.value.id!=='all')return [activeGroup.value];
  // Preserve membership in every user playlist. Only collapse cross-source
  // duplicates when viewing the full catalogue, not the individual sleeves.
  return groups.value.map(group=>{
    if(group.official)
      return {...group,total:group.items.length,items:group.items.filter(item=>!links.value.originals.has(item.id))};
    return group;
  });
});
const filtered=computed(()=>{
  const groups=[];
  for(const group of sourceItems.value){
    const q=query.value.trim().toLocaleLowerCase();
    const term=q&&group.name.toLocaleLowerCase().includes(q)?'':q;
    const items=filterSongs(group.items||[],{term,order:order.value,recent:playedOnly.value,starred:starsOnly.value,
      playing:latest.value,favorites:marked.value});
    if(items.length||(!term&&!playedOnly.value&&!starsOnly.value&&activeGroup.value.id==='all'&&group.playlist))
      groups.push({...group,items});
  }
  return groups;
});
const hasRows=computed(()=>page.value==='album'?album.value.length>0:filtered.value.some(group=>group.items.length));
const gridGroups=computed(()=>filtered.value.slice(0,groupLimit.value));
const filtersOn=computed(()=>!!query.value.trim()||playedOnly.value||starsOnly.value||order.value!=='order');
function pageStart(group){
  const last=Math.max(0,Math.ceil(group.items.length/perPage)-1);
  return Math.min(pages.value[group.id]||0,last)*perPage;
}
function pageRows(group){
  const start=pageStart(group);
  return group.items.slice(start,start+perPage);
}
function pageTo(group,step){
  pages.value[group.id]=Math.max(0,pageStart(group)/perPage+step);
  nextTick(()=>[...grid.value?.querySelectorAll('.lv-group')||[]].find(el=>el.dataset.group===group.id)?.scrollIntoView({block:'start'}));
}
function clearFilter(){
  query.value='';order.value='order';playedOnly.value=false;starsOnly.value=false;filterOpen.value=false;
}
watch([query,order,playedOnly,starsOnly,playlistId],()=>{
  groupLimit.value=6;pages.value={};
  if(grid.value)grid.value.scrollTop=0;
});
function selected(row){return !!row&&row.id===current.value;}
function albumFor(row){
  const includes=group=>group.items.some(item=>item.id===row?.id);
  return groups.value.find(group=>group.id===lastGroup.value&&includes(group))||groups.value.find(includes);
}
function toggleStar(){
  const row=songs.value.get(current.value)||track.value;
  if(!row)return;
  const has=marked.value.has(row.id);
  const original=links.value.originals.get(row.id)?.id;
  if(has&&original)r.favorites=r.favorites.filter(id=>id!==original);
  if(row.origin==='player'){
    lists.setFavorites([row.id],!has);
    if(has)r.favorites=r.favorites.filter(id=>id!==row.id&&id!==row.musicKey);
  }else r.favorites=has?r.favorites.filter(id=>id!==row.id):[...r.favorites,row.id];
}
let sequence=0;
async function select(row,listen=false,source=''){
  if(!row||props.importing||fileProgress.value)return;
  if(source&&source!=='favorites')lastGroup.value=source;
  const id=++sequence;
  const announce=shouldListen=>id===sequence&&shouldListen&&r.chart&&r.active&&!r.run&&r.tab==='library'&&r.audition();
  if(selected(row)){
    if(pending.value){r.cancel();pending.value='';}
    return announce(listen);
  }
  if(pending.value!==row.id)r.selectSound?.();
  pending.value=row.id;
  try{
    const music=await (row.origin==='selection'?r.song(row.entry):row.origin==='player'?r.fromPlayer(row.entry):
      row.origin==='local'?r.localSong(row.entry):null);
    if(id!==sequence||!music)return;
    fromPlayer.value=row.origin==='player'?{id:row.id,key:music.key}:null;
    await nextTick();
    await announce(listen);
  }finally{if(id===sequence)pending.value='';}
}
function home(){
  page.value='home';playlistId.value='all';previous.value=null;expanded.value=false;clearFilter();
}
function openGrid(id='all',reset=true){
  previous.value=null;
  if(reset)clearFilter();
  playlistId.value=id;page.value='grid';
  nextTick(()=>{if(grid.value)grid.value.scrollTop=0;});
}
// Match openAlbum without scanning every playlist on each preview tick.
// The aggregate "all" shelf is a count only, and never auto-selects a track.
const switchingGroups=computed(()=>new Set(shelfRows.value
  .filter(group=>group.items?.length&&!group.items.some(selected)).map(group=>group.id)));
function openAlbum(group=albumFor(track.value),row=null) {
  if(!group?.items?.length||group.id==='favorites'||group.id==='all'){
    openGrid(group?.id||'all');
    if(group?.items?.length&&!group.items.some(selected))select(group.items[0]);
    return;
  }
  previous.value=page.value==='grid'?{id:playlistId.value,top:grid.value?.scrollTop||0}:null;
  playlistId.value=group.id;page.value='album';filterOpen.value=false;
  lastGroup.value=group.id;
  const next=row||group.items.find(selected)||group.items[0];
  if(!selected(next))select(next);
}
function back(){
  if(previous.value&&page.value==='album'){
    const {id,top}=previous.value;
    openGrid(id,false);
    nextTick(()=>{if(grid.value)grid.value.scrollTop=top;});
  }else home();
}
function seek(step){
  const rows=page.value==='home'?recommendations.value:page.value==='album'?album.value:[...new Map(filtered.value.flatMap(g=>g.items).map(x=>[x.id,x])).values()];
  if(!rows.length)return;
  const index=rows.findIndex(x=>x.id===(pending.value||current.value));
  const at=index<0?(step>0?0:rows.length-1):((index+step)%rows.length+rows.length)%rows.length;
  select(rows[at]);
}
function searchGrid(){
  if(page.value!=='grid')openGrid('all',false);
  nextTick(()=>search.value?.focus());
}
watch(()=>props.uploadEpoch,()=>{
  fromPlayer.value=null;
  if(props.advanced)return;
  const group=albumFor(track.value);
  if(group)openAlbum(group);else openGrid('local');
});
watch(()=>activeGroup.value.id,id=>{if(id!==playlistId.value)openGrid();});
function saved(id){
  editing.value=null;
  const group=playerGroups.value.find(item=>item.playlist===id);
  if(group)openAlbum(group);
}
function pickFiles(id){
  importTo.value=id;playlistFiles.value.click();
}
async function addFiles(event){
  const files=[...event.target.files];event.target.value='';
  const target=importTo.value;
  if(!files.length||fileProgress.value||!target)return;
  let first='';
  try{
    for(const [i,file] of files.entries()){
      if(!r.active||r.tab!=='library'||!lists.playlists.some(p=>p.id===target))break;
      fileProgress.value=(i+1)+' / '+files.length;
      const bytes=await r.readFile(file);
      const added=await r.app.importFiles([{name:file.name,bytes}],target,{background:true});
      if(added?.length&&!first)first=added[0];
    }
  }catch(e){r.fail(e);}
  finally{fileProgress.value='';}
  if(first&&r.active&&r.tab==='library'){
    const group=playerGroups.value.find(item=>item.playlist===target);
    if(group)openAlbum(group,players.value.get(first));
  }
}
async function create(){
  if(!realPlay.value)return;
  busy.value=true;
  try{await r.draft('copy');}finally{busy.value=false;}
}
let restoreFocus;
function play(){
  if(!realPlay.value)return;
  restoreFocus=document.activeElement;
  difficulty.value=true;
}
function returnToSongs(){
  difficulty.value=false;
  nextTick(()=>{
    const target=restoreFocus!==document.body&&restoreFocus?.isConnected?restoreFocus:host.value?.querySelector('.lv-dock .play');
    target?.focus({preventScroll:true});
  });
}
watch(()=>r.libraryReset,()=>{if(difficulty.value)returnToSongs();});
const rack=useShelfDrag({host,shelf,groups:shelfRows,grid,page,selected,select,r,lists,marked,expanded});
const {floating,over,side,panning,menu,panel}=rack;
const {drag:rankDrag,arrow:rankKey,preview:rankPreview,clear:clearRank}=useLevelSwipe(r);
watch([page,difficulty],()=>{clearRank();releaseRail();});
function shortcut(event){
  if(rack.drag.active||rankDrag.active)return;
  if(sliding.value){
    if(event.code==='Escape') {if(wheel.active)releaseRail();else return;}
    event.preventDefault();event.stopImmediatePropagation();return;
  }
  if(difficulty.value||!r.active||r.tab!=='library'||r.run||r.result||r.pending||r.publishForm||r.settingsPage||props.advanced||editing.value!==null||
    event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||event.isComposing||event.defaultPrevented)return;
  if(document.querySelector('dialog[open],[aria-modal=true],.ed-modal-mask')||
    event.target.closest?.('input,textarea,select,[contenteditable=true],[role=slider],.lv-levels'))return;
  if(event.target!==document.body&&!host.value?.contains(event.target)&&!event.target.closest?.('.rh-toolbar'))return;
  let action;
  if(event.code==='Escape'){
    if(filterOpen.value)action=()=>filterOpen.value=false;
    else if(page.value!=='home')action=back;
    else if(expanded.value)action=()=>expanded.value=false;
  }else if(event.code==='KeyF')action=play;
  else if(event.code==='KeyR')action=create;
  else if(event.code==='KeyW'||event.code==='ArrowUp')action=()=>seek(-1);
  else if(event.code==='KeyS'||event.code==='ArrowDown')action=()=>seek(1);
  if(!action)return;
  event.preventDefault();event.stopImmediatePropagation();
  if(!event.repeat||event.code.startsWith('Arrow'))action();
}
const albumArt={
  '风与牧歌之城':'sky','皎月云间之梦':'harp','寂远无妄之国':'storm','佚落迁忘之岛':'sail',
  '智妙明论之林':'garden','啁哳流变之砂':'citrus','白露澈明之泉':'chapel','万流始源之海':'tide',
  '金律永谐':'feather','沉玉沐芳':'reed','炽炎交逐之原':'serpent','幽暮衬映之月':'orbit','悯宥慈怜之垠':'polar'
};
function coverFor(group){
  const cover=group.items.find(row=>row.cover);
  if(cover)return cover;
  if(group.official&&Object.hasOwn(albumArt,group.name))return {id:group.id,scene:albumArt[group.name]};
  return group.items[0];
}
// Density is computed once per song. Preview only advances the clip edge.
const density = computed(() => {
  const {notes=[],length=0}=r.music||{};
  const sums=Array(46).fill(0);
  if (length>0) for (const note of notes) {
    const i=Math.floor(note.at*sums.length/length);
    if (i>=0&&i<sums.length) sums[i]++;
  }
  const peak=Math.max(1,...sums);
  return sums.map((n,i)=>{
    const h=2+Math.round(28*Math.pow(n/peak,.74));
    return 'M'+(i*5+2)+' '+(16-h/2)+'v'+h;
  }).join('');
});
const albumPosition=computed(()=>Math.max(0,Math.min(100,(r.auditionAt||0)/Math.max(1,r.music?.length||0)*100)));
const shelfBack=ref(false),shelfMore=ref(false);
function measureShelf(){
  const el=shelf.value;
  if(!el)return;
  shelfBack.value=el.scrollLeft>3;
  shelfMore.value=el.scrollWidth-el.clientWidth-el.scrollLeft>3;
}
function turnShelf(dir){
  rack.stop();
  const el=shelf.value;
  if(!el)return;
  const gap=parseFloat(getComputedStyle(el).columnGap)||0;
  const item=el.firstElementChild?.offsetWidth||el.clientWidth*.3;
  const span=item+gap;
  const step=Math.max(1,Math.floor((el.clientWidth+gap)/span)-1);
  el.scrollBy({left:dir*span*step,behavior:o.reduceMotion||matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
let shelfObserver;
watch(shelf,(el)=>{
  shelfObserver?.disconnect();
  if(!el)return;
  if(typeof ResizeObserver!=='undefined'){
    shelfObserver=new ResizeObserver(measureShelf);
    shelfObserver.observe(el);
  }
  nextTick(measureShelf);
},{flush:'post'});
watch([expanded,()=>shelfRows.value.length],()=>nextTick(measureShelf));
onBeforeUnmount(()=>shelfObserver?.disconnect());
function slide(e){
  rack.stop();
  if(expanded.value||Math.abs(e.deltaY)<=Math.abs(e.deltaX)||e.ctrlKey)return;
  const el=shelf.value;
  if(!el||el.scrollWidth<=el.clientWidth)return;
  el.scrollLeft+=e.deltaY;
  e.preventDefault();
}
function arc(n){
  // The orbit spans 80% of the screen. Move existing covers via transforms so
  // scrolling the collection doesn't resize or repaint their canvases.
  n+=railRemainder.value;
  const y=32+n*15;
  return {'--dx':Math.pow((y-53)/18,2)*.94+'cqw','--dy':n*12+'cqh','--size':1-Math.abs(n)*.07};
}
watch([current,page,playlistId],async ([id])=>{
  if(!id)difficulty.value=false;
  if(page.value!=='grid'||!id)return;
  const index=filtered.value.findIndex(group=>group.items.some(row=>row.id===id));
  if(index<0)return;
  const group=filtered.value[index];
  const row=group.items.findIndex(x=>x.id===id);
  if(index>=groupLimit.value)groupLimit.value=index+1;
  pages.value[group.id]=Math.floor(row/perPage);
  await nextTick();
  grid.value?.querySelector('.lv-medallion.chosen')?.scrollIntoView({block:'nearest'});
});
onMounted(()=>window.addEventListener('keydown',shortcut,true));
onBeforeUnmount(()=>{++sequence;window.removeEventListener('keydown',shortcut,true);});
</script>
<template>
  <section ref="host" class="lv-host" :style="libraryInk" :aria-label="t('选曲')" :data-screen="difficulty?'difficulty':page">
    <input type="file" ref="playlistFiles" accept=".mid,.midi,.rmi,.kar" hidden multiple @change="addFiles">
    <div v-show="!difficulty" class="lv-floor" :class="[page,{quiet:o.reduceMotion||!!r.run||!!r.result,panning,carrying:floating,'preview-here':over==='preview'}]" :style="{'--print':chosenColor}">
      <svg class="lv-staff" viewBox="0 0 1440 204" preserveAspectRatio="none" aria-hidden="true">
        <g stroke="currentColor" fill="none">
          <path v-for="n in 5" :key="n" :opacity="n===3 ? .83 : .54" :stroke-width="n===3?1.6:.78"
                :d="'M-40 '+(36+n*7)+' C332 '+(223-n*7)+' 619 '+(234-n*6)+' 945 '+(85+n*3)+' S1330 '+(43+n*4)+' 1490 '+(50+n*4)"/>
        </g>
        <g v-for="x in 46" :key="x" :transform="'translate('+(x*31)+' '+(100+Math.sin(x*.153-1)*55+Math.sin(x*8.768)*15)+')'">
          <circle :r="x%5===0?2.4:.84" :opacity="x%5===0 ? .76 : .56"/>
          <path v-if="x%9===2" d="M-8 0Q-1-1 0-11Q1-1 8 0Q1 1 0 11Q-1 1-8 0"/>
        </g>
      </svg>
      <header class="lv-head">
        <button v-if="page==='home'" class="lv-welcome" :title="t('成绩与回放')" @click="r.setTab('history')">
          <span class="lv-portrait">
            <DotSprite :action="r.listening?'conduct':'wave'" :quiet="o.reduceMotion||!!r.run||!!r.result"/>
          </span>
          <span>
            <small>{{r.records.length}} {{t('次演奏')}}</small>
            <strong>{{t('我的唱片')}}</strong>
          </span>
        </button>
        <div v-else class="lv-path">
          <button @click="home" :title="t('我的唱片')" :aria-label="t('我的唱片')">
            <span class="lv-icon-disc" aria-hidden="true"></span>
            <span>{{t('我的唱片')}}</span>
          </button>
          <i>/</i>
          <strong :title="activeGroup.name">{{activeGroup.name}}</strong>
          <button v-if="page==='album'" class="lv-circle lv-translucent" :title="t('列表')" :aria-label="t('列表')" @click="openGrid(playlistId)"><Icon name="list" :size="16"/></button>
        </div>
        <div class="lv-actions">
          <button class="lv-wallet" :aria-label="t('千音币')+' · '+r.wallet.balance+' · '+t('前往兑换')" :title="t('千音币')+' · '+t('前往兑换')" @click="r.setTab('themes')">
            <RecitalCoin/>{{r.wallet.balance.toLocaleString()}}
          </button>
          <button v-if="activeGroup.playlist&&page!=='home'" class="lv-plain" :title="t('编辑歌单')" :aria-label="t('编辑歌单')" @click="editing=activeGroup.playlist"><Icon name="edit" :size="17"/><span>{{t('编辑歌单')}}</span></button>
          <button v-if="page==='home'" class="lv-plain" :title="t('新建歌单')" :aria-label="t('新建歌单')" data-library="new" @click="editing=''">
            <Icon name="plus" :size="17"/><span>{{t('新建歌单')}}</span>
          </button>
          <button class="lv-plain" :disabled="!!importing||!!fileProgress" data-library="import" :title="activeGroup.playlist?t('导入到歌单'):t('添加我的曲子')"
                  @click="activeGroup.playlist?pickFiles(activeGroup.playlist):emit('import')">
            <Icon name="import" :size="17"/><b>{{importing||fileProgress||(activeGroup.playlist?t('导入到歌单'):t('导入 MIDI'))}}</b>
          </button>
          <button v-if="failures" class="lv-plain" @click="emit('advanced')"><Icon name="warn" :size="14"/>{{t('导入失败')}} · {{failures}}</button>
          <label v-if="page==='grid'" class="lv-search">
            <Icon name="search" :size="15"/><input ref="search" type="search" v-model="query" :placeholder="t('搜索曲名或作者')" :aria-label="t('搜索')">
          </label>
          <button v-else class="lv-circle" data-library="search" :aria-label="t('搜索')" :title="t('搜索')" @click="searchGrid"><Icon name="search" :size="18"/></button>
          <button v-if="page!=='home'" class="lv-circle lv-back" data-library="back" :aria-label="t('返回')" :title="t('返回')+' · Esc'" @click="back"><Icon name="undo" :size="19"/></button>
        </div>
      </header>
      <div v-if="page==='home'" class="lv-home" :class="{expanded}">
        <div class="lv-top" v-if="!expanded">
          <aside class="lv-feature">
            <button class="lv-community" @click="r.communityMusic='';r.setTab('community')">
              <span class="lv-tiny-vinyl" aria-hidden="true"></span>
              <svg viewBox="0 0 530 92" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                <g fill="none" stroke="currentColor" stroke-linecap="round">
                  <path v-for="i in 6" :key="i" opacity=".83" :stroke-width="i===5 ? 2.2 : 1"
                    :d="'M-10 '+(80+3*i)+'Q92 '+(41+i*4)+' 166 '+(68+i*4)+'T323 '+(41+3*i)+'T532 '+(14+5*i)"/>
                  <path class="lv-trace" stroke="var(--lib-cream)" stroke-width="2.5"
                    d="M-10 89Q92 53 166 80T323 50T532 29" stroke-dasharray="45 580"/>
                </g>
                <g fill="var(--lib-honey)" transform="translate(330 27) rotate(-8)">
                  <path d="M0 16V-9L26-15V10C26 17 13 19 13 13C13 10 17 7 23 8V-6L3-2V17C2 24-11 24-11 19C-11 16-6 13 0 14Z"/>
                </g>
                <path fill="var(--lib-cream)" d="M302 17q1 10 10 10-9 0-10 10-1-10-10-10 9 0 10-10M365 7q1 6 6 6-5 0-6 6-1-6-6-6 5 0 6-6"/>
              </svg>
              <strong>{{t('前往曲谱交流')}}</strong>
              <i><Icon name="forward" :size="18"/></i>
            </button>
            <div class="lv-section-title">
              <h3>{{recommendations.length?t('月度精选'):t('我的唱片')}}</h3>
              <button v-if="recommendations.length" :title="t('换一组')" :aria-label="t('换一组')" :disabled="songs.size<4" @click="shuffle"><Icon name="refresh" :size="17"/></button>
            </div>
            <div v-if="!recommendations.length" class="lv-waiting">
              <DotSprite action="waiting" :quiet="o.reduceMotion"/>
              <strong>{{t('这个歌单还没有可演奏的 MIDI')}}</strong>
              <button class="lv-cream" @click="editing=''"><Icon name="plus" :size="16"/>{{t('新建歌单')}}</button>
            </div>
            <div v-else class="lv-picks" :class="{marked:focusPick>=0}" :style="{'--pick':Math.max(0,focusPick)}">
              <div v-for="(item,pos) in recommendations" :key="item.id" class="lv-pick" :style="{'--order':pos}" :class="{chosen:pos===focusPick}">
                <button data-no-sfx class="lv-pick-main" :title="item.title" :aria-pressed="selected(item)" @click="select(item)">
                  <span class="lv-seal">
                    <LibraryCover :item="item" small/>
                  </span>
                  <span class="lv-pick-caption">
                    <b>{{sleeveCaption(item).title}}</b>
                    <span><em>6K</em>
                      <small>{{o.rawNotes?t('原样演奏'):label(String(levelOf(o.level)))}}</small>
                      <LibraryStars v-if="!o.rawNotes" :count="levelOf(o.level)"/>
                    </span>
                  </span>
                </button>
                <button :data-no-sfx="selected(item)?null:''" class="lv-circle lv-preview" :aria-label="(selected(item)&&r.listening?t('停止试听'):t('试听'))+' · '+item.title"
                        :title="selected(item)&&r.listening?t('停止试听'):t('试听')" :disabled="!!pending||r.loading||r.preparing" @click="select(item,true)">
                  <Icon :name="selected(item)&&r.listening?'stop':'play'" :size="15"/>
                </button>
              </div>
            </div>
          </aside>
          <button class="lv-hero" :class="{listening:r.listening,long:Array.from(caption.title).length>14}" v-if="track" :title="loadedTitle" @click="openAlbum()">
            <Transition name="lv-art">
              <span class="lv-artwork" :key="track.id"><LibraryCover :item="track" wide/></span>
            </Transition>
            <span class="lv-cut" aria-hidden="true">
              <i v-for="n in 5" :key="n" :style="{'--i':n}"></i>
            </span>
            <span class="lv-density" aria-hidden="true">
              <svg viewBox="0 0 230 32">
                <path :d="density"/>
                <path v-if="r.listening" :d="density" class="lv-elapsed" :style="{clipPath:'inset(0 '+(100-albumPosition)+'% 0 0)'}"/>
              </svg>
            </span>
            <span class="lv-caption" :key="track.id">
              <strong>{{coverTitle}}</strong>
              <span><b v-if="r.music.recording" data-linked-game>{{t('音频联动')}}</b><b v-else-if="caption.credit">{{caption.credit}}</b><time>{{clock(r.music.length)}} · {{Math.round(r.music.bpm)}} BPM</time></span>
            </span>
            <i v-if="r.listening" class="lv-progress" :style="{width:(albumPosition)+'%'}"></i>
          </button>
          <button v-else-if="recommendations.length" class="lv-hero lv-reload" data-no-sfx @click="select(recommendations[0])">
            <LibraryCover :item="recommendations[0]" wide/>
            <span class="lv-caption"><strong>{{sleeveCaption(recommendations[0]).title}}</strong><span>{{t('选择曲目')}}</span></span>
          </button>
          <button v-else class="lv-hero lv-reload" @click="emit('import')">
            <LibraryCover :item="{id:'first-song',scene:'harp'}" wide/>
            <span class="lv-caption"><strong><Icon name="import" :size="20"/> {{t('导入一个 MIDI 开始演奏')}}</strong></span>
          </button>
        </div>
        <div class="lv-section-title lv-shelf-label">
          <h3>{{t('歌单列表')}}</h3>
          <div class="lv-shelf-steps">
            <template v-if="!expanded&&(shelfBack||shelfMore)">
              <button type="button" :disabled="!shelfBack" @click="turnShelf(-1)" :aria-label="t('上一组歌单')" :title="t('上一组歌单')"><Icon name="forward" :size="13" style="transform:rotate(180deg)"/></button>
              <button type="button" :disabled="!shelfMore" @click="turnShelf(1)" :aria-label="t('下一组歌单')" :title="t('下一组歌单')"><Icon name="forward" :size="13"/></button>
            </template>
            <button data-library="expand" :aria-expanded="expanded" @click="expanded=!expanded">
              {{expanded?t('收起'):t('展开')}} <Icon name="chevron" :size="15"/>
            </button>
          </div>
        </div>
        <div ref="shelf" class="lv-shelf" @pointerdown="rack.drag.down" @wheel="slide" @scroll.passive="measureShelf">
          <div v-for="(group,pos) in shelfRows" :key="group.id" class="lv-cell" :data-group="group.id"
               :class="{legal:floating&&(floating.kind==='disc'?rack.canAdd(floating.row,group):group.playlist&&group!==floating.group),
                        targeted:over===group.id, [side]:side&&over===group.id, pulling:floating?.group===group}">
          <button class="lv-sleeve" @contextmenu.prevent="rack.show($event,group)" @keydown.alt.left.prevent="rack.step(group,-1)"
                  @keydown.alt.right.prevent="rack.step(group,1)" :style="{'--order':Math.min(pos,7)}" :data-group="group.id" :data-playlist="group.playlist" :data-no-sfx="switchingGroups.has(group.id)?'':null"
                  :title="group.name+' · '+(group.count??group.items.length)" @click="openAlbum(group)">
            <span class="lv-jacket">
              <span class="lv-sleeve-vinyl"></span>
              <span v-if="group.items?.length" data-disc :title="t('拖出唱片')+' · '+rack.rowOf(group).title"></span>
              <span class="lv-sleeve-face" :class="{special:group.id==='all'||group.id==='favorites',favorite:group.id==='favorites'}">
                <svg v-if="group.id==='all'" viewBox="0 0 30 30" aria-hidden="true">
                  <path d="M1 1H13V13H1ZM17 1H29V13H17ZM1 17H13V29H1ZM17 17H29V29H17Z" stroke="currentColor" stroke-width="2" fill="none"/>
                  <path d="M1 1H13V13H1ZM17 17H29V29H17Z" fill="currentColor"/>
                </svg>
                <svg v-else-if="group.id==='favorites'" viewBox="0 0 30 30" aria-hidden="true">
                  <path d="M15 1L19 10L29 11L22 18L23 28L15 23L6 28L8 18L1 11L11 10Z" fill="currentColor"/>
                </svg>
                <template v-else-if="group.items.length">
                  <LibraryCover :item="coverFor(group)" small/>
                </template>
                <Icon v-else name="music" :size="29"/>
              </span>
              <b>{{group.count??group.items.length}}</b>
            </span>
            <strong :data-spine="!rack.fixed(group)?'':null" :title="!rack.fixed(group)?t('拖动排序'):group.name">{{group.name}}</strong>
          </button>
          <button v-if="group.playlist||group.items?.length" class="lv-eject" :aria-label="t('唱片操作')+' · '+group.name"
                  :title="t('唱片操作')" @click="rack.show($event,group)"><span aria-hidden="true">•••</span></button>
          </div>
          <button class="lv-sleeve lv-add" @click="editing=''">
            <span class="lv-jacket"><span class="lv-sleeve-face"><Icon name="plus" :size="25"/></span></span><strong>{{t('新建歌单')}}</strong>
          </button>
        </div>
      </div>
      <main v-else class="lv-browse" :class="{empty:!hasRows,sliding,'rail-enabled':railEnabled}"
            @pointerdown="wheel.down" @wheel="wheel.wheel">
        <div v-if="page==='grid'" ref="grid" class="lv-grid" @pointerdown="rack.drag.down">
          <article v-for="group in gridGroups" :key="group.id" class="lv-group" :data-group="group.id" :class="{targeted:over===group.id,legal:floating&&rack.canAdd(floating.row,group)}">
            <div class="lv-group-head">
              <button :title="group.name" :data-no-sfx="group.items?.length&&!group.items.some(selected)?'':null" @click="openAlbum(group)">
                <strong>{{group.name}}</strong><span>{{filtersOn?group.items.length:group.total??group.items.length}}</span>
                <Icon name="forward" v-if="group.id!=='favorites'" :size="15"/>
              </button>
              <button v-if="group.playlist" :aria-label="t('编辑歌单')+' · '+group.name" @click="editing=group.playlist"><Icon name="edit" :size="16"/></button>
            </div>
            <div class="lv-medallions" v-if="group.items.length">
              <button v-for="row in pageRows(group)" :key="row.id" class="lv-medallion" :title="row.title" :aria-pressed="selected(row)"
                      :class="{chosen:selected(row)}" :data-song="row.id" @contextmenu.prevent="rack.show($event,group,row)"
                      @keydown.shift.f10.prevent.stop="rack.show($event,group,row)" @keydown.context-menu.prevent.stop="rack.show($event,group,row)"
                      data-no-sfx @click="select(row,false,group.id)" @dblclick="openAlbum(group,row)">
                <span class="lv-seal">
                  <LibraryCover :item="row" small/>
                  <i v-if="latest.has(row.id)"><Icon name="check" :size="12"/></i>
                </span>
                <b>{{sleeveCaption(row).title}}</b>
                <small v-if="row.artist">{{row.artist}}</small>
              </button>
            </div>
            <button v-else class="lv-faint" @click="editing=group.playlist">{{t('歌单中还没有 MIDI，点击添加。')}}</button>
            <div v-if="group.items.length>perPage" class="lv-pages">
              <button class="lv-more" :disabled="!pageStart(group)" @click="pageTo(group,-1)">{{t('上一页')}}</button>
              <span>{{1+pageStart(group)/perPage}} / {{Math.ceil(group.items.length/perPage)}}</span>
              <button class="lv-more" :disabled="pageStart(group)+perPage>=group.items.length" @click="pageTo(group,1)">{{t('下一页')}}</button>
            </div>
          </article>
          <button v-if="groupLimit<filtered.length" class="lv-more" @click="groupLimit+=6">{{t('显示更多')}} · {{filtered.length-groupLimit}}</button>
          <div class="lv-no-songs" v-if="!gridGroups.length">
            <DotSprite action="waiting" :quiet="o.reduceMotion"/>
            <strong>{{filtersOn?t('没有匹配的曲目'):playlistId==='favorites'?t('点亮曲目旁的星标加入收藏'):t('这个歌单还没有可演奏的 MIDI')}}</strong>
            <button v-if="filtersOn" class="lv-cream" @click="clearFilter">{{t('清除筛选')}}</button>
            <button v-else-if="activeGroup.playlist" class="lv-cream" @click="editing=activeGroup.playlist">{{t('添加曲目')}}</button>
            <button v-else-if="playlistId==='local'||!songs.size" class="lv-cream" @click="emit('import')">{{t('添加我的曲子')}}</button>
            <button v-else class="lv-cream" @click="openGrid()">{{t('全部歌曲')}}</button>
          </div>
        </div>
        <template v-else>
          <div class="lv-wrap-disc" aria-hidden="true"><div class="lv-disc"></div></div>
          <RecordPlatter v-if="track && railTrack" :item="railTrack" :source="track.id" :length="r.music.length"
                         :position="railIndex" :count="album.length" :quiet="o.reduceMotion" :enabled="canLaunch"
                         :can-turn="railEnabled" @select="seek" @preview="previewTrack"/>
          <div v-if="railEnabled" class="lv-drag-strip" aria-hidden="true"></div>
          <div class="lv-arc">
            <button v-for="link in around" :key="link.item.id" class="lv-seal lv-orbit" data-no-sfx :title="link.item.title" :aria-label="link.item.title" :style="arc(link.offset)" @click="select(link.item)">
              <LibraryCover :item="link.item" small/>
              <i v-if="latest.has(link.item.id)"><Icon name="check" :size="12"/></i>
            </button>
          </div>
          <div class="lv-cursor" v-if="track">
            <div class="lv-keys">
              <button :disabled="album.length<2" :title="t('上一首')" :aria-label="t('上一首')" data-no-sfx @click="seek(-1)"><kbd>W</kbd></button>
              <button :disabled="album.length<2" :title="t('下一首')" :aria-label="t('下一首')" data-no-sfx @click="seek(1)"><kbd>S</kbd></button>
            </div>
            <button class="lv-now" :title="railEnabled ? t('上下拖动或滚轮选曲，点击打开列表') : loadedTitle"
                    :aria-busy="!!pending" @click="openGrid(playlistId)">
              <span class="lv-seal" :key="railTrack.id"><LibraryCover :item="railTrack" small/><em v-if="railIndex>=0">{{railIndex+1}} / {{album.length}}</em></span>
              <span class="lv-now-copy" :key="'copy-'+railTrack.id">
                <strong>{{sleeveCaption(railTrack).title}}</strong>
                <span v-if="sliding">{{t('松开选曲')}} · Esc {{t('取消')}}</span>
                <span v-else-if="pending">{{t('加载中…')}}</span>
                <span v-else>{{t('乐曲时长')}} {{clock(r.music.length)}}　 {{Math.round(r.music.bpm)}} BPM</span>
              </span>
              <Icon name="list" :size="20"/>
            </button>
          </div>
        </template>
        <aside v-if="currentDisplay&&hasRows" class="lv-detail">
          <button v-if="page==='grid'" class="lv-print" :data-no-sfx="currentVisible?null:''" :title="currentDisplay.title"
                  @click="currentVisible?openAlbum(albumFor(track),track):select(currentDisplay)">
            <Transition name="lv-art">
              <span class="lv-artwork" :key="currentDisplay.id"><LibraryCover :item="currentDisplay"/></span>
            </Transition>
            <strong :key="currentDisplay.id">{{previewCaption.title}}</strong>
            <span v-if="currentVisible">{{clock(r.music.length)}} · {{Math.round(r.music.bpm)}} BPM</span>
            <span v-else>{{previewCaption.credit}}</span>
          </button>
          <div class="lv-grade-list" v-if="currentVisible">
            <div class="lv-grade-h" v-if="o.rawNotes||o.adaptive">
              <strong>{{o.rawNotes?t('原样演奏'):t('动态难度')}}</strong>
              <button v-if="o.rawNotes" class="lv-unlock" @click="o.rawNotes=false">{{t('调整难度')}}</button>
            </div>
            <div class="lv-levels" @pointerdown="rankDrag.down" @keydown="rankKey" :aria-label="t('难度')" role="group">
              <div v-for="row in bandRows" :key="row.index" class="lv-band" :class="{active:row.active,aimed:rankPreview===row.level}" :data-rank="row.level" :data-band="row.index" :style="{'--band':row.index}">
                <button class="lv-badge" :aria-label="t(row.title)+' · '+t(row.caption)"
                        :title="t(row.title)+' · '+t(row.caption)" :disabled="r.loading||o.rawNotes"
                        @click="o.level=String(row.level)">
                  <LibraryNote :index="row.index"/>
                  <span>
                    <b :data-rating="row.rating">{{t(row.rating>=0?row.caption:row.title)}}</b>
                    <LibraryStars :count="row.level"/>
                  </span>
                </button>
                <div class="lv-band-choice">
                  <button v-for="level in LEVELS.slice(row.min-1,row.max)" :key="level" :aria-pressed="!o.rawNotes&&row.active&&row.level===+level"
                          :class="{aimed:rankPreview===+level,chosen:!o.rawNotes&&row.active&&row.level===+level,recorded:grades.has(level)}"
                          :data-level="level" @click="o.level=level" :disabled="r.loading||o.rawNotes"
                          :title="label(level)+(grades.has(level)?' · '+t('最佳准确率')+' '+grades.get(level).accuracy.toFixed(1)+'%':'')">
                    {{level}}
                  </button>
                </div>
                <span v-if="row.index<3&&!r.fixed" class="lv-bonus"
                      :title="t('完成率达到 50% 可领取该档及未领的低档奖励。')">
                  <RecitalCoin/><b v-if="row.reward">{{row.reward}}</b>
                  <Icon v-else name="check" :size="13"/>
                </span>
              </div>
            </div>
            <div class="lv-grade-stats">
              <span v-if="r.chart">{{r.stats.total.toLocaleString()}} {{t('个动作')}} · {{t('最密一秒')}} {{r.stats.peak}}</span>
              <span v-else>{{r.preparing?t('生成谱面'):t('暂无评级')}}</span>
              <span v-if="!o.adaptive" class="lv-best" :title="t('最佳准确率')">
                {{grades.has(gradeKey)?t('最佳准确率')+' '+grades.get(gradeKey).accuracy.toFixed(1)+'%':t('暂无评级')}}
              </span>
            </div>
          </div>
          <button v-else class="lv-cream" data-no-sfx @click="select(currentDisplay)">{{t('选择曲目')}}</button>
        </aside>
      </main>
      <footer class="lv-dock" :class="{'rh-launch':!advanced&&!difficulty}">
        <button v-if="page==='grid'" class="lv-circle lv-filter" :aria-pressed="filterOpen||filtersOn" :title="t('筛选歌曲')" :aria-label="t('筛选歌曲')" @click="filterOpen=!filterOpen">
          <Icon name="filter" :size="17"/>
        </button>
        <button class="lv-dock-open" data-library="advanced" :title="t('演奏与练习')" :aria-label="t('演奏与练习')" @click="emit('advanced')">
          <Icon name="sliders" :size="17"/><span>{{label(o.mode)}} · {{o.rawNotes?t('原样演奏'):label(String(levelOf(o.level)))}}</span>
        </button>
        <button v-if="track" :class="{'rc-current':!advanced}" class="lv-current" :title="t('切换谱面主题')+' · '+t(template.name)"
                :aria-label="t('切换谱面主题')+' · '+t(template.name)" @click="emit('gallery')">
          <RecitalSwatch :theme="template"/><span>{{t(template.name)}}</span>
        </button>
        <label class="lv-production" :title="t('舞台演出')">
          <Icon name="viz" :size="16"/>
          <span>{{productionNames(t)[r.feel.production]}}</span>
          <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
          <select data-production v-model="r.feel.production" :aria-label="t('舞台演出')">
            <option v-for="(name,id) in productionNames(t)" :value="id" :key="id">{{name}}</option>
          </select>
        </label>
        <div class="lv-rest"></div>
        <button v-if="page==='grid'&&currentVisible" class="lv-circle lv-audition" :disabled="!canLaunch" :aria-label="r.listening?t('停止试听'):t('试听')" :title="r.listening?t('停止试听'):t('试听')" @click="r.audition()">
          <Icon :name="r.listening?'stop':'play'" :size="17"/>
        </button>
        <button v-if="track?.origin==='local'&&page!=='home'" class="lv-circle lv-delete" :aria-label="t('移除曲目')" :title="t('移除曲目')" @click="emit('remove',track.entry)"><Icon name="trash" :size="16"/></button>
        <button class="lv-dock-open lv-demo" :disabled="!realPlay" :title="t('演示')" :aria-label="t('演示')" @click="r.launch({preview:true,options:{auto:true,loop:false}})">
          <Icon name="eye" :size="16"/><span>{{t('演示')}}</span>
        </button>
        <button class="lv-circle lv-star" v-if="track" :aria-pressed="marked.has(current)" :disabled="!currentVisible"
                :title="marked.has(current)?t('取消收藏'):t('收藏')" :aria-label="marked.has(current)?t('取消收藏'):t('收藏')" @click="toggleStar">
          <svg viewBox="0 0 30 30" aria-hidden="true">
            <path d="M15 1L19 10L29 11L22 18L23 28L15 23L6 28L8 18L1 11L11 10Z" fill="currentColor"/>
          </svg>
        </button>
        <button class="lv-cream lv-create" :disabled="!realPlay" :title="t('创作曲谱')+' · R'" @click="create">
          <i><Icon name="score" :size="20"/><kbd>R</kbd></i>{{t('创作曲谱')}}
        </button>
        <button v-if="!r.chart&&!r.loading&&!r.preparing&&r.music" class="lv-cream" @click="r.build()">
          <i><Icon name="refresh" :size="17"/></i>{{t('重新生成谱面')}}
        </button>
        <button v-else class="lv-cream play" :disabled="difficulty||!realPlay" :title="t('前往演奏')+' · F'" @click="play">
          <i><Icon name="play" :size="17"/><kbd>F</kbd></i>{{t('前往演奏')}}
        </button>
        <div v-if="filterOpen&&page==='grid'" class="lv-filters">
          <strong>{{t('筛选歌曲')}}</strong>
          <button :aria-label="t('关闭')" @click="filterOpen=false"><Icon name="close" :size="15"/></button>
          <select v-model="order" :aria-label="t('排序')">
            <option value="order">{{t('歌单顺序')}}</option>
            <option value="recent">{{t('最近演奏')}}</option>
            <option value="name">{{t('曲名')}}</option>
            <option value="length">{{t('乐曲时长')}}</option>
            <option value="size">{{t('音符数')}}</option>
          </select>
          <label class="rh-check"><input v-model="playedOnly" type="checkbox">{{t('演奏过的曲目')}}</label>
          <label class="rh-check"><input v-model="starsOnly" type="checkbox">{{t('仅收藏')}}</label>
          <button @click="clearFilter">{{t('清除筛选')}}</button>
        </div>
      </footer>
      <div v-if="floating" :style="floating.style" class="lv-carried" :class="{square:floating.kind==='playlist',invalid:!floating.valid}" aria-hidden="true">
        <LibraryCover v-if="floating.row" :item="floating.row" small/>
        <Icon v-else name="music" :size="20"/>
      </div>
      <strong v-if="floating" role="status" class="lv-drop-tip" :class="{valid:floating.valid}">{{floating.hint}}</strong>
      <dialog v-if="menu" ref="panel" class="lv-eject-menu" :aria-label="t('唱片操作')" @cancel.prevent="rack.close()" @click.self="rack.close()">
        <div>
          <header><strong>{{menu.row?.title||menu.group.name}}</strong>
            <button :aria-label="t('关闭')" @click="rack.close()"><Icon name="close" :size="16"/></button>
          </header>
          <button v-if="menu.row" :disabled="r.loading||r.preparing" @click="rack.audition(menu.row);rack.close()">
            <Icon name="play" :size="15"/>{{t('试听')}}
          </button>
          <div v-if="!rack.fixed(menu.group)" class="lv-eject-ways">
            <button :disabled="rack.custom.value[0]?.id===menu.group.id" @click="rack.step(menu.group,-1);rack.close()">{{t('向左移动')}}</button>
            <button :disabled="rack.custom.value.at(-1)?.id===menu.group.id" @click="rack.step(menu.group,1);rack.close()">{{t('向右移动')}}</button>
          </div>
          <button v-if="menu.group.playlist" @click="editing=menu.group.playlist;rack.close()">{{t('编辑歌单')}}</button>
          <template v-if="menu.row">
            <small>{{t('添加到歌单')}}</small>
            <button v-for="g in shelfRows.filter(g=>g.id==='favorites'||g.playlist&&menu.row.origin==='player')" :key="g.id"
                    :disabled="!rack.canAdd(menu.row,g)" @click="rack.add(menu.row,g);rack.close()">
              <Icon :name="rack.canAdd(menu.row,g)?'plus':'check'" :size="15"/>{{g.name}}
            </button>
          </template>
        </div>
      </dialog>
    </div>
    <RhythmDifficulty v-if="difficulty&&track" :track="track" :grades="grades" :advanced="advanced"
      @back="returnToSongs" @play="emit('play')" @advanced="emit('advanced')" @devices="emit('devices')"/>
    <LibraryPlaylistEditor v-if="editing!==null&&r.active" :playlist="editing" :items="[...players.values()]" :current="track" @close="editing=null" @save="saved"/>
  </section>
</template>

<style scoped>
.lv-host{--corner-shape:round;position:relative;container:vinyl / size;height:100%;min-height:375px;isolation:isolate;color:var(--ink);line-height:1.35;font-weight:540;}
.lv-floor{
  --ui:clamp(12px,min(1.16cqw,2.25cqh),21px);--small:clamp(11px,min(1cqw,2cqh),17px);
  --title:clamp(15px,min(1.5cqw,3.1cqh),29px);
  --space:clamp(16px,2.5cqw,80px);--disc:clamp(31px,min(3.35cqw,6.15cqh),66px);
  --frost:var(--hall-edge);
  --shade:color-mix(in srgb,var(--lib-grain) 17%,transparent);
  --shadow:var(--hall-depth);
  --selected:var(--hall-wash);
  width:100%;height:100%;position:relative;display:grid;isolation:isolate;
  grid-template-rows:clamp(53px,10.5cqh,128px) minmax(0,1fr) clamp(56px,11.2cqh,132px);
  padding:0 var(--space);font-size:var(--ui);overflow:hidden;
  background:transparent;
}
.lv-staff{position:absolute;inset:auto 0 0;width:100%;height:24%;color:var(--accent);fill:currentColor;opacity:.085;pointer-events:none;z-index:-2;}
.album .lv-staff{z-index:-1;}
.lv-floor :where(span,b,strong,em,i,h3,small){color:inherit;min-width:0;font-style:normal;}
.lv-floor :where(b,strong,h3){font-weight:680;}
.lv-floor button{
  position:relative;margin:0;padding:0;min-width:0;min-height:0;border:0;background:none;border-radius:0;
  text-align:inherit;color:inherit;font-size:inherit;line-height:inherit;display:inline-flex;align-items:center;justify-content:center;
  transition:color var(--dur-1),filter var(--dur-1),background-color var(--dur-1),box-shadow var(--dur-1),transform var(--dur-1);
}
.lv-floor button:not(:disabled):hover{filter:brightness(1.12);}
.lv-floor svg{flex:none;}
.lv-floor button.lv-circle{
  width:var(--disc);height:var(--disc);border-radius:50%;background:var(--surface);color:var(--ink);
  border:1px solid var(--hall-edge);box-shadow:var(--shadow);flex:none;
}
.lv-floor button.lv-circle:hover{box-shadow:0 0 0 3px var(--frost);}
.lv-floor .lv-head{display:flex;min-width:0;align-items:center;gap:var(--sp-4);z-index:2;}
.lv-head .lv-welcome{display:flex;gap:var(--sp-3);flex:none;line-height:1.12;}
.lv-welcome>span:last-child{text-align:start;display:grid;gap:var(--sp-1);}
.lv-welcome small{font-size:var(--small);color:color-mix(in srgb,var(--ink) 80%,transparent);line-height:1;}
.lv-welcome strong{font-size:var(--title);letter-spacing:.055em;}
.lv-portrait{
  --dot-size:clamp(34px,6.9cqh,76px);
  position:relative;width:var(--dot-size);height:var(--dot-size);display:grid;place-content:center;flex:none;
  background:radial-gradient(circle at 50% 100%,var(--lib-surf),var(--lib-steel));border-radius:50%;
  outline:2px solid var(--lib-parchment);box-shadow:0 0 0 4px var(--shade);
}
.lv-portrait::after{
  content:'';position:absolute;left:77%;bottom:-4%;width:27%;aspect-ratio:1;transform:rotate(11deg);
  background:var(--lib-lemon);clip-path:polygon(50% 0,65% 34%,100% 50%,65% 66%,50% 100%,35% 66%,0 50%,35% 34%);
}
.lv-portrait .dot-sprite{transform:scale(1.19) translateY(-2%);}
.lv-actions{margin-inline-start:auto;display:flex;align-items:center;gap:var(--sp-3);flex:none;}
.lv-actions button.lv-wallet{
  gap:var(--sp-2);flex:none;min-width:3.8em;padding:.2em .83em .2em .38em;border-radius:var(--r-sm);
  background:var(--hall-glass);border:1px solid var(--frost);font-size:var(--title);font-variant-numeric:tabular-nums;font-weight:680;
}
.lv-actions .lv-wallet svg{width:1.18em;height:1.18em;}
.lv-actions .lv-plain{gap:var(--sp-2);padding:6px 8px;white-space:nowrap;border-radius:var(--r-sm);}
.album .lv-actions .lv-plain{background:var(--hall-glass);border:1px solid var(--hall-edge);}
.lv-actions .lv-plain:not(:disabled):hover{background:var(--surface);}
.lv-head .lv-path,.lv-head .lv-path button{display:flex;gap:var(--sp-3);align-items:center;}
.lv-head .lv-path{min-width:0;font-size:var(--title);}
.lv-path>button{flex:none;}
.lv-path strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.lv-icon-disc{position:relative;display:block;width:var(--disc);height:var(--disc);flex:none;border-radius:50%;
  background:radial-gradient(circle,var(--lib-ink) 9%,var(--lib-cream) 10% 24%,var(--lib-charcoal) 25% 28%,var(--lib-cream) 29% 32%,var(--lib-cream) 33%);
}
.lv-icon-disc::after{
  content:'';position:absolute;inset:46% -4% -3% 47%;border:2px solid var(--lib-ink);border-radius:var(--r-sm);
  background:linear-gradient(90deg,transparent 41%,var(--lib-ink) 42% 56%,transparent 57%),
    linear-gradient(transparent 41%,var(--lib-ink) 42% 56%,transparent 57%),var(--lib-cream);
}
.lv-head button.lv-translucent{background:var(--hall-glass);color:var(--ink);border:1px solid var(--frost);}
.lv-head .lv-back{outline:3px solid var(--frost);}
.lv-actions label.lv-search{
  display:flex;gap:var(--sp-1);align-items:center;width:clamp(130px,16cqw,288px);border-radius:var(--r-sm);
  background:var(--surface);color:var(--ink);padding-inline:10px 3px;
}
.lv-actions .lv-search input{min-width:0;background:transparent;border:0;font-size:var(--ui);color:var(--ink);width:100%;min-height:var(--disc);}
.lv-search input::placeholder{color:color-mix(in srgb,var(--ink) 80%,transparent);}
.lv-search:focus-within{outline:2px solid var(--accent);}
.lv-search input:focus-visible{outline:0;}
.lv-home{
  min-width:0;min-height:0;display:grid;grid-template-rows:minmax(0,1fr) clamp(36px,7.65cqh,100px) clamp(106px,26.8cqh,334px);
}
.lv-home.expanded{grid-template-rows:clamp(36px,7.65cqh,100px) minmax(0,1fr);}
.lv-top{min-height:0;display:grid;grid-template-columns:minmax(0,.77fr) minmax(0,1fr);gap:calc(var(--sp-2) + 2.12cqw);}
.lv-feature{min-width:0;min-height:0;display:grid;grid-template-rows:25% 15% minmax(0,1fr);}
.lv-feature .lv-community{
  display:flex;justify-content:space-between;background:linear-gradient(106deg,color-mix(in srgb,var(--lib-grain) 70%,var(--accent)),var(--accent) 53%,var(--hall-wash) 57%,var(--surface));
  overflow:hidden;isolation:isolate;padding:0 3%;border-radius:var(--r-sm);box-shadow:var(--shadow);
}
.lv-community .lv-tiny-vinyl,.lv-sleeve-vinyl,.lv-disc{
  position:absolute;aspect-ratio:1;border-radius:50%;
  background:repeating-radial-gradient(transparent 0 1px,color-mix(in srgb,var(--lib-groove) 44%,transparent) 1.5px,transparent 2.7px),
    conic-gradient(from 32deg,var(--lib-grain),var(--lib-record),var(--lib-groove),var(--lib-record),var(--lib-grain),var(--lib-groove),var(--lib-record),var(--lib-grain));
}
.lv-community .lv-tiny-vinyl{width:43%;top:-38%;left:14%;z-index:-1;box-shadow:var(--shadow);}
.lv-tiny-vinyl::before{content:'';position:absolute;inset:28%;border-radius:50%;background:var(--lib-clay);border:2px solid var(--lib-tobacco);}
.lv-community>svg{position:absolute;inset:0;width:100%;height:100%;color:color-mix(in srgb,var(--accent2) 62%,var(--rh-white));z-index:-1;}
.lv-community>strong{color:var(--rh-white);align-self:flex-start;margin-top:.85cqh;letter-spacing:.04em;font-size:clamp(16px,1.62cqw,33px);text-shadow:0 2px 7px var(--lib-ink);}
.lv-community>i{border:2px solid var(--hall-edge);background:var(--surface);color:var(--hall-link);width:var(--disc);height:var(--disc);border-radius:50%;display:grid;place-content:center;}
.lv-section-title{display:flex;justify-content:space-between;align-items:center;}
.lv-section-title h3{padding-inline-start:10px;border-inline-start:3px solid var(--accent);font-size:var(--ui);letter-spacing:.05em;line-height:1.04;}
.lv-section-title button{padding:5px 10px;gap:var(--sp-2);font-weight:600;font-size:var(--small);border-radius:var(--r-pill);}
.lv-section-title button:hover{background:var(--frost);}
.lv-section-title button[aria-expanded=false] svg{transform:rotate(180deg);}
.lv-picks{
  display:grid;grid-template-rows:repeat(3,minmax(0,1fr));gap:var(--sp-1);min-height:0;position:relative;isolation:isolate;
}
.lv-picks::before{
  content:'';position:absolute;pointer-events:none;inset:0 0 auto;height:calc((100% - 2 * var(--sp-1))/3);
  transform:translateY(calc(var(--pick) * (100% + var(--sp-1))));opacity:0;border-radius:var(--r-md);
  background:radial-gradient(ellipse 46% 130% at 100% 88%,color-mix(in srgb,var(--accent2) 18%,transparent),transparent),
    linear-gradient(107deg,color-mix(in srgb,var(--accent) 24%,var(--surface)),color-mix(in srgb,var(--tone) 9%,var(--surface)) 72%,var(--surface));
  box-shadow:inset 0 0 0 1px var(--hall-rim),inset 4px 0 var(--accent),0 4px 15px color-mix(in srgb,var(--tone) 15%,transparent);
}
.lv-picks.marked::before{opacity:1;}
.lv-pick,.lv-now{
  position:relative;display:flex;align-items:center;gap:var(--sp-2);border-radius:var(--r-md);
  isolation:isolate;min-height:0;min-width:0;
}
.lv-pick{padding-inline:1.2cqh 1.5cqh;color:var(--ink);}
.lv-pick:not(.chosen):hover{background:var(--surface-soft);}
.lv-floor .lv-now{
  background:linear-gradient(112deg,color-mix(in srgb,var(--accent) 25%,var(--surface)),var(--surface) 59%,color-mix(in srgb,var(--print) 15%,var(--surface)));
  color:var(--ink);box-shadow:inset 0 0 0 1px var(--hall-rim),0 5px 22px color-mix(in srgb,var(--accent) 17%,transparent);
}
.lv-pick.chosen::after,.lv-now::before{
  content:'';position:absolute;pointer-events:none;inset:1px;z-index:-1;border-radius:inherit;
  background:radial-gradient(color-mix(in srgb,var(--hall-link) 19%,transparent) .85px,transparent 1px) right center / 5px 5px;
  mask-image:linear-gradient(120deg,transparent 59%,currentColor 95%);
}
.lv-pick .lv-pick-main{flex:1;justify-content:flex-start;gap:var(--sp-4);height:100%;}
.lv-seal{
  position:relative;display:block;isolation:isolate;border-radius:50%;flex:none;
  border:clamp(2px,.23cqw,5px) solid var(--lib-cream);
  background:var(--lib-steel);box-shadow:var(--shadow);
}
.lv-seal :deep(canvas),.lv-seal :deep(img){border-radius:inherit;}
.lv-pick-main .lv-seal{height:80%;aspect-ratio:1;border-width:2px;}
.chosen .lv-seal{outline:2px solid var(--accent);}
.lv-pick-caption small{font-size:var(--small);font-weight:630;white-space:nowrap;}
.lv-pick-caption{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:1px;justify-items:start;line-height:1.28;}
.lv-pick-caption b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;font-size:var(--ui);}
.lv-pick-caption>span{display:flex;max-width:100%;align-items:center;gap:var(--sp-3);}
.lv-pick-caption em{display:inline-flex;justify-content:center;align-items:center;border-radius:calc(var(--r-sm)/2);background:var(--hall-wash);color:var(--hall-link);min-width:3.2em;font-size:var(--small);font-weight:680;}
.lv-floor .lv-pick .lv-preview{color:var(--hall-link);background:var(--surface);border:1.5px solid var(--hall-rim);width:min(var(--disc),4.9cqh);height:min(var(--disc),4.9cqh);}
.lv-hero,.lv-print{isolation:isolate;overflow:hidden;box-shadow:var(--shadow);}
.lv-floor .lv-hero,.lv-floor .lv-print{border-radius:var(--r-sm);background:var(--lib-steel);}
.lv-hero{container-type:inline-size;}
.lv-hero::after,.lv-print::after{
  content:'';position:absolute;inset:0;pointer-events:none;border-radius:inherit;
}
.lv-hero:has(.lv-photo)::after,.lv-print:has(.lv-photo)::after{
  background:linear-gradient(transparent 20%,color-mix(in srgb,var(--lib-grain) 84%,transparent));
}
.lv-hero .lv-caption{
  position:absolute;right:5.4%;bottom:10%;z-index:2;max-width:63%;min-width:0;color:var(--rh-white);
  display:grid;grid-template-columns:minmax(0,1fr);justify-items:end;gap:clamp(4px,1.25cqw,14px);text-align:end;
}
.lv-hero.long .lv-caption{max-width:71%;}
.lv-caption strong{
  max-width:100%;font-size:clamp(19px,5.3cqw,52px);font-weight:710;letter-spacing:.01em;
  line-height:1.23;white-space:pre-line;text-wrap:balance;overflow-wrap:anywhere;overflow:hidden;display:-webkit-box;
  -webkit-line-clamp:2;-webkit-box-orient:vertical;
}
.lv-hero.long .lv-caption strong{font-size:clamp(15px,3.78cqw,38px);line-height:1.3;}
.lv-caption>span{
  display:flex;align-items:center;min-width:0;max-width:100%;white-space:nowrap;
  font-size:clamp(11px,1.86cqw,18px);line-height:1.35;letter-spacing:.02em;
}
.lv-caption b{min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:530;}
.lv-caption time{flex:none;font-variant-numeric:tabular-nums;}
.lv-caption b+time{margin-inline-start:.82em;padding-inline-start:.82em;border-inline-start:1px solid color-mix(in srgb,var(--rh-white) 48%,transparent);}
.lv-reload{gap:var(--sp-3);}
.lv-waiting{
  display:flex;align-items:center;justify-content:center;gap:var(--sp-3);
  flex-wrap:wrap;align-content:center;color:var(--ink);font-size:var(--ui);
}
.lv-waiting button.lv-cream{padding-inline:1em;min-width:0;font-size:var(--small);}
.lv-waiting .dot-sprite{flex:none;}
.lv-progress{position:absolute;bottom:0;left:0;height:3px;background:var(--accent);z-index:3;}
.lv-shelf{
  display:grid;grid-auto-flow:column;grid-auto-columns:calc((100% - 7*var(--shelf-gap))/8);
  --shelf-gap:max(var(--sp-3),2.05cqw);gap:var(--shelf-gap);
  overflow:auto hidden;overscroll-behavior:contain;align-items:center;min-height:0;
  padding:2px;scrollbar-width:thin;scrollbar-color:var(--frost) transparent;
}
.lv-home.expanded .lv-shelf{
  grid-auto-flow:row;grid-template-columns:repeat(8,minmax(0,1fr));grid-auto-columns:auto;
  grid-auto-rows:min-content;overflow:hidden auto;align-content:start;row-gap:var(--sp-4);
}
.lv-shelf .lv-sleeve{height:100%;width:100%;min-width:0;flex-direction:column;gap:var(--sp-2);justify-self:center;text-align:center;}
.lv-sleeve .lv-jacket{width:min(100%,22cqh);aspect-ratio:1.16;display:block;position:relative;isolation:isolate;min-height:0;}
.lv-sleeve .lv-sleeve-face{
  position:absolute;left:0;top:0;bottom:0;width:86.2%;isolation:isolate;
  border-radius:calc(var(--r-sm)/2);overflow:hidden;display:grid;place-content:center;
  color:var(--lib-parchment);background:linear-gradient(135deg,var(--lib-steel),var(--lib-ink));
  box-shadow:0 2px 5px var(--shade);transition:transform var(--dur-2);
  clip-path:polygon(0 0,100% 0,100% 45%,95% 50%,100% 55%,100% 100%,0 100%);
}
.lv-sleeve-face::before{content:'';inset:0;position:absolute;z-index:1;box-shadow:inset 0 0 0 1px var(--frost),inset 10px 0 22px var(--shade);pointer-events:none;}
.lv-sleeve-face.special{background:linear-gradient(147deg,var(--lib-tobacco),var(--lib-plum));}
.lv-sleeve-face.favorite{background:linear-gradient(147deg,var(--lib-steel),var(--lib-mid));color:var(--lib-lemon);}
.lv-sleeve-face.special::before{inset:6%;border:1px solid var(--frost);border-radius:50%;opacity:.62;box-shadow:0 0 0 3px var(--shade),inset 0 0 0 .7cqw var(--shade);}
.lv-sleeve-face svg{position:absolute;width:28%;height:28%;top:36%;left:36%;filter:drop-shadow(0 1px 2px var(--shade));}
.lv-jacket b{
  padding:2px 5px;position:absolute;bottom:5%;left:5%;color:var(--lib-parchment);
  background:color-mix(in srgb,var(--lib-grain) 75%,transparent);border-radius:var(--r-pill);
  font-size:var(--small);line-height:1.18;min-width:1.6em;z-index:1;
}
.lv-sleeve-vinyl{width:84%;right:0;top:2%;box-shadow:0 2px 5px var(--shade);transition:transform var(--dur-2);}
.lv-sleeve>strong{max-width:100%;padding-inline:1px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--small);}
.lv-sleeve:hover .lv-sleeve-vinyl{transform:translateX(6%) rotate(21deg);}
.lv-add .lv-sleeve-face{color:var(--hall-link);clip-path:none;background:var(--hall-glass);border:1px dashed var(--border-strong);}
.lv-browse{display:flex;min-width:0;min-height:0;}
.lv-grid{
  position:relative;width:68%;padding-inline-end:1.3cqw;overflow:auto;overscroll-behavior:contain;
  scrollbar-color:var(--hall-rim) transparent;scrollbar-width:thin;
}
.lv-group{
  min-width:0;background:var(--hall-glass);box-shadow:inset 0 0 0 1px var(--hall-edge);
  border-radius:var(--r-sm);overflow:hidden;margin-bottom:1.2cqh;
}
.lv-group-head{display:flex;gap:var(--sp-3);align-items:center;justify-content:space-between;
  background:var(--hall-wash);
  height:clamp(32px,5.4cqh,84px);font-size:var(--ui);padding-inline:1.1cqw;
}
.lv-group-head button:first-child{flex:1;display:flex;justify-content:flex-start;gap:var(--sp-2);}
.lv-group-head strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.lv-group-head span{font-size:var(--small);color:var(--hall-muted);}
.lv-group-head button:last-child:not(:first-child){padding:5px;}
.lv-medallions{
  display:grid;grid-template-columns:repeat(7,minmax(0,1fr));align-items:start;justify-items:center;
  gap:calc(var(--sp-1) + 1.9cqh) calc(var(--sp-1) + .6cqw);padding:3cqh 1cqw 2cqh;
}
.lv-medallions .lv-medallion{display:flex;flex-direction:column;gap:var(--sp-2);width:100%;min-width:0;}
.lv-medallion .lv-seal{display:block;width:min(87%,12cqh);aspect-ratio:1;transition:transform var(--dur-2);}
.lv-medallion.chosen .lv-seal{transform:scale(1.075);outline:0;}
.lv-medallion.chosen .lv-seal::before{
  content:'';position:absolute;inset:-8%;border-radius:50%;z-index:-1;
  background:var(--hall-action);box-shadow:0 0 15px color-mix(in srgb,var(--accent) 38%,transparent);
  border:2px solid var(--hall-rim);
}
.lv-medallion.chosen .lv-seal::after{
  content:'';position:absolute;top:-16%;left:50%;width:16%;aspect-ratio:2;transform:translateX(-50%);
  background:var(--hall-link);clip-path:polygon(0 0,50% 100%,100% 0);
}
.lv-medallion:not(.chosen):hover .lv-seal{transform:translateY(-3px);}
.lv-seal i{
  display:grid;place-items:center;position:absolute;right:-5%;bottom:0;
  width:max(16px,25%);aspect-ratio:1;line-height:1;border-radius:50%;
  color:var(--lib-lemon);background:var(--lib-tobacco);border:1px solid var(--lib-lemon);
}
.lv-medallion b,.lv-medallion small{font-size:var(--small);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
.lv-medallion.chosen b{color:var(--hall-link);}
.lv-medallion small{margin-top:-.33em;opacity:.75;font-size:var(--fs-xs);}
.lv-pages{display:flex;justify-content:center;align-items:center;gap:var(--sp-4);font-size:var(--small);padding:0 0 1.6cqh;}
.lv-pages .lv-more{padding:.45em 1.1em;border:1px solid var(--frost);}
.lv-grid .lv-faint{padding:var(--sp-3);font-size:var(--small);opacity:.8;}
.lv-grid .lv-more{padding:8px;font-size:var(--small);gap:var(--sp-1);border-radius:var(--r-pill);background:var(--hall-wash);}
.lv-no-songs{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;height:100%;gap:var(--sp-3);}
.lv-no-songs .lv-cream{padding-inline:18px;}
.lv-detail{
  margin-inline-start:auto;display:flex;flex-direction:column;width:30%;min-height:0;gap:calc(var(--sp-1) + 1.2cqh);
  padding-top:1cqh;
}
.lv-detail>.lv-cream{justify-content:center;padding-inline:1.2em;}
.lv-browse.empty .lv-grid{width:100%;padding-inline-end:0;}
.lv-detail .lv-print{color:var(--rh-white);
  display:flex;align-items:flex-start;justify-content:flex-end;flex-direction:column;width:100%;height:min(44%,22cqw);
  padding:2cqh 1.2cqw;flex:auto;text-align:start;gap:var(--sp-1);
}
.lv-detail .lv-print strong,.lv-detail .lv-print span:not(.lv-artwork){position:relative;z-index:1;overflow:hidden;max-width:100%;}
.lv-print strong{font-size:var(--title);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}
.lv-print span{font-size:var(--small);letter-spacing:.04em;}
.lv-grade-list{display:grid;gap:calc(var(--sp-1) + .56cqh);align-content:center;align-self:stretch;min-height:0;}
.lv-grade-h,.lv-grade-stats{display:flex;justify-content:space-between;align-items:center;gap:var(--sp-1);}
.lv-grade-h strong{font-size:var(--ui);}
.lv-grade-h em{font-variant-numeric:tabular-nums;color:var(--hall-link);font-weight:700;}
.lv-grade-h .lv-unlock{font-size:var(--small);color:var(--hall-link);text-decoration:underline;}
.lv-grade-stats{font-size:var(--small);color:var(--ink);font-variant-numeric:tabular-nums;line-height:1.25;flex-wrap:wrap;}
.lv-grade-stats .lv-best{font-weight:690;}
.lv-levels{display:grid;gap:calc(var(--sp-1) + .36cqh);--unit:clamp(26px,5.9cqh,84px);}
.lv-band{
  display:grid;grid-template-columns:minmax(0,1fr) 39% max(12%,2.95em);align-items:center;
  gap:calc(var(--sp-1) + .31cqw);height:var(--unit);
}
.lv-band button.lv-badge{
  justify-content:flex-start;gap:var(--sp-2);width:100%;height:var(--unit);color:var(--hall-muted);
}
.lv-band .lv-note-art{
  --note-outline:transparent;flex:none;width:var(--unit);height:100%;
  color:var(--ink);border:1px solid var(--frost);background:var(--hall-glass);
  border-radius:var(--r-sm);opacity:.76;
}
.lv-band.active .lv-note-art{opacity:1;color:var(--hall-link);background:var(--hall-wash);border-color:var(--accent);}
.lv-badge>span{flex:1;display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0;}
.lv-badge>span b{
  background:var(--surface-soft);color:var(--ink);
  width:100%;text-align:center;border-radius:var(--r-pill);white-space:nowrap;font-size:var(--small);
  overflow:hidden;text-overflow:ellipsis;font-weight:650;line-height:1.26;
}
.lv-band.active .lv-badge>span b{background:var(--accent);color:var(--on-accent);}
.lv-badge>span b[data-rating="0"]{background:var(--lib-sage);}
.lv-badge>span b[data-rating="1"]{background:var(--lib-ocean);}
.lv-badge>span b:is([data-rating="2"],[data-rating="3"]){background:var(--lib-brass);}
.lv-badge>span .lv-stars{width:100%;height:auto;}
.lv-band-choice{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--sp-1);}
.lv-band-choice button{
  height:calc(var(--unit)*.83);border-radius:var(--r-sm);background:var(--hall-glass);border:1px solid var(--frost);
  font-variant-numeric:tabular-nums;font-size:var(--small);font-weight:720;
}
.lv-band-choice button.chosen{
  background:var(--selected);color:var(--hall-link);border-color:var(--hall-link);
  box-shadow:0 0 0 1px var(--accent);
}
.lv-band-choice button.recorded::after{
  content:'';position:absolute;right:0;bottom:0;aspect-ratio:1;width:22%;border-radius:50%;background:var(--hall-link);
}
.lv-band-choice button:not(:disabled):hover{border-color:var(--ink);}
.lv-band .lv-bonus{
  display:flex;align-items:center;justify-content:center;gap:2px;color:var(--hall-muted);white-space:nowrap;
  font-variant-numeric:tabular-nums;font-size:var(--small);font-weight:690;
}
.lv-band .lv-bonus .recital-coin{width:min(1.46em,1.75cqw);height:auto;}
.lv-bonus svg:last-child{color:var(--hall-link);}
.lv-wrap-disc{position:absolute;inset:0;overflow:clip;pointer-events:none;
  mask-image:radial-gradient(circle at 71% 50%,currentColor min(18cqw,33cqh),color-mix(in srgb,currentColor 22%,transparent) calc(min(18cqw,33cqh) + 1px),color-mix(in srgb,currentColor 6%,transparent) min(20cqw,37cqh),transparent 65%);}
.lv-floor .lv-disc{
  pointer-events:none;position:absolute;width:max(106cqw,126cqh);top:50%;left:71%;transform:translate(-50%,-50%);
  box-shadow:0 0 12px var(--frost),0 0 0 1px var(--frost);overflow:hidden;
  background:repeating-radial-gradient(circle closest-side,transparent 0 3px,color-mix(in srgb,var(--lib-grain) 58%,transparent) 4px,transparent 6px),
    linear-gradient(165deg,var(--shade),var(--lib-grain) 51%,transparent 74%),
    conic-gradient(from 1deg,var(--lib-grain),var(--lib-groove) 13%,var(--lib-record) 19%,var(--lib-grain) 34%,var(--lib-record) 53%,var(--lib-groove) 66%,var(--lib-record) 74%,var(--lib-grain) 97%);
}
.lv-disc::before,.lv-disc::after{
  content:'';position:absolute;inset:0;opacity:.28;mix-blend-mode:soft-light;background:url('../../assets/recital/Metal048A.jpg') center/cover;
}
.lv-disc::after{
  inset:15%;border-radius:50%;background:none;border:1px solid var(--lib-cream);
  outline:1px solid var(--lib-cream);outline-offset:3cqw;opacity:.34;
}
.lv-drag-strip{position:absolute;left:9%;top:12%;bottom:12%;width:11%;}
.rail-enabled :is(.lv-drag-strip,.lv-orbit,.lv-now){cursor:grab;touch-action:none;user-select:none;-webkit-user-drag:none;}
.rail-enabled :is(.lv-orbit,.lv-now) :deep(img){-webkit-user-drag:none;}
.lv-browse.sliding,.lv-browse.sliding :is(.lv-orbit,.lv-now,.lv-drag-strip){cursor:grabbing;}
.lv-browse.sliding .lv-now{background:var(--hall-wash);box-shadow:inset 0 0 0 2px var(--accent);}
.lv-browse.sliding .lv-detail{opacity:.5;pointer-events:none;}
.lv-floor.album .lv-browse.sliding :is(.lv-orbit,.lv-now .lv-seal,.lv-now-copy){animation:none;transition:none;}
.lv-browse.sliding .lv-arc .lv-orbit{transform:translate(calc(var(--dx) - 50%),calc(var(--dy) - 50%)) scale(var(--size));}
.lv-arc{pointer-events:none;position:absolute;inset:10% 0 10%;overflow:hidden;isolation:isolate;mask-image:linear-gradient(transparent,var(--lib-cream) 8% 89%,transparent);}
.lv-arc::before{
  content:'';position:absolute;top:53%;left:72%;transform:translate(-50%,-50%);width:117%;height:186%;
  border:2px solid var(--frost);border-radius:50%;outline:1px solid var(--shade);outline-offset:8px;
}
.lv-arc .lv-orbit{
  display:block;position:absolute;pointer-events:auto;top:32%;left:13.45%;aspect-ratio:1;
  width:min(5.9cqw,11.5cqh);transform:translate(calc(var(--dx) - 50%),calc(var(--dy) - 50%)) scale(var(--size));
  border:clamp(2px,.21cqw,6px) solid var(--lib-cream);border-radius:50%;box-shadow:var(--shadow);
}
.lv-arc .lv-orbit:hover,.lv-arc .lv-orbit:focus-visible{transform:translate(calc(var(--dx) - 50%),calc(var(--dy) - 50%)) scale(calc(var(--size)*1.1));}
.lv-cursor{
  position:absolute;top:35.56%;left:7.6%;width:46%;transform:translateY(-50%);
  display:flex;align-items:center;gap:calc(var(--sp-2) + .63cqw);
}
.lv-keys{display:flex;flex-direction:column;align-items:center;gap:var(--sp-1);width:2.05cqw;}
.lv-keys button{display:grid;}
.lv-keys kbd,.lv-cream kbd{
  display:grid;place-items:center;background:var(--surface);color:var(--ink);font:700 var(--small)/1 var(--font-ui);
  border-radius:calc(var(--r-sm)/2);box-shadow:0 1px 3px var(--shade);padding:3px 6px;
}
.lv-keys button:first-child::before,.lv-keys button:last-child::after{
  content:'';width:8px;height:5px;justify-self:center;background:var(--lib-cream);
  clip-path:polygon(0 0,100% 0,50% 100%);margin-block:3px;
}
.lv-keys button:first-child::before{transform:rotate(180deg);}
.lv-floor .lv-now{
  border-radius:var(--r-pill);height:clamp(49px,min(6.7cqw,11cqh),120px);flex:1;justify-content:flex-start;gap:calc(var(--sp-2) + 1.2cqw);padding:0 2cqw 0 3px;
}
.lv-now .lv-seal{height:92%;aspect-ratio:1;}
.lv-now .lv-seal em{
  position:absolute;bottom:-16%;left:50%;transform:translateX(-50%);text-align:center;white-space:nowrap;
  line-height:1.25;font-size:var(--small);font-weight:720;color:var(--on-accent);border-radius:var(--r-pill);
  padding:1px 6px;background:var(--accent);
}
.lv-now-copy{display:grid;align-content:center;gap:2px;flex:1;min-width:0;}
.lv-now-copy strong,.lv-now-copy span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}
.lv-now-copy strong{font-size:clamp(18px,min(2.2cqw,4.1cqh),42px);line-height:1.15;}
.lv-now-copy span{font-size:var(--small);font-weight:620;}
.album .lv-detail{position:absolute;left:20%;width:31%;top:44%;height:38%;justify-content:center;padding-top:0;}
.album .lv-grade-list{gap:calc(var(--sp-2) + .63cqh);}
.album .lv-levels{--unit:clamp(26px,6.4cqh,94px);}
.lv-floor .lv-dock{position:relative;display:flex;flex-wrap:nowrap;align-items:center;gap:calc(var(--sp-1) + .6cqw);padding:0;z-index:3;white-space:nowrap;}
.lv-dock .lv-dock-open,.lv-dock .lv-current{
  display:inline-flex;align-items:center;padding:0 1.1cqw;min-height:var(--disc);gap:var(--sp-2);
  background:var(--hall-glass);border:1px solid var(--frost);border-radius:var(--r-md);
  box-shadow:var(--shadow);font-weight:620;font-size:var(--small);flex:none;
}
.lv-dock .lv-current{min-width:0;flex:0 1 auto;max-width:19cqw;padding-inline-start:3px;}
.lv-current .rc-swatch{flex:none;width:calc(var(--disc)*1.78);height:calc(var(--disc) - 7px);border-radius:var(--r-pill);object-fit:cover;}
.lv-current span{min-width:0;overflow:hidden;text-overflow:ellipsis;}
.lv-dock .lv-filter[aria-pressed=true]{color:var(--on-accent);background:var(--hall-action);}
.lv-star svg{width:63%;height:63%;color:var(--lib-groove);opacity:.76;}
.lv-star[aria-pressed=true] svg{opacity:1;color:var(--lib-honey);stroke:var(--lib-brass);stroke-width:1.4;}
.lv-rest{flex:1;}
.lv-production{
  position:relative;display:inline-flex;align-items:center;justify-content:center;
  height:var(--disc);padding-inline:var(--sp-3);gap:var(--sp-2);font-size:var(--small);font-weight:620;
  background:var(--hall-glass);border:1px solid var(--frost);border-radius:var(--r-md);
  box-shadow:var(--shadow);color:inherit;flex:none;
}
.lv-production:hover,.lv-production:focus-within{border-color:var(--hall-link);color:var(--hall-link);}
.lv-production:focus-within{outline:2px solid var(--hall-link);outline-offset:2px;}
.lv-production select{cursor:pointer;opacity:0;position:absolute;inset:0;width:100%;height:100%;min-width:0;padding:0;}
@container vinyl (max-width:920px){
  .lv-production{padding-inline:var(--sp-2);gap:var(--sp-1);}
  .lv-production svg:first-child{display:none;}
}
@container vinyl (max-width:660px){
  .lv-production{width:var(--disc);padding:0;}
  .lv-production svg:first-child{display:block;}
  .lv-production span,.lv-production svg:nth-child(3){display:none;}
}
.lv-floor button.lv-cream{
  flex:none;position:relative;display:flex;min-height:var(--disc);min-width:14.8cqw;gap:calc(var(--sp-1) + 1.1cqw);
  padding:3px 1.7cqw 3px .36cqw;justify-content:flex-start;
  color:var(--ink);font-size:var(--ui);font-weight:690;
  border:1px solid var(--hall-edge);border-radius:var(--r-md);background:var(--surface);
  box-shadow:var(--shadow);
}
.lv-floor button.lv-cream::after{content:none;}
.lv-dock .lv-cream i{display:grid;place-items:center;position:relative;color:var(--hall-link);background:var(--hall-wash);border-radius:50%;aspect-ratio:1;width:calc(var(--disc)*.72);}
.lv-dock kbd{position:absolute;left:-14%;bottom:-13%;font-size:clamp(8px,.83cqw,13px);padding:1px 3px;}
.lv-dock button.lv-cream:enabled:hover{transform:translateY(-2px);box-shadow:0 0 0 3px var(--frost),var(--shadow);}
.lv-filters{
  display:grid;grid-template-columns:1fr auto;align-items:center;gap:var(--sp-3);
  position:absolute;bottom:92%;left:0;width:min(260px,85cqw);
  background:var(--surface);border:1px solid var(--frost);box-shadow:var(--shadow);padding:var(--sp-4);border-radius:var(--r-md);
}
.lv-filters>*:nth-child(n+3){grid-column:1/-1;}
.lv-filters button:last-child{color:var(--hall-link);}
.lv-floor.quiet *,.lv-floor.quiet *::before,.lv-floor.quiet *::after{transition:none!important;animation:none!important;}
@container vinyl (max-width:1050px){
  .lv-dock .lv-current>span{display:none;}
  .lv-dock .lv-current{padding:3px;}
  .lv-actions{gap:var(--sp-2);}
  .lv-levels{gap:var(--sp-1);}
  .lv-band button.lv-badge{gap:var(--sp-1);}
  .lv-band-choice{gap:2px;}
  .lv-band{gap:var(--sp-1);}
  .lv-band .lv-bonus{font-size:var(--fs-xs);}
  .lv-band .lv-bonus .recital-coin{width:1.32em;}
  .lv-badge>span b{font-size:var(--fs-xs);}
  .lv-grade-list{gap:var(--sp-2);}
  .lv-medallions{grid-template-columns:repeat(6,minmax(0,1fr));}
  .lv-pick .lv-pick-main{gap:var(--sp-3);}
  .lv-keys kbd{padding:2px 4px;}
  .lv-head .lv-path,.lv-head .lv-path button{gap:var(--sp-2);}
  .lv-floor button.lv-cream{min-width:13.7cqw;}
}
@container vinyl (max-width:865px){
  .lv-dock>.lv-dock-open span,.lv-actions .lv-plain>span,.lv-path button>span:nth-child(2){display:none;}
  .lv-dock .lv-dock-open{aspect-ratio:1;padding:0;width:var(--disc);}
  .lv-dock .lv-cream{gap:var(--sp-2);}
  .lv-shelf{grid-auto-columns:calc((100% - 5*var(--shelf-gap))/6);}
  .lv-home.expanded .lv-shelf{grid-template-columns:repeat(6,minmax(0,1fr));}
  .lv-grid{width:63%;}
  .lv-detail{width:35%;}
  .lv-medallions{grid-template-columns:repeat(4,minmax(0,1fr));}
  .lv-actions .lv-plain{padding-inline:4px;}
  .lv-pick .lv-pick-main{gap:var(--sp-2);}
  .lv-pick-caption>span{gap:var(--sp-1);}
  .lv-pick-caption em{min-width:2.4em;}
  .lv-pick-caption .lv-stars{width:min(22cqw,108px);}
  .lv-band{grid-template-columns:minmax(0,1fr) 45%;}
  .lv-band .lv-bonus{display:none;}
  .lv-now .lv-now-copy strong{font-size:var(--title);}
}
@container vinyl (max-width:660px){
  .lv-floor{--space:12px;}
  .lv-floor .lv-dock{gap:var(--sp-1);}
  .lv-dock .lv-cream i{display:none;}
  .lv-dock button.lv-cream{padding-inline:9px;}
  .lv-floor .lv-dock button.lv-cream::after{display:none;}
  .lv-dock .lv-current{display:none;}
  .lv-shelf{grid-auto-columns:calc((100% - 3*var(--shelf-gap))/4);}
  .lv-home.expanded .lv-shelf{grid-template-columns:repeat(4,minmax(0,1fr));}
  .lv-top{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:var(--sp-2);}
  .lv-pick-caption .lv-stars{width:72px;}
  .lv-pick-caption small{display:none;}
  .lv-medallions{grid-template-columns:repeat(3,minmax(0,1fr));}
  .lv-cursor{width:52%;left:3%;}
  .album .lv-detail{width:38%;left:16%;}
  .lv-now>svg{display:none;}
  .lv-grade-stats{font-size:var(--fs-xs);}
  .lv-band .lv-note-art{display:none;}
  .lv-band{grid-template-columns:minmax(0,1fr) 50%;}
  .lv-grade-h strong{font-size:var(--small);}
}
@container vinyl (max-height:540px){
  .lv-home{grid-template-rows:minmax(0,1fr) 36px 25cqh;}
  .lv-home.expanded{grid-template-rows:36px minmax(0,1fr);}
  .lv-feature{grid-template-rows:24% 14% minmax(0,1fr);}
  .lv-hero .lv-caption{color:var(--rh-white);bottom:7%;}
  .lv-levels,.album .lv-levels{--unit:26px;}
  .lv-pick-caption{line-height:1.15;}
  .lv-pick .lv-preview.lv-circle{width:26px;height:26px;}
  .lv-pick-caption>span{gap:var(--sp-2);}
  .lv-head .lv-path{font-size:var(--ui);}
  .lv-grade-list{gap:var(--sp-1);}
  .lv-grade-stats{font-size:var(--fs-xs);}
  .lv-arc .lv-orbit{width:min(5.9cqw,10.4cqh);}
  .lv-sleeve .lv-jacket{width:min(100%,20.6cqh);}
}
@container vinyl (max-height:435px){
  .lv-floor{grid-template-rows:46px minmax(0,1fr) 49px;}
  .lv-home{grid-template-rows:minmax(0,1fr) 31px 25.5cqh;}
  .lv-home.expanded{grid-template-rows:31px minmax(0,1fr);}
  .lv-community>strong{color:var(--rh-white);font-size:var(--title);}
  .lv-section-title h3,.lv-pick-caption b,.lv-pick-caption em,.lv-pick-caption small{font-size:var(--small);}
  .lv-sleeve .lv-jacket{width:min(100%,19.8cqh);}
  .album .lv-grade-list{gap:var(--sp-1);}
}
.lv-floor button.lv-cream.play{background:var(--hall-action);color:var(--on-accent);border-color:var(--accent);}
.lv-dock .lv-cream.play i{background:color-mix(in srgb,var(--on-accent) 15%,transparent);color:inherit;}
.lv-floor .lv-pick.chosen .lv-pick-caption em{color:var(--on-accent);background:var(--accent);}
.lv-floor .lv-pick.chosen .lv-preview{background:var(--accent);color:var(--on-accent);border-color:transparent;}
.lv-floor button:focus-visible{outline:2px solid var(--accent);outline-offset:2px;}
.lv-floor .lv-hero,.lv-floor .lv-print{color:var(--rh-white);}
.lv-floor .lv-hero::after,.lv-floor .lv-print::after{box-shadow:inset 0 0 0 1px var(--hall-edge);}
.lv-band:not(.active) .lv-badge>span b:is([data-rating="0"],[data-rating="1"],[data-rating="2"],[data-rating="3"]){color:var(--rh-white);}
.lv-band-choice button:not(:disabled):hover{border-color:var(--accent);}
.lv-floor .lv-star:not([aria-pressed=true]) svg{color:var(--steel);}

/* Keep artwork independent from transport and judgement, including when a stage is behind the overlay. */
.lv-floor.album,.lv-floor.grid{
  background:radial-gradient(ellipse 56% 84% at 74% 45%,color-mix(in srgb,var(--print) 17%,transparent),transparent),
    radial-gradient(ellipse 50% 45% at 0% 100%,color-mix(in srgb,var(--accent) 9%,transparent),transparent);
}
.lv-floor.home{
  --tone:color-mix(in srgb,var(--accent) 70%,var(--print));
  --disc-ink:color-mix(in srgb,var(--lib-grain) 90%,var(--accent));
  --lift:0 10px 28px color-mix(in srgb,var(--disc-ink) 12%,transparent),0 2px 6px color-mix(in srgb,var(--disc-ink) 8%,transparent);
  background:radial-gradient(ellipse 75% 65% at 86% 22%,color-mix(in srgb,var(--print) 11%,transparent),transparent),
    radial-gradient(ellipse 45% 47% at 5% 60%,color-mix(in srgb,var(--accent) 5%,transparent),transparent);
}
.lv-floor .lv-feature .lv-community{
  border-radius:var(--r-md);
  background:radial-gradient(ellipse at 88% 0%,color-mix(in srgb,var(--accent2) 71%,var(--rh-white)),transparent 57%),
    linear-gradient(108deg,var(--disc-ink),color-mix(in srgb,var(--accent) 48%,var(--disc-ink)) 65%,var(--accent));
  box-shadow:var(--lift),inset 0 0 0 1px var(--hall-edge);
}
.lv-floor .lv-community .lv-tiny-vinyl{width:45%;left:21%;top:-54%;opacity:.7;}
.lv-feature .lv-community::before{content:'';position:absolute;inset:0;z-index:-1;
  background:linear-gradient(107deg,var(--disc-ink),transparent 53%),linear-gradient(150deg,transparent 52%,color-mix(in srgb,var(--rh-white) 7%,transparent) 52.2%,transparent 72%);}
.lv-floor .lv-community>svg{color:color-mix(in srgb,var(--accent2) 38%,var(--rh-white));z-index:-1;}
.lv-floor .lv-community>i{width:calc(.74*var(--disc));height:auto;aspect-ratio:1;border:1px solid color-mix(in srgb,var(--rh-white) 31%,transparent);background:color-mix(in srgb,var(--rh-white) 14%,transparent);color:var(--rh-white);}
.lv-floor .lv-community>strong{align-self:center;line-height:1.18;max-width:60%;margin:0;letter-spacing:.015em;font-weight:710;
  font-size:clamp(15px,min(1.5cqw,3.2cqh),28px);text-shadow:0 2px 5px color-mix(in srgb,var(--lib-grain) 35%,transparent);}
.lv-feature .lv-section-title h3,.lv-shelf-label h3{letter-spacing:.01em;border:0;padding:0;display:flex;align-items:center;gap:var(--sp-2);}
.lv-feature .lv-section-title h3::before,.lv-shelf-label h3::before{content:'';width:4px;height:.97em;border-radius:var(--r-sm);background:linear-gradient(var(--accent2),var(--accent));}
.lv-picks .lv-pick{border-radius:var(--r-md);padding-inline-start:1.45cqh;}
.lv-picks .lv-pick.chosen .lv-pick-caption{translate:.32cqw 0;}
.lv-picks .lv-pick.chosen .lv-seal::before,.lv-now .lv-seal::before{
  content:'';position:absolute;inset:-9%;border-radius:50%;pointer-events:none;z-index:-1;
  background:conic-gradient(from 50deg,var(--accent),var(--surface) 23%,var(--accent2) 40%,var(--accent) 63%,var(--surface) 81%,var(--accent));
  mask-image:radial-gradient(closest-side,transparent 88%,currentColor 90%);
}
.lv-picks .lv-pick.chosen .lv-pick-caption b{color:var(--hall-link);}
.lv-picks .lv-pick .lv-seal{border:1px solid var(--hall-edge);outline:1px solid color-mix(in srgb,var(--surface) 70%,transparent);
  box-shadow:0 3px 8px color-mix(in srgb,var(--lib-ink) 18%,transparent);}
.lv-picks .lv-pick.chosen .lv-seal{outline:2px solid var(--accent);outline-offset:1px;}
.lv-floor .lv-preview.lv-circle{border:1px solid var(--hall-edge);box-shadow:none;}
.lv-floor .lv-pick.chosen .lv-preview{box-shadow:0 3px 10px color-mix(in srgb,var(--accent) 24%,transparent);}
.lv-floor.home .lv-hero{
  border-radius:var(--r-lg);box-shadow:var(--lift),inset 0 0 0 1px var(--frost);
  background:var(--disc-ink);isolation:isolate;
}
.lv-artwork{position:absolute;inset:0;pointer-events:none;overflow:hidden;border-radius:inherit;}
.lv-artwork::before{
  content:'';position:absolute;top:0;bottom:0;left:0;width:34%;opacity:0;z-index:1;
  background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--rh-white) 10%,transparent),transparent);
}
.lv-hero .lv-density{position:absolute;z-index:2;left:4.5%;bottom:9.8%;width:27%;display:block;color:var(--rh-white);pointer-events:none;}
.lv-density svg{display:block;width:100%;height:auto;overflow:visible;}
.lv-density path{stroke:currentColor;stroke-width:2.35;stroke-linecap:round;fill:none;opacity:.62;}
.lv-density .lv-elapsed{stroke:var(--lib-honey);opacity:1;}
.lv-floor .lv-cut{display:none;}
.lv-hero.listening .lv-cut {position:absolute;top:6%;left:4%;height:30px;align-items:center;display:flex;gap:var(--sp-1);background:color-mix(in srgb,var(--lib-midnight) 54%,transparent);padding:6px 10px;border:1px solid color-mix(in srgb,var(--rh-white) 18%,transparent);border-radius:var(--r-sm);}
.lv-cut>i{width:3px;height:calc(20% + var(--i)*14%);border-radius:var(--r-sm);background:var(--rh-white);transform-origin:50%;}
.lv-shelf-label .lv-shelf-steps{display:flex;align-items:center;gap:calc(var(--sp-1) * 1.5);}
.lv-shelf-steps button:not([data-library]){display:grid;place-items:center;width:1.8em;height:1.8em;padding:0;border:1px solid var(--hall-edge);background:var(--hall-glass);}
.lv-shelf-steps button:not([data-library]):enabled:hover{color:var(--accent);border-color:var(--hall-rim);}
.lv-home:not(.expanded) .lv-shelf{scrollbar-width:none;padding-block:5px;}
.lv-shelf .lv-jacket{width:min(96%,21.5cqh);}
.lv-sleeve .lv-sleeve-face{border-radius:var(--r-sm);clip-path:none;box-shadow:0 4px 8px color-mix(in srgb,var(--lib-grain) 14%,transparent),0 1px 2px color-mix(in srgb,var(--lib-grain) 21%,transparent);}
.lv-sleeve-face:not(.special)::before{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--rh-white) 16%,transparent),inset 4px 0 0 color-mix(in srgb,var(--lib-grain) 10%,transparent),inset 6px 0 1px color-mix(in srgb,var(--rh-white) 11%,transparent),inset 0 -8px 24px color-mix(in srgb,var(--lib-grain) 22%,transparent);}
.lv-sleeve .lv-sleeve-face.special:not(.favorite){background:linear-gradient(141deg,color-mix(in srgb,var(--accent) 66%,var(--lib-steel)),var(--lib-ink));}
.lv-sleeve .lv-sleeve-face.favorite{background:linear-gradient(143deg,color-mix(in srgb,var(--accent2) 57%,var(--lib-plum)),var(--lib-plum));}
.lv-sleeve .lv-jacket b{left:7%;bottom:6%;color:var(--rh-white);min-width:1.5em;padding:3px 6px;font-size:clamp(10px,.88cqw,15px);border:1px solid color-mix(in srgb,var(--rh-white) 20%,transparent);background:color-mix(in srgb,var(--lib-grain) 73%,transparent);line-height:1.03;}
.lv-sleeve .lv-sleeve-vinyl{
  box-shadow:1px 2px 5px color-mix(in srgb,var(--lib-grain) 29%,transparent),inset 0 0 0 1px var(--lib-record);
}
.lv-sleeve-vinyl::after{
  content:'';position:absolute;inset:3%;border-radius:50%;border:1px solid color-mix(in srgb,var(--lib-cream) 26%,transparent);
  background:repeating-conic-gradient(from 38deg,transparent 0deg 26deg,color-mix(in srgb,var(--lib-cream) 20%,transparent) 47deg,transparent 64deg 180deg);
}
.lv-sleeve .lv-sleeve-face::after{
  opacity:.55;background:linear-gradient(118deg,color-mix(in srgb,var(--rh-white) 36%,transparent),transparent 50%),url('../../assets/recital/Paper001.jpg') center/cover;
}
.lv-sleeve>strong{letter-spacing:.015em;font-weight:600;}
.lv-shelf .lv-sleeve:is(:hover,:focus-visible)>strong{color:var(--hall-link);}
.lv-dock::before{content:'';position:absolute;inset:0;z-index:-1;background:linear-gradient(180deg,transparent,var(--hall-glass) 90%);border-top:1px solid var(--hall-edge);pointer-events:none;}
.lv-dock .lv-cream.play{box-shadow:0 5px 15px color-mix(in srgb,var(--accent) 24%,transparent);}
.lv-dock .lv-cream i{position:static;}
.lv-dock .lv-cream kbd {left:auto;right:7%;bottom:50%;transform:translateY(50%);background:transparent;color:inherit;opacity:.8;
  font-weight:600;font-size:clamp(10px,.9cqw,15px);border:1px solid currentColor;padding:2px 4px;box-shadow:none;border-radius:calc(var(--r-sm) / 2);}
@container vinyl (max-width:1150px) { .lv-dock .lv-cream kbd {display:none;} }
@container vinyl (max-height:520px) { .lv-home:not(.expanded) .lv-shelf{padding-block:2px;} }
@container vinyl (max-width:900px) { .lv-density {visibility:hidden;} }
.lv-hero.long .lv-density{visibility:hidden;}

@keyframes lv-arrive {from{opacity:.12;transform:translateY(7px);}to{opacity:1;transform:translateY(0);}}
@keyframes lv-caption-in {from{opacity:.15;translate:0 9px;}to{opacity:1;translate:0;}}
@keyframes lv-roll-in {from{rotate:-18deg;scale:.91;}to{rotate:0deg;scale:1;}}
@keyframes lv-signal {0%,100%{scale:1 .48;}42%{scale:1 1.1;}75%{scale:1 .68;}}
@keyframes lv-staff-run {from{stroke-dashoffset:110;}to{stroke-dashoffset:-505;}}
@keyframes lv-favor {0%{scale:.9;rotate:-12deg;}48%{scale:1.16;rotate:5deg;}100%{scale:1;rotate:0deg;}}
@keyframes lv-scan{to{rotate:1turn;}}
@keyframes lv-orbit-in{from{opacity:.08;}to{opacity:1;}}
@keyframes lv-crossfade{from{opacity:1;}to{opacity:0;}}
@keyframes lv-cover{from{opacity:.35;scale:1.052;}to{opacity:1;scale:1;}}
@keyframes lv-turn{from{rotate:-22deg;scale:.94;opacity:.32;}to{rotate:0deg;scale:1;opacity:1;}}
@keyframes lv-rack{from{opacity:.2;translate:-2.5cqw 0;}to{opacity:1;translate:0;}}
@keyframes lv-zoom{from{scale:.88;opacity:.38;}to{scale:1;opacity:1;}}
@keyframes lv-travel{from{opacity:0;transform:translateX(-130%) skewX(-18deg);}28%{opacity:1;}to{opacity:0;transform:translateX(430%) skewX(-18deg);}}
@keyframes lv-glow{from{rotate:-110deg;}to{rotate:0deg;}}
@keyframes lv-shine {from{transform:translateX(-150%) skewX(-15deg);}to{transform:translateX(460%) skewX(-15deg);}}
@media (prefers-reduced-motion:no-preference){
  .lv-floor:not(.quiet) {--flow:cubic-bezier(.2,.8,.24,1);}
  .lv-floor:not(.quiet) :is(.lv-grid,.lv-pick,.lv-shelf .lv-sleeve){animation:lv-arrive .32s var(--flow) backwards;animation-delay:calc(var(--order,0)*26ms);}
  .lv-floor:not(.quiet) .lv-pick,.lv-floor:not(.quiet) .lv-community>i{transition:background-color .22s,box-shadow .22s,transform .23s var(--flow);}
  .lv-floor:not(.quiet) .lv-picks::before{transition:transform .28s var(--flow),opacity .14s;}
  .lv-floor:not(.quiet) .lv-pick-caption{transition:translate .28s var(--flow);}
  .lv-floor:not(.quiet) .lv-pick.chosen .lv-seal::before,.lv-floor:not(.quiet) .lv-now .lv-seal::before{animation:lv-glow .65s var(--flow);}
  .lv-floor:not(.quiet) :is(.lv-caption,.lv-density,.lv-print strong,.lv-now-copy){animation:lv-caption-in .32s var(--flow) 45ms backwards;}
  .lv-floor:not(.quiet) .lv-artwork{animation:lv-cover .39s var(--flow);}
  .lv-floor:not(.quiet) .lv-label .lv-artwork{animation:lv-turn .47s var(--flow);}
  .lv-floor:not(.quiet) .lv-artwork::before{animation:lv-travel .74s .04s var(--flow) backwards;}
  .lv-floor:not(.quiet) .lv-artwork.lv-art-leave-active{animation:lv-crossfade .16s ease-out both;}
  .lv-floor:not(.quiet) .lv-art-leave-active::before{animation:none;}
  .lv-floor:not(.quiet) .lv-cursor{animation:lv-rack .35s var(--flow);}
  .lv-floor:not(.quiet) .lv-now .lv-seal{animation:lv-turn .36s var(--flow);}
  .lv-floor:not(.quiet) .lv-arc .lv-orbit{transition:transform .33s var(--flow),box-shadow .18s;animation:lv-orbit-in .26s var(--flow);}
  .lv-floor:not(.quiet) .lv-band{animation:lv-arrive .32s var(--flow) backwards;animation-delay:calc(.065s + 35ms*var(--band));}
  .lv-floor:not(.quiet) .lv-band-choice button.chosen{animation:lv-favor .26s var(--flow);}
  .lv-floor:not(.quiet) .lv-medallion.chosen .lv-seal::before{animation:lv-zoom .31s var(--flow);}
  .lv-floor:not(.quiet) .lv-medallion.chosen .lv-seal :deep(:is(canvas,img)){animation:lv-turn .31s var(--flow);}
  .lv-floor:not(.quiet) .lv-hero .lv-artwork{transition:transform .55s var(--flow);}
  .lv-floor:not(.quiet) .lv-hero:hover .lv-artwork{transform:scale(1.027);}
  .lv-floor:not(.quiet) .lv-hero.listening .lv-cut>i{animation:lv-signal .71s ease-in-out infinite;animation-delay:calc(-.17s*var(--i));}
  .lv-floor:not(.quiet) .lv-pick.chosen .lv-seal{animation:lv-roll-in .42s var(--flow);}
  .lv-floor:not(.quiet) .lv-community:is(:hover,:focus-visible) .lv-trace{animation:lv-staff-run 1.15s ease-in-out;}
  .lv-floor:not(.quiet) .lv-community:is(:hover,:focus-visible)>i{transform:translateX(3px);}
  .lv-floor:not(.quiet) .lv-star[aria-pressed=true] svg{animation:lv-favor .32s var(--flow);}
  .lv-floor:not(.quiet) .lv-sleeve :is(.lv-sleeve-vinyl,.lv-sleeve-face){transition:translate .32s var(--flow),rotate .42s var(--flow),transform .42s var(--flow);}
  .lv-floor:not(.quiet) .lv-sleeve:is(:hover,:focus-visible) .lv-sleeve-vinyl{transform:translateX(9%) rotate(32deg);}
  .lv-floor:not(.quiet) .lv-sleeve:is(:hover,:focus-visible) .lv-sleeve-face{translate:-1px -2px;rotate:-1.1deg;}
  .lv-floor:not(.quiet) .lv-dock .lv-cream.play{overflow:hidden;}
  .lv-floor:not(.quiet) .lv-dock .lv-cream.play:is(:hover,:focus-visible)::after{
    content:'';position:absolute;inset:-10% auto -10% 0;width:32%;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--rh-white) 21%,transparent),transparent);
    pointer-events:none;animation:lv-shine .55s var(--flow) both;
  }
  .lv-floor:not(.quiet) button:enabled:active{scale:.98;}
  .lv-floor:not(.quiet) button{transition:color .16s,background-color .16s,box-shadow .2s,transform .24s var(--flow),scale .16s var(--flow);}
}
.lv-floor.quiet .lv-sleeve:hover .lv-sleeve-vinyl,.lv-floor.quiet .lv-dock button.lv-cream:enabled:hover{transform:none;}
@media (prefers-reduced-motion:reduce){
  .lv-floor *, .lv-floor *::before,.lv-floor *::after{transition:none!important;animation:none!important;}
  .lv-floor .lv-sleeve:hover .lv-sleeve-vinyl,.lv-floor .lv-dock button.lv-cream:enabled:hover{transform:none;}
}

/* Hit regions mirror the exposed record, its jacket and the label below it. */
.lv-cell{position:relative;min-width:0;min-height:0;height:100%;border-radius:var(--r-sm);}
.lv-home.expanded .lv-cell{height:auto;}
.lv-shelf,.lv-cell .lv-jacket{user-select:none;cursor:grab;touch-action:pan-x pan-y pinch-zoom;}
.lv-cell [data-disc]{position:absolute;z-index:3;inset:14% -3% 14% auto;width:max(23%,25px);cursor:grab;touch-action:none;}
.lv-cell [data-spine]{cursor:grab;touch-action:none;display:inline-block;padding-block:3px;}
.lv-cell [data-spine]::before{content:'⠿';color:var(--steel);margin-inline-end:var(--sp-1);}
.lv-cell.pulling .lv-sleeve-vinyl{visibility:hidden;}
.lv-cell.pulling .lv-sleeve-face{opacity:.7;}
.lv-cell.legal,.lv-group.legal,.carrying:not(.expanded) .lv-hero{outline:1px dashed var(--hall-rim);outline-offset:1px;}
.lv-cell.targeted,.lv-group.targeted,.preview-here .lv-hero{outline:2px solid var(--accent);background:var(--hall-wash);}
.lv-cell.targeted:is(.after,.before){outline:0;background:var(--hall-wash);}
.lv-cell.targeted:is(.after,.before)::after{content:'';position:absolute;inset:2% auto 2% calc(var(--shelf-gap) * -.5);width:3px;border-radius:var(--r-sm);background:var(--accent);}
.lv-cell.targeted.after::after{left:auto;right:calc(var(--shelf-gap) * -.5);}
.lv-floor .lv-cell .lv-eject{position:absolute;top:4%;left:5%;width:28px;height:24px;letter-spacing:1px;font-size:var(--fs-sm);
 background:var(--surface);color:var(--ink);border:1px solid var(--hairline);border-radius:var(--r-pill);z-index:4;}
@media(hover:hover) and (pointer:fine){.lv-cell:not(:hover,:focus-within) .lv-eject{opacity:0;pointer-events:none;}}
.lv-floor .lv-medallion .lv-seal{cursor:grab;touch-action:none;}
.lv-floor.panning,.lv-floor.panning .lv-shelf,.lv-floor.carrying,.lv-floor.carrying button{cursor:grabbing;}
.lv-floor.carrying .lv-sleeve-vinyl,.lv-floor.carrying .lv-sleeve-face{transform:none;translate:none;rotate:none;}
.lv-carried{position:absolute;z-index:11;top:0;left:0;pointer-events:none;border-radius:50%;background:var(--lib-record);
 box-shadow:var(--shadow);overflow:hidden;display:grid;place-items:center;outline:2px solid var(--accent);}
.lv-carried:not(.square){border:1.2cqw solid var(--lib-record);}
.lv-carried.square{border-radius:var(--r-sm);}
.lv-carried.invalid{outline:1px solid var(--hairline);}
.lv-drop-tip{position:absolute;max-width:80%;top:1.5%;left:50%;transform:translateX(-50%);border-radius:var(--r-pill);
 background:var(--surface);color:var(--ink);border:1px solid var(--hairline);padding:var(--sp-2) var(--sp-4);z-index:12;
 pointer-events:none;box-shadow:var(--shadow);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.lv-drop-tip.valid{background:var(--accent);color:var(--on-accent);}
.lv-eject-menu{width:min(330px,84vw);max-height:68vh;padding:0;margin:auto;border:1px solid var(--hairline);
 color:var(--ink);background:var(--surface);border-radius:var(--r-md);box-shadow:var(--shadow);}
.lv-eject-menu::backdrop{background:color-mix(in srgb,var(--lib-grain) 36%,transparent);}
.lv-eject-menu>div{display:grid;gap:var(--sp-1);padding:var(--sp-3);}
.lv-eject-menu header,.lv-eject-ways{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2);}
.lv-eject-menu header strong{overflow-wrap:anywhere;}
.lv-floor .lv-eject-menu button{padding:6px 10px;justify-content:flex-start;gap:var(--sp-2);border-radius:var(--r-sm);
 font-weight:500;min-height:34px;overflow-wrap:anywhere;}
.lv-eject-menu button:enabled:hover{background:var(--accent-dim);color:var(--ui-link);}
.lv-eject-menu small{color:var(--steel);padding:var(--sp-2) var(--sp-2) 0;border-top:1px solid var(--hairline);}
.lv-levels{touch-action:pan-y pinch-zoom;user-select:none;}
.lv-band.aimed .lv-badge,.lv-band-choice button.aimed{outline:2px solid var(--accent);outline-offset:1px;}
</style>
