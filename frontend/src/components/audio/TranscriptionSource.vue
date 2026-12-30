<script setup>
import {computed,ref} from 'vue';
import {useListening} from '../../stores/listening.js';
import {usePlaylistStore} from '../../stores/playlist';
import {useAppStore} from '../../stores/app';
import {currentResult,recordingForTool} from '../../core/media-library/workflow.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props=defineProps({result:{type:Object,required:true}});
const app=useAppStore(), audio=useListening(), lists=usePlaylistStore();
const checking=ref(false);
const source=computed(()=>audio.byId.get(props.result.audioId));
const midi=computed(()=>app.midiSongs.find(m=>m.id===props.result.midiId));
const valid=computed(()=>currentResult(props.result,source.value,midi.value));
function addToList(event){
  const id=event.target.value;
  event.target.value='';
  if(!id)return;
  if(!midi.value || midi.value.meta?.fp!==props.result.midiVersion)
    return app.toast(t('MIDI 已更改，请重新选择'),'warn');
  if(!lists.playlists.some(p=>p.id===id))return app.toast(t('已删除的歌单'),'warn');
  lists.addToPlaylist(id,[midi.value.id]);
  app.toast(t('已加入歌单'),'ok');
}
function openLink(){
  audio.alignmentId=props.result.audioId;
  audio.prefs.selected=props.result.audioId;
  audio.prefs.tab='link';
  audio.browse('audio');
  app.setView('music');
}
async function align(){
  if(checking.value || !audio.ready || audio.locked)return;
  if(!valid.value)return app.toast(t('原音频或 MIDI 已变更，请重新关联'),'warn');
  const result=props.result;
  checking.value=true;
  try{
    const pairs=audio.links.filter(p=>p.audioId===result.audioId);
    const current=pairs.find(p=>p.midiId===result.midiId);
    const previous=pairs.find(p=>p.purposes.includes('viz'));
    if(current && !currentResult(current,source.value,midi.value)){
      app.toast(t('原音频或 MIDI 已变更，请重新关联'),'warn');
      return openLink();
    }
    if(!current || current!==previous){
      const msg=previous?t('更换可视化使用的 MIDI？练习和音游保持不变。'):
        t('将转录结果用于原音频的可视化？');
      if(!await app.confirmDialog({title:t('关联并校准'),msg}))return;
    }
    await recordingForTool(window.fuBridge?.formats,source.value);
    if(!valid.value || props.result!==result || app.view!=='transcode')return;
    if(!current || current!==previous){
      // A new score must not reset existing anchors or a game's selected score.
      const ok=audio.confirmLinks([{
        audioId:result.audioId,midiId:result.midiId,taskId:result.taskId,source:'transcription',
        anchors:current?.anchors,offsetSec:current?.offsetSec,usage:[...(current?.purposes||[]),'viz'],
      }]);
      if(!ok)return;
    }
    openLink();
  }catch(e){audio.notify(e);}
  finally{checking.value=false;}
}
</script>
<template>
  <select class="select-input tr-source-list" data-transcription-list :aria-label="t('加入 MIDI 歌单')"
    :disabled="checking" @change="addToList">
    <option value="">{{t('加入 MIDI 歌单')}}</option>
    <option v-for="list in lists.playlists" :key="list.id" :value="list.id">{{list.name}}</option>
  </select>
  <button type="button" data-transcription-link class="btn sm" :disabled="checking||!audio.ready||audio.locked"
    :title="[result.engine,result.model].filter(Boolean).join(' · ')" @click="align">
    <Icon name="merge" :size="13"/>{{t('关联并校准')}} · v{{result.version}}
  </button>
</template>
<style scoped>
.tr-source-list{max-width:min(15em,100%);min-width:0;padding:var(--sp-1) var(--sp-2);font-size:var(--fs-sm);height:28px}
</style>
