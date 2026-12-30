<script setup>
import { computed, ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useListening } from '../../stores/listening.js';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { fmtTime } from '../../core/util.js';
import { vAudioCover } from '../../core/media-library/metadata.js';
import { isClip, recordingForTool } from '../../core/media-library/workflow.js';
import { sendConversion } from '../../core/format-handoff.js';
import { insertStudioAudio } from '../../core/studio_audio_insert.js';
import { protectWrite } from '../../core/updateGuard';
import Icon from '../Icon.vue';
import SongWindow from '../SongWindow.vue';
import AudioInspector from './AudioInspector.vue';
import SmartPlaylist from './SmartPlaylist.vue';
import AudioDragGhost from './AudioDragGhost.vue';
import {useLibraryActions} from './use-library-actions.js';
import {allowFiles} from './audio-drag.js';
import {songId} from '../../core/media-library/order.js';

const emit = defineEmits(['section']);
const audio = useListening(), app = useAppStore();
const prefs = audio.prefs;
const views = computed(()=>[
  ['songs','list',t('歌曲')],['album','layers',t('专辑')],['artist','mic',t('艺术家')],
  ['genre','palette',t('流派')],['folder','folder',t('文件夹')],['tags','bookmark',t('标签')],
]);
const sorts = computed(()=>[
  ['added',['recent','most'].includes(prefs.list)?t('默认排序'):t('手动排序')],['title',t('曲名')],['artist',t('艺术家')],['album',t('专辑')],
  ['trackNumber',t('曲目编号')],['duration',t('时长')],['c',t('播放次数')],['last',t('最近播放')],
]);
const title = computed(()=> audio.active?.name || ({
  all:t('全部歌曲'), favorites:t('我的收藏'), queue:t('播放队列'), recent:t('最近播放'), most:t('常听'),
})[prefs.list] || t('音频曲库'));
const canEdit = computed(()=>audio.ready && !audio.locked && !audio.loading);
const grid = computed(()=>prefs.view!=='songs' && !prefs.group);
const detail = computed(()=> audio.byId.get(audio.detailId));
const limit = ref(96), menu = ref(null), popup=ref(null);
const reset = computed(()=>JSON.stringify([prefs.list,prefs.view,prefs.query,prefs.sort,prefs.reverse,prefs.group,audio.active?.smart]));
const {keys,table,selected,marked,active,multi,manual,drag,preview,held,external,
  choose,selectAll,clear,copy,step,keyboard,drop,offer}=useLibraryActions(audio,app,{reset,link,select,canEdit,menu});
const smartEditor=ref(null);
const removable=computed(()=>audio.active&&!audio.active.smart||['queue','favorites'].includes(prefs.list));
function over(e){
  if(allowFiles(e,()=>{external.value='';}))external.value=e.target.closest('[data-audio-slot]')?.dataset.audioSlot||'';
}
function leave(e){if(!e.currentTarget.contains(e.relatedTarget))external.value='';}
watch(reset,()=>{limit.value=96;menu.value=null;});
function inspect(row){audio.detailId=row.id;menu.value=null;}
function select(row){prefs.selected=row.id;audio.savePrefs();}
const currentEntry=computed(()=>{
  if(!app.isAudio||!app.currentId)return '';
  const slot=audio.activeSlot;
  if(prefs.list==='queue'||slot&&keys.value.includes(slot))return slot;
  return '1:'+app.currentId;
});
function play(row,slot){
  if(isPlaying(row,slot))app.togglePlay();
  else audio.play(row.id,audio.visible,slot);
}
function isPlaying(row,slot) { return app.currentId===row.id && app.playing && (!slot||slot===currentEntry.value); }
async function seek(row,sec) {
  if(app.currentId!==row.id)await audio.play(row.id);
  if(app.currentId===row.id)app.seekSec(sec);
}
async function context(e,row,index){
  e.preventDefault();
  if(held())return;
  if(row&&!marked.value.has(keys.value[index])){
    clear();choose(keys.value[index]);
  }
  const r=e.currentTarget.getBoundingClientRect();
  const x=e.type==='contextmenu'&&e.clientX?e.clientX:r.right;
  const y=e.type==='contextmenu'&&e.clientY?e.clientY:r.bottom;
  menu.value={row,slot:keys.value[index],x:0,y:0};
  await nextTick();
  if(!popup.value || menu.value?.row?.id!==row?.id)return;
  menu.value.x=Math.max(8,Math.min(x,innerWidth-popup.value.offsetWidth-8));
  menu.value.y=Math.max(8,Math.min(y,innerHeight-popup.value.offsetHeight-8));
  popup.value.focus({preventScroll:true});
}
function close(e){if(!popup.value?.contains(e.target))menu.value=null;}
function escape(e){if(e.key==='Escape')menu.value=null;}
function resize(){menu.value=null;}
onMounted(()=>{
  window.addEventListener('pointerdown',close,true);
  window.addEventListener('keydown',escape);
  window.addEventListener('resize',resize);
});
onBeforeUnmount(()=>{
  window.removeEventListener('pointerdown',close,true);
  window.removeEventListener('keydown',escape);
  window.removeEventListener('resize',resize);
});
function chooseGroup(id){prefs.group=id;audio.savePrefs();}
function link(row){
  if(row) { audio.alignmentId=row.id; select(row); }
  emit('section','link');menu.value=null;
}
function append(e){copy(e.target.value);e.target.value='';}
async function reveal(row){
  const res=await window.fuBridge?.localAudio?.detail(row.id,'location');
  if(res?.error)audio.notify(res);
}
const opening=ref(false);
const tools=computed(()=>[
  ['transcribe','transcribe',t('转录为 MIDI')],['separate','splitAudio',t('人声伴奏分离')],
  ['cover','mic',t('翻唱')],['format','convert',t('格式转换')],['project','layers',t('加入工程')],
]);
async function openTool(row,tool){
  if(!canEdit.value || opening.value || isClip(row))return;
  opening.value=true;
  try{
    if(tool==='format'){
      const {useFormatStore}=await import('../../stores/format.js');
      const format=useFormatStore();
      if(format.busy)return app.toast(t('当前任务进行中，请稍后重试'),'warn');
      if(app.view!=='music')return;
      app.setView('format');
      await format.add(null,row);
      return;
    }
    const source=await recordingForTool(window.fuBridge?.formats,row);
    if(app.view!=='music' || audio.byId.get(row.id)?.fp!==source.audioVersion)return;
    if(tool==='project'){
      const {useSingerStore}=await import('../../stores/singer');
      const singer=useSingerStore();
      if(singer.busy)return app.toast(t('当前任务进行中，请稍后重试'),'warn');
      let seconds=source.duration;
      if(!Number.isFinite(seconds) || seconds<=0){
        const probe=await window.fuBridge.audioDuration?.(source.path);
        if(!probe?.ok || !Number.isFinite(probe.seconds) || probe.seconds<=0)return app.toast(t('读取文件失败'),'warn');
        seconds=probe.seconds;
      }
      if(app.view!=='music' || audio.byId.get(row.id)?.fp!==source.audioVersion)return;
      await protectWrite(()=>insertStudioAudio(app,singer,{path:source.path,fileName:source.name,durationMs:Math.max(1,Math.round(seconds*1000))}));
      app.setView('singer');
      app.toast(t('已把结果加入当前工程'),'ok');
    }else{
      const target=tool==='cover'?'cover':'transcribe';
      sendConversion('library-'+target,{...source,tool});
      app.setView(target);
    }
  }catch(e){audio.notify(e);}
  finally{opening.value=false;}
}
function runMenu(fn){const m=menu.value;menu.value=null;return fn(m.row,m.slot);}
const fallbackIcon=computed(()=>views.value.find(x=>x[0]===prefs.view)?.[1]||'music');
</script>
<template>
  <div class="sound-library" @dragover="over" @dragleave="leave" @drop.stop.prevent="drop" @keydown.capture="keyboard">
    <SmartPlaylist v-if="smartEditor" :list="smartEditor" @close="smartEditor=null"/>
    <AudioDragGhost :preview="preview"/>
    <main class="songs-main">
      <header class="s-head">
        <div class="heading">
          <button v-if="prefs.group" class="symbol" :title="t('返回')" @click="chooseGroup('')"><Icon name="back"/></button>
          <h2 :title="prefs.group||title">{{ prefs.group||title }}</h2>
          <small>{{ audio.visible.length }}</small>
        </div>
        <div class="acts">
          <button class="btn primary" data-audio-import :disabled="!canEdit" @click="audio.ingest()"><Icon name="plus" :size="15"/>{{t('添加文件')}}</button>
          <button class="btn" data-audio-folder :disabled="!canEdit" @click="audio.ingest('folder')"><Icon name="folder" :size="15"/>{{t('文件夹')}}</button>
          <button class="btn" :aria-label="t('更多操作')" :title="t('更多操作')" @click="context($event)"><Icon name="menu" :size="17"/></button>
        </div>
      </header>
      <div v-if="audio.issue" class="notice"><Icon name="warn" :size="15"/>{{audio.issue}}</div>
      <div v-if="audio.loading||audio.decoding" class="notice" role="status">
        <Icon name="refresh" :size="14"/>
        {{ audio.loading ? t('扫描中')+' · '+audio.progress?.visited : t('准备音频') }}
        <small v-if="audio.loading">{{t('重复')}} {{audio.progress?.duplicates||0}} · {{t('失败')}} {{audio.progress?.failures||0}}</small>
        <button class="btn" @click="audio.loading?audio.cancel():audio.cancelPrepare()">{{t('取消')}}</button>
      </div>
      <div v-if="audio.importErrors.length" class="notice">
        <details><summary>{{ t('未能导入') }} · {{ audio.lastReport?.failures }}</summary>
          <div v-for="(err,i) of audio.importErrors" :key="i">{{ err.name }} · {{ err.error }}</div>
        </details>
        <button class="symbol" :title="t('关闭')" @click="audio.importErrors=[]"><Icon name="close" :size="14"/></button>
      </div>
      <div class="s-tools" :class="{selection:active}">
        <div v-if="active" class="switch">
          <button @click="clear"><Icon name="close" :size="14"/>{{t('取消选择')}} · {{selected.length}}</button>
          <button :disabled="selected.length===keys.length" @click="selectAll">{{t('全选')}}</button>
          <button :disabled="!canEdit" @click="copy('favorites')"><Icon name="heart-o" :size="14"/>{{t('收藏')}}</button>
          <select :aria-label="t('加入歌单')" :disabled="!canEdit" @change="append">
            <option value="">{{t('加入歌单')}}</option>
            <option value="queue">{{t('播放队列')}}</option>
            <option v-for="p of audio.manualLists" :key="p.id" :value="p.id">{{p.name}}</option>
          </select>
          <button v-if="manual" @click="step(selected[0],-1)" :disabled="!canEdit">{{t('上移')}}</button>
          <button v-if="manual" @click="step(selected[0],1)" :disabled="!canEdit">{{t('下移')}}</button>
          <button v-if="removable" :disabled="!canEdit" @click="audio.removeMembers(selected)">{{t('从列表移除')}}</button>
        </div>
        <div v-else-if="prefs.list!=='queue'" class="switch" role="group" :aria-label="t('视图')">
          <button v-for="[id,ic,label] of views" :key="id" :aria-pressed="prefs.view===id" @click="audio.setView(id)">
            <Icon :name="ic" :size="14"/>{{ label }}
          </button>
        </div>
        <div class="ordering">
          <button v-if="audio.undoEdits.length" class="symbol" :title="t('撤销')" :aria-label="t('撤销')" :disabled="!canEdit" @click="audio.undoList()"><Icon name="undo" :size="14"/></button>
          <button v-if="audio.redoEdits.length" class="symbol" :title="t('重做')" :aria-label="t('重做')" :disabled="!canEdit" @click="audio.undoList(true)"><Icon name="redo" :size="14"/></button>
          <button v-if="!grid&&table.length&&!active" class="symbol" :title="t('多选')" :aria-label="t('多选')" @click="multi=true;if(!selected.length)choose(keys[0]);"><Icon name="check" :size="15"/></button>
          <button v-if="!active&&audio.visible.length" class="symbol" :title="t('播放全部')" :aria-label="t('播放全部')" @click="audio.play(audio.visible[0].id,audio.visible,keys[0])"><Icon name="play2" :size="18"/></button>
          <button v-if="audio.active?.smart&&!active" class="btn" :title="t('编辑智能歌单')" :disabled="!canEdit" @click="smartEditor=audio.active"><Icon name="spark" :size="15"/>{{t('编辑规则')}}</button>
          <template v-else-if="!active && !grid && prefs.list!=='queue'">
            <select v-model="prefs.sort" :title="manual?t('拖动排序 · Alt + ↑↓'):t('自动排序中，可拖入歌单')" :aria-label="t('排序')" @change="audio.savePrefs()">
              <option v-for="[id,label] of sorts" :key="id" :value="id">{{label}}</option>
            </select>
            <button class="symbol" :title="t('逆序')" :aria-label="t('逆序')" :aria-pressed="prefs.reverse" @click="prefs.reverse=!prefs.reverse;audio.savePrefs()"><Icon name="filter" :size="15"/></button>
          </template>
        </div>
      </div>
      <div v-if="!audio.ready" class="vacant" role="status">
        <Icon name="refresh" :size="24"/><span>{{ t('加载中') }}</span>
      </div>
      <div v-else-if="!table.length" class="vacant">
        <span class="disc"><Icon :name="prefs.query?'search':'music'" :size="31"/></span>
        <strong>{{ audio.library.length?t('暂无曲目'):t('添加本地音乐') }}</strong>
        <span v-if="!audio.library.length">{{ t('拖入音频、文件夹或歌单') }}</span>
        <button v-if="prefs.query" class="btn" @click="prefs.query='';audio.savePrefs()">{{ t('清空搜索') }}</button>
        <button v-else-if="audio.library.length&&prefs.list!=='all'" class="btn" @click="audio.selectList('all')">{{ t('全部歌曲') }}</button>
      </div>
      <div v-else-if="grid" :key="reset" class="g-grid">
        <button v-for="g of audio.groups.slice(0,limit)" :key="g.id" :title="g.id" @click="chooseGroup(g.id)">
          <span class="art"><Icon :name="fallbackIcon" :size="32"/><img v-audio-cover="g.sample" alt="" decoding="async"></span>
          <span class="g-desc"><b>{{g.id}}</b><small>{{g.count}}</small></span>
        </button>
        <button v-if="audio.groups.length>limit" class="btn" @click="limit+=96">{{t('加载更多')}}</button>
      </div>
      <template v-else>
        <div class="row row-label" aria-hidden="true">
          <span>#</span><span>{{t('歌曲')}}</span><span class="album">{{t('专辑')}}</span>
          <span class="codec">{{t('格式')}}</span><span class="times">{{t('播放次数')}}</span>
          <span class="clock">{{t('时长')}}</span><span></span>
        </div>
        <SongWindow :items="table" :row-height="54" :reset-key="reset" :pinned="preview?.source" class="scroll"
          :select-range="(e,next,from)=>choose(next.id,e,from.id)"
          role="list" tabindex="-1" data-audio-scroll @pointerdown="drag.down" v-slot="{item:{id,row},index,style}">
          <div class="row track" :data-song-index="index" :data-audio-slot="id" :style="style" tabindex="0"
            data-pair-target @fufu-pair-midi.stop="offer(row,$event.detail?.midiId)" role="listitem"
            :aria-posinset="index+1" :aria-setsize="table.length" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Control+Space"
            :class="{playing:currentEntry===id,selected:marked.has(id),target:external===id,
              before:preview?.id===id&&preview.before,after:preview?.id===id&&!preview.before}"
            @click="choose(id,$event)" @dblclick="!active&&audio.play(row.id,audio.visible,id)" @contextmenu="context($event,row,index)"
            @keydown.enter.self.stop.prevent="audio.play(row.id,audio.visible,id)" @keydown.space.self.stop.prevent="play(row,id)">
            <button class="symbol start" :title="isPlaying(row,id)?t('暂停'):t('播放')" :aria-label="isPlaying(row,id)?t('暂停'):t('播放')" @dblclick.stop @click.stop="play(row,id)">
              <span v-if="currentEntry!==id" class="number">{{marked.has(id)?'✓':index+1}}</span><Icon :name="isPlaying(row,id)?'pause':'play'" :size="15"/>
            </button>
            <div class="caption">
              <span class="art grip" :title="manual?t('拖动排序 · Alt + ↑↓'):t('自动排序中，可拖入歌单')"><Icon name="music" :size="16"/><img v-audio-cover="row" draggable="false" alt="" decoding="async"></span>
              <span class="song-name">
                <b :title="row.title||row.displayName">{{row.title||row.displayName}}</b>
                <small>{{row.artist||t('未知艺术家')}}</small>
              </span>
            </div>
            <span class="album" :title="row.album">{{row.album||'—'}}</span>
            <span class="codec">{{ row.codec?.toUpperCase()||'—' }}</span>
            <span class="times">{{ audio.stats[row.id]?.c||0 }}</span>
            <span class="clock">{{ row.duration ? fmtTime(row.duration) : '—' }}</span>
            <span class="quick" @dblclick.stop>
              <button v-if="audio.missing[row.id]" class="symbol" :title="t('重新定位')" @click.stop="audio.locate(row.id)"><Icon name="warn" :size="15"/></button>
              <button v-else class="symbol" :title="t('收藏')" :aria-label="t('收藏')" :aria-pressed="audio.favs.has(row.id)" @click.stop="audio.toggle(row.id)"><Icon :name="audio.favs.has(row.id)?'heart':'heart-o'" :size="15"/></button>
              <button class="symbol" :title="t('曲目详情')" :aria-label="t('曲目详情')" @click.stop="inspect(row)"><Icon name="info" :size="15"/></button>
              <button class="symbol" :title="t('更多操作')" :aria-label="t('更多操作')" @click.stop="context($event,row,index)"><Icon name="menu" :size="16"/></button>
            </span>
          </div>
        </SongWindow>
      </template>
    </main>
    <aside v-if="detail" class="detail">
      <AudioInspector :row="detail" :at="detail.id===app.currentId?app.curSec:-1" :playing="isPlaying(detail)" :editable="!detail.legacy&&!audio.locked"
        @close="audio.detailId=''" @seek="seek(detail,$event)" @updated="audio.replace" @error="audio.notify"/>
    </aside>
    <Teleport to="body">
      <div v-if="menu" ref="popup" class="al-menu" tabindex="-1" :style="{left:menu.x+'px',top:menu.y+'px'}">
        <template v-if="menu.row&&selected.length>1">
          <b>{{t('歌曲')}} · {{selected.length}}</b>
          <button @click="copy('favorites')">{{t('收藏')}}</button>
          <button @click="copy('queue')">{{t('加入播放队列')}}</button>
          <select v-if="audio.manualLists.length" :aria-label="t('加入歌单')" @change="append">
            <option value="">{{t('加入歌单')}}</option><option v-for="p of audio.manualLists" :key="p.id" :value="p.id">{{p.name}}</option>
          </select>
          <button @click="runMenu(()=>audio.create(selected.map(songId)))">{{t('新建歌单')}}</button>
          <button v-if="removable" @click="runMenu(()=>audio.removeMembers(selected))">{{t('从列表移除')}}</button>
        </template>
        <template v-else-if="menu.row">
          <b>{{ menu.row.title||menu.row.displayName }}</b>
          <button @click="runMenu(play)"><Icon name="play" :size="15"/>{{isPlaying(menu.row,menu.slot)?t('暂停'):t('播放')}}</button>
          <button @click="runMenu(r=>audio.insert([r.id],'queue',true))"><Icon name="list" :size="15"/>{{ t('加入播放队列') }}</button>
          <select v-if="audio.manualLists.length" :aria-label="t('加入歌单')" @change="append">
            <option value="">{{t('加入歌单')}}</option><option v-for="p of audio.manualLists" :key="p.id" :value="p.id">{{p.name}}</option>
          </select>
          <button @click="runMenu(r=>audio.create([r.id]))"><Icon name="plus" :size="15"/>{{t('新建歌单')}}</button>
          <button @click="runMenu(inspect)"><Icon name="info" :size="15"/>{{ t('曲目详情') }}</button>
          <button @click="runMenu(link)"><Icon name="merge" :size="15"/>{{ t('MIDI 联动') }}</button>
          <template v-if="!menu.row.legacy">
            <div class="al-tools">
              <small v-if="isClip(menu.row)">{{t('CUE 分轨请先导出为独立音频')}}</small>
              <template v-else>
                <button v-for="[tool,icon,label] of tools" :key="tool" :data-audio-tool="tool"
                  :disabled="!canEdit||opening" @click="runMenu(row=>openTool(row,tool))">
                  <Icon :name="icon" :size="15"/>{{label}}
                </button>
              </template>
            </div>
            <button @click="runMenu(reveal)"><Icon name="folder" :size="15"/>{{t('打开文件位置')}}</button>
            <button @click="runMenu(r=>audio.locate(r.id))"><Icon name="refresh" :size="15"/>{{t('重新定位')}}</button>
          </template>
          <button v-if="removable" @click="runMenu((r,id)=>audio.removeMembers([id]))"><Icon name="minus" :size="15"/>{{t('从列表移除')}}</button>
          <button v-else-if="!audio.active?.smart&&!menu.row.legacy" @click="runMenu(r=>audio.hide(r))"><Icon name="trash" :size="15"/>{{t('从音频曲库移除')}}</button>
        </template>
        <template v-else>
          <label><input v-model="prefs.copy" type="checkbox" @change="audio.savePrefs()">{{ t('复制文件入库') }}</label>
          <button v-if="audio.active?.smart" @click="runMenu(()=>smartEditor=audio.active)"><Icon name="spark" :size="15"/>{{t('编辑智能歌单')}}</button>
          <button v-else-if="audio.active" @click="runMenu(()=>audio.editList(audio.active,false))"><Icon name="edit" :size="15"/>{{ t('重命名') }}</button>
          <button v-if="audio.active" @click="runMenu(()=>audio.editList(audio.active,true))"><Icon name="trash" :size="15"/>{{t('删除歌单')}}</button>
          <template v-if="audio.visible.length">
            <button v-for="ext of ['m3u8','m3u','pls']" :key="ext" @click="runMenu(()=>audio.saveList(ext))"><Icon name="export" :size="15"/>{{t('导出歌单')}} · {{ ext.toUpperCase() }}</button>
          </template>
        </template>
      </div>
    </Teleport>
  </div>
</template>
<style scoped>
.sound-library{display:flex;min-height:0;flex:1;position:relative;container-type:inline-size;background:var(--canvas);color:var(--ink)}
.songs-main{display:flex;flex-direction:column;min-width:0;flex:1;padding:var(--sp-5) var(--page-pad-x) var(--sp-2);container-type:inline-size;overflow:hidden}
.s-head,.s-tools,.heading,.acts,.switch,.ordering,.caption,.quick,.notice,.g-desc{display:flex;align-items:center}
.s-head,.s-tools,.notice{gap:var(--sp-2);justify-content:space-between;flex-wrap:wrap;flex:none}
.s-head{margin-bottom:var(--sp-4)}
.heading{gap:var(--sp-2);flex:1;min-width:105px}
h2,b,.row>span,.song-name small,.al-menu b{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.heading h2{margin:0;font-size:var(--fs-2xl);line-height:1.32;letter-spacing:-.025em}
small,.notice{color:var(--steel);font-size:var(--fs-sm);font-variant-numeric:tabular-nums}
.heading small{background:var(--surface-soft);padding:2px var(--sp-2);border-radius:var(--r-pill)}
.acts{gap:var(--sp-2)}
.notice{max-height:110px;overflow-y:auto;padding:var(--sp-2) var(--sp-3);background:var(--surface-soft);border-radius:var(--r-sm);margin-bottom:var(--sp-2)}
.notice details{min-width:0;flex:1}
.notice summary{cursor:pointer}
.s-tools{padding-bottom:var(--sp-3);border-bottom:1px solid var(--hairline)}
.switch,.ordering{gap:var(--sp-1);max-width:100%;overflow-x:auto}
.ordering{margin-left:auto}
.switch button,.symbol,.g-grid button,.al-menu button,.al-menu label{border:0;background:transparent;cursor:pointer;color:var(--steel);font-size:var(--fs-sm);white-space:nowrap;display:inline-flex;align-items:center;gap:var(--sp-1);border-radius:var(--r-sm);padding:var(--sp-2);transition:background var(--motion-fast),color var(--motion-fast)}
.symbol{justify-content:center;flex:none;width:30px;height:30px;padding:0}
.switch button:hover,.symbol:hover,.al-menu button:hover,.al-menu label:hover{color:var(--ink);background:var(--surface-soft)}
.switch button[aria-pressed=true],.symbol[aria-pressed=true]{color:var(--accent);background:var(--accent-dim);font-weight:600}
select{padding:var(--sp-1) var(--sp-2);font-size:var(--fs-sm);border-radius:var(--r-sm);background:var(--surface);color:var(--steel);border:1px solid var(--hairline);cursor:pointer;height:30px}
.scroll{flex:1;overflow-y:auto;min-height:0;scrollbar-gutter:stable}
.row{display:grid;grid-template-columns:34px minmax(140px,1.8fr) minmax(76px,1fr) minmax(55px,.5fr) 72px 64px 94px;gap:var(--sp-2);align-items:center;color:var(--steel);font-size:var(--fs-sm);padding-inline:var(--sp-1);font-variant-numeric:tabular-nums}
.row-label{font-size:var(--fs-xs);color:var(--stone);height:34px;flex:none;overflow-y:auto;scrollbar-gutter:stable}
.row>span:first-child{text-align:center}
.track{height:54px;border-radius:var(--r-sm);cursor:default;border-bottom:1px solid color-mix(in srgb,var(--hairline) 50%,transparent)}
.grip{touch-action:none;cursor:grab}
.track{user-select:none;touch-action:pan-y}
.track.before{box-shadow:inset 0 2px var(--accent)}
.track.after{box-shadow:inset 0 -2px var(--accent)}
.track.target{outline:1px dashed var(--accent);outline-offset:-1px}
.track.selected .number{color:var(--accent);font-weight:700}
.s-tools{flex-wrap:nowrap}
.s-tools .switch{min-width:0}
.ordering{flex-shrink:0}
.selection{gap:var(--sp-2)}
.selection .switch{padding-inline:2px;background:var(--accent-dim);border-radius:var(--r-sm)}
.selection .switch button{color:var(--ink)}
@container(max-width:620px){.s-tools:not(.selection){flex-wrap:wrap}.s-tools .switch{scrollbar-width:none}}
.switch button:disabled,.symbol:disabled{opacity:.4;cursor:default}
.track:hover{background:var(--surface-soft)}
.track.selected{background:var(--accent-dim)}
.track:focus-visible{outline-offset:-2px}
.number{font-size:var(--fs-xs);color:var(--stone)}
.track:not(:hover):not(:focus-within) .number + :deep(svg),.track:hover .number,.track:focus-within .number{display:none}
.clock,.times{text-align:right}
.caption{gap:var(--sp-3);min-width:0}
.song-name{min-width:0;display:flex;flex-direction:column;gap:2px}
.song-name b,.g-desc b{font-size:var(--fs-md);color:var(--ink);font-weight:550}
.song-name small{font-size:var(--fs-xs)}
.playing b,.playing .start{color:var(--accent)}
.quick{justify-content:flex-end}
.art{width:36px;aspect-ratio:1;display:grid;flex:none;place-items:center;position:relative;border-radius:var(--r-sm);overflow:hidden;background:linear-gradient(145deg,var(--accent-dim),var(--surface-soft));color:var(--accent)}
.art img{position:absolute;inset:0;object-fit:cover;width:100%;height:100%}
.vacant{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--sp-2);color:var(--steel);font-size:var(--fs-sm);padding-bottom:5vh}
.vacant strong{font-size:var(--fs-lg);color:var(--ink)}
.disc{display:grid;place-items:center;width:84px;height:84px;border-radius:50%;margin-bottom:var(--sp-3);color:var(--accent);background:radial-gradient(circle,var(--surface) 41%,var(--accent-dim) 43%,transparent 46%),repeating-radial-gradient(circle,var(--surface-soft) 0 2px,var(--accent-dim) 3px 4px);border:1px solid var(--accent-dim)}
.g-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(152px,100%),1fr));align-content:start;gap:var(--sp-4);overflow-y:auto;min-height:0;padding-top:var(--sp-4)}
.g-grid button{flex-direction:column;gap:var(--sp-2);min-width:0;align-items:stretch;padding:var(--sp-1);text-align:left}
.g-grid button:hover{background:var(--surface-soft)}
.g-grid .art{width:100%;border:1px solid var(--hairline)}
.g-desc{justify-content:space-between;gap:var(--sp-2)}
.detail{flex:none;width:clamp(304px,29%,380px);height:100%;min-height:0;overflow:auto;border-left:1px solid var(--hairline);background:var(--surface)}
.al-menu{position:fixed;z-index:3000;max-height:calc(100vh - 16px);width:min(228px,calc(100vw - 16px));display:flex;flex-direction:column;gap:2px;overflow:auto;background:var(--surface);color:var(--ink);padding:var(--sp-2);box-shadow:0 12px 42px color-mix(in srgb,var(--ink) 16%, transparent);border:1px solid var(--hairline);border-radius:var(--r-sm)}
.al-menu button,.al-menu label,.al-menu select,.al-menu b{font-size:var(--fs-sm);padding:var(--sp-2);gap:var(--sp-2);flex:none;color:var(--ink);outline-offset:-2px}
.al-menu b{border-bottom:1px solid var(--hairline)}
.al-tools{display:grid;flex:none;border-block:1px solid var(--hairline);padding-block:var(--sp-1)}
.al-tools small{color:var(--steel);padding:var(--sp-2)}
.al-tools button:disabled{opacity:.55;cursor:wait}
@container (max-width: 920px){.detail{position:absolute;right:0;top:0;z-index:10;max-width:100%;box-shadow:-8px 0 32px var(--hairline)}}
@container (max-width: 795px){.times,.codec{display:none}.row{grid-template-columns:32px minmax(120px,2fr) minmax(60px,1fr) 52px 94px}.switch :deep(svg){display:none}}
@container (max-width: 540px){.row .album{display:none}.row{grid-template-columns:30px minmax(68px,1fr) 48px 90px;gap:var(--sp-1)}.song-name b{font-size:var(--fs-sm)}.caption{gap:var(--sp-1)}.s-head,.s-tools{margin-bottom:var(--sp-1)}.acts .btn{padding-inline:var(--sp-2)}}
@container (max-width: 385px){.track .art,.row .clock{display:none}.row{grid-template-columns:28px minmax(50px,1fr) 90px}}
</style>
