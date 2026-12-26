<script setup>
import { computed, ref, watch } from 'vue';
import Icon from '../Icon.vue';
import RhythmVista from './RhythmVista.vue';
import RhythmDialog from './RhythmDialog.vue';
import RhythmDevices from './RhythmDevices.vue';
import { rhythm } from './useRhythm.js';
import { t } from '../../core/i18n.js';
import { usePlaylistStore } from '../../stores/playlist';
import { MODES, DEVICES, LEVELS, RULES, SOUNDS, clock, barAt, noteName } from '../../core/rhythm/score.js';
import { LIBRARY, AREAS } from '../../core/rhythm/repertoire.js';
import { label, MODE_ICONS } from '../../core/rhythm/labels.js';
import { saveFile } from '../../core/rhythm/package.js';
import { keyName, PAD_TEXT } from '../../core/rhythm/input.js';
import { forgetSong } from '../../core/rhythm/archive.js';
const r=rhythm(),o=r.o,playlists=usePlaylistStore();
const file=ref(null),deviceDialog=ref(false),query=ref(''),section=ref(r.official?'built':r.fixed?'built':'local');
const removing=ref(null),hands=ref(false),favs=ref(false),tempo=ref(0);
const origin=computed(()=>r.isAuto()?t('智能制谱'):r.fixed?t('作者谱面'):t('官方精编'));
const headline=computed(()=>r.official?t(r.chart?.title||r.official.title):r.music?.title);
const act=computed(()=>r.chart?.targets.find(x=>x.at>=o.from&&!x.route));
const measures=computed(()=>r.music?.bars.length||1);
const first=computed(()=>r.music?barAt(r.music,o.from).i+1:1);
const last=computed(()=>o.to?barAt(r.music,o.to-1).i+1:measures.value);
const canPractice=computed(()=>o.entry==='free');
const songList=computed(()=>{
  const term=query.value.trim().toLowerCase();
  const source=section.value==='built'?LIBRARY:section.value==='local'?r.local:
    r.app.songs.filter(x=>x.kind!=='audio'&&(!favs.value||playlists.favoriteIds.has(x.id)));
  return source.filter(x=>[x.name,x.title,x.style,x.style&&t(x.style),x.style&&t(x.title)].some(s=>s&&s.toLowerCase().includes(term)));
});
const modeTips={
  fall:'看音符落到亮线，对照四条轨道按键。长音按住到尾端。',
  perform:'接手旋律，跟着音名弹奏。可只看节奏，也能单独考查音高。',
  conduct:'跟随指挥棒给出起拍、重音与收拍，让不同声部依次进入。',
  story:'先听节奏，再回应乐句。上一段的表现会改变接下来的路线。'
};
const soundTips={
  follow:'乐曲完整播放，按键只决定成绩。',live:'目标音交给你，漏弹时伴奏继续。',
  wait:'音乐会停在目标音，等你按对再继续。',assist:'漏音时轻声补奏，补奏不算命中。'
};
const ruleTips={rhythm:'按轨道跟拍，音高自动校正。',dual:'分别评估节奏和音高，错音保留节奏分。',strict:'音高和时机都正确才算命中。'};
const entryTips={free:'可选段、变速或循环练习',ranked:'固定路线 · 按相同规则排名',voyage:'整曲过关可点亮海图'};
const hotkey=computed(()=>{
  if(o.device==='midi')return o.mode==='perform'&&o.rule!=='rhythm'?t('实际音高'):'C D E F';
  if(o.device==='pad')return PAD_TEXT.slice(0,4).join(' ');
  if(o.device==='keyboard')return o.mode==='perform'&&o.rule!=='rhythm'?'Z … M / Q … I':r.keys.map(keyName).join(' ');
  return t('点击对应轨道');
});
const levels=computed(()=>LEVELS.filter(x=>(x!=='adaptive'||o.entry!=='ranked')&&(x!=='original'||o.entry!=='voyage')));
watch(()=>r.music,()=>{tempo.value=r.music?.manualBpm||0;if(r.official)section.value='built';},{immediate:true});
function itemClick(row){
  if(section.value==='built')r.song(row);
  else if(section.value==='local')r.localSong(row);
  else r.fromPlayer(row);
}
function chooseFile(e){
  const item=e.target.files?.[0];e.target.value='';
  if(item){section.value='local';query.value='';r.uploaded(item);}
}
function entry(key){
  if(key==='voyage'&&(!r.official||r.customAuto||o.entry==='voyage')){
    r.setTab('world');return;
  }
  r.setEntry(key);
}
async function erase(){
  const item=removing.value;removing.value=null;
  await forgetSong(item.key);
  r.local=r.local.filter(x=>x.key!==item.key);
  if(r.music?.key===item.key&&!r.fixed)await r.song(LIBRARY[0]);
}
function segment(key,val){
  const i=key==='a'?Math.max(1,Math.min(+val||1,measures.value)):first.value;
  const j=key==='b'?Math.min(measures.value,Math.max(1,+val||1)):last.value;
  r.speedSection(Math.min(i,j)-1,Math.max(i,j)-1);
}
</script>
<template>
  <section class="rh-library">
    <div class="rh-row rh-entry">
      <div class="rh-seg" v-slide-tabs>
        <button v-for="x in ['free','ranked','voyage']" :key="x" :aria-pressed="o.entry===x" @click="entry(x)">
          <Icon :name="x==='free'?'music':x==='ranked'?'target':'spark'" :size="15"/>{{label(x)}}
        </button>
      </div>
      <span class="rh-hint">{{t(entryTips[o.entry])}}</span>
      <button class="rh-btn text rh-push" @click="r.setTab('world')"><Icon name="spark" :size="15"/>{{t('主线')}} {{r.map.main}}/12 <span class="rh-hint">{{t('探索')}} {{r.map.all}}/48</span><Icon name="forward" :size="14"/></button>
    </div>
    <div class="rh-song-grid">
      <aside class="rh-browser rh-box">
        <div class="rh-row">
          <h3>{{t('曲库')}}</h3>
          <input type="file" hidden ref="file" accept=".mid,.midi,.kar,.rmi" @change="chooseFile">
          <button class="rh-btn soft rh-push" @click="file.click()"><Icon name="import" :size="15"/>{{t('导入 MIDI')}}</button>
        </div>
        <div class="rh-seg compact" v-slide-tabs>
          <button v-for="[id,name] in [['built','官方'],['local','已导入'],['player','资料库']]" :key="id"
            :aria-pressed="section===id" @click="section=id;query=''">{{t(name)}}</button>
        </div>
        <div class="rh-row rh-search">
          <Icon name="search" :size="14"/><input type="search" :placeholder="t('搜索曲名或风格')" v-model="query" :aria-label="t('搜索')">
          <button v-if="section==='player'" class="rh-btn text icon" :title="t('仅收藏')" :aria-pressed="favs" @click="favs=!favs"><Icon name="heart" :size="15"/></button>
        </div>
        <div class="rh-song-list">
          <div v-for="(row,i) in songList" :key="row.id||row.key" class="rh-song-line">
            <button class="rh-song" :aria-pressed="section==='built'?r.official?.id===row.id:r.music?.key===row.key" @click="itemClick(row)">
              <div v-if="row.style" class="rh-cover"><RhythmVista :scene="row.scene"/><b>{{String(row.i+1).padStart(2,'0')}}</b></div>
              <div v-else class="rh-cover simple"><Icon name="music" :size="17"/></div>
              <div class="rh-trunc"><strong>{{row.style?t(row.title):row.title||row.name}}</strong>
                <small v-if="row.style">{{t(row.style)}} · {{row.bpm}} BPM</small>
                <small v-else-if="section==='local'">{{clock(row.length)}} · {{row.count.toLocaleString()}} {{t('个音符')}}</small>
                <small v-else>{{row.id===r.app.currentId?t('当前曲目'):'MIDI'}}</small>
              </div>
              <span v-if="row.style&&r.map.ways[row.i].length" class="rh-push rh-mono">{{r.map.ways[row.i].length}}/4</span>
            </button>
            <button v-if="section==='local'" class="rh-btn text icon" :title="t('移除曲目')" @click="removing=row"><Icon name="trash" :size="14"/></button>
          </div>
          <div class="rh-empty" v-if="!songList.length">{{query?t('没有匹配的曲目'):t('导入一个 MIDI 开始演奏')}}</div>
        </div>
      </aside>
      <main class="rh-setup" v-if="r.music" :aria-busy="r.loading||r.preparing">
        <div class="rh-banner">
          <RhythmVista :scene="r.base?.scene||r.official?.scene||'sky'"/>
          <div class="rh-banner-shade"></div>
          <div class="rh-banner-front">
            <small><i></i> {{r.official?t(AREAS[r.official.area][0])+'  /  '+String(r.official.i+1).padStart(2,'0'):r.fixed?.author||'MIDI'}}　·　{{origin}}</small>
            <h1 :title="headline">{{headline}}</h1>
            <span class="rh-facts">{{r.official?t(r.official.style)+'　·　':''}}{{Math.round(r.music.bpm)}} BPM　·　{{r.official?.meter||(r.music.bars[0].num+'/'+r.music.bars[0].den)}}　·　{{clock(r.music.length)}}</span>
          </div>
          <button class="rh-round" @click="r.audition()" :disabled="!r.chart" :title="r.listening?t('停止试听'):t('试听')" :aria-label="r.listening?t('停止试听'):t('试听')">
            <Icon :name="r.listening?'stop':'play'" :size="22"/>
          </button>
          <div class="rh-cover-progress" :style="{width:100*r.auditionAt/r.music.length+'%'}"></div>
        </div>

        <div class="rh-quad">
          <button v-for="x in MODES" :key="x" :disabled="!!r.fixed&&!r.customAuto&&x!==r.fixed.mode"
            :aria-pressed="o.mode===x" @click="r.setMode(x)" :title="t(modeTips[x])">
            <Icon :name="MODE_ICONS[x]" :size="18"/>{{label(x)}}
            <Icon v-if="r.official&&r.map.ways[r.official.i].includes(x)" name="check" :size="13"/>
          </button>
        </div>
        <div class="rh-objective">
          <div><b>{{t('本关目标')}}</b> {{r.base?.description?(r.official?t(r.base.description):r.base.description):t(modeTips[o.mode])}}</div>
          <span v-if="r.chart">{{label('accuracy')}} ≥ {{r.chart.goal}}%</span>
        </div>
        <div class="rh-settings">
          <label>{{t('难度')}}<select v-model="o.level">
            <option v-for="x in levels" :key="x" :value="x">{{x==='original'&&r.fixed&&!r.customAuto?t('作者原版'):label(x)}}</option>
          </select></label>
          <label>{{t('输入设备')}}<select v-model="o.device"><option v-for="x in DEVICES" :key="x" :value="x">{{label(x)}}</option></select></label>
          <label>{{t('声音反馈')}}<select v-model="o.sound" :title="t(soundTips[o.sound])">
            <option v-for="x in SOUNDS" :key="x" :value="x" :disabled="o.entry==='ranked'&&['wait','assist'].includes(x)">{{label(x)}}</option>
          </select></label>
          <label v-if="o.mode==='perform'">{{t('演奏判定')}}<select v-model="o.rule" :title="t(ruleTips[o.rule])">
            <option v-for="x in RULES" :key="x" :value="x">{{label(x)}}</option></select>
          </label>
          <label v-else>{{t('速度')}}<select v-model.number="o.speed" :disabled="o.entry==='ranked'">
            <option v-for="x in [.25,.5,.75,.9,1,1.1,1.25,1.5,2]" :key="x" :value="x">{{x}}×</option>
          </select></label>
        </div>
        <div class="rh-launch">
          <button class="rh-btn text rh-input" @click="deviceDialog=true">
            <Icon name="kbd" :size="17"/><strong>{{hotkey}}</strong><span>{{t('按键与校准')}}</span>
          </button>
          <button v-if="!r.chart&&!r.preparing&&!r.loading" class="rh-btn rh-push" @click="r.build()"><Icon name="refresh" :size="15"/>{{t('重新生成谱面')}}</button>
          <button v-else class="rh-btn rh-push" :disabled="!r.chart" @click="r.launch({preview:true,options:{auto:true,loop:false}})">
            <Icon name="eye" :size="16"/>{{t('演示')}}
          </button>
          <button class="rh-btn primary play" :disabled="!r.chart||r.loading||r.preparing" @click="o.device==='midi'&&!r.midiId?deviceDialog=true:r.launch()">
            <Icon name="play" :size="17"/>{{o.loop?t('循环练习'):o.entry==='ranked'?t('开始挑战'):t('开始演奏')}}
          </button>
        </div>
        <div class="rh-hint">{{t(soundTips[o.sound])}} {{o.mode==='perform'?t(ruleTips[o.rule]):''}}</div>
        <div class="rh-feedback" v-if="o.level==='original'&&r.isAuto()">{{t('保留每个原音。密集和弦可能超过设备或双手的操作能力。')}}</div>
        <div class="rh-feedback" v-if="r.stats.peak*o.speed>12||r.stats.chord>4">{{t('这段很密，可改用入门难度、选择单个声部或放慢速度。')}}</div>
        <div class="rh-strip" v-if="r.chart">
          <span>{{(r.stats.total||0).toLocaleString()}} {{t('个动作')}}</span>
          <span>{{t('最密一秒')}} {{r.stats.peak}}</span><span>{{t('同时按键')}} {{r.stats.chord}}</span>
          <span v-if="r.stats.extra">{{t('纯动作')}} {{r.stats.extra}}</span>
          <span v-if="r.chart.variant">{{t('专属谱')}}</span><span v-else-if="r.chart.adapted">{{t('已适配')}}</span>
          <span class="rh-push" v-if="act&&o.mode==='perform'&&!act.extra">{{t('首音')}} {{noteName(act.pitch)}}</span>
        </div>
        <details class="rh-fold" :open="r.isAuto()">
          <summary>{{t('声部与制谱')}} <span>{{r.music.stems.length}} {{t('个声部')}} · {{r.music.notes.length.toLocaleString()}} {{t('个音符')}}</span></summary>
          <div class="rh-flow">
            <label v-if="r.fixed||r.official" class="rh-check"><input type="checkbox" :checked="r.customAuto" @change="r.autoVersion($event.target.checked)">{{t('使用同曲自动谱')}}</label>
            <div class="rh-row" v-if="r.music.sequences>1&&!r.fixed">
              <label>{{t('独立乐段')}} <select :value="r.music.sequence" @change="r.reparse({sequence:+$event.target.value})">
                <option v-for="i in r.music.sequences" :key="i" :value="i-1">{{i}}</option></select></label>
            </div>
            <div class="rh-row" v-if="r.isAuto()">
              <select v-model="o.track" :aria-label="t('声部')">
                <option :value="-1">{{o.mode==='perform'&&o.level!=='original'?t('自动选择主奏'):t('全部声部')}}</option>
                <option v-for="s in r.music.stems" :key="s.track" :value="s.track">{{s.track===r.music.lead?'★ ':''}}{{s.name||s.track+1}} · {{s.size}}</option>
              </select>
              <button class="rh-btn" :disabled="!r.chart" @click="r.audition('track',o.track<0?r.music.lead:o.track)">{{r.listening.startsWith('track')?t('停止试听'):t('独奏试听')}}</button>
              <template v-if="o.level!=='original'">
                <label class="rh-check" v-if="o.mode!=='perform'"><input type="checkbox" v-model="o.expand">{{t('智能扩展')}}</label>
                <label>{{t('自动编曲')}} <select v-model="o.arrange"><option v-for="x in ['off','rhythm','bass','full']" :key="x" :value="x">{{label(x==='rhythm'?'drums':x)}}</option></select></label>
              </template>
            </div>
            <div class="rh-row" v-else>
              <button v-for="s in r.music.stems.slice(0,16)" :key="s.track" class="rh-btn" :aria-pressed="r.listening==='track'+s.track" @click="r.audition('track',s.track)">
                <Icon :name="r.listening==='track'+s.track?'stop':'play'" :size="12"/>{{s.name||s.track+1}} · {{s.size}}
              </button>
            </div>
            <div v-if="r.isAuto()&&o.arrange!=='off'&&o.level!=='original'" class="rh-row">
              <button v-for="[id,name] in [['raw','原曲'],['mix','编曲试听']]" :key="id" class="rh-btn" @click="r.audition(id)"><Icon :name="r.listening===id+'-1'?'stop':'play'" :size="14"/>{{t(name)}}</button>
              <span class="rh-hint">{{t('新增伴奏')}} +{{r.chart?.extras.length||0}} · {{t('只用于本关，原曲保持不变')}}</span>
            </div>

            <div class="rh-row rh-hint">
              <span>{{t('原曲')}} · {{t('最密一秒')}} {{r.music.peak}} · {{t('最大和弦')}} {{r.music.chord}}</span>
              <span>{{t('变速')}} {{r.music.tempoChanges}} · {{t('变拍')}} {{r.music.sigChanges}}</span>
              <span v-if="r.music.timed">SMPTE</span>
              <span v-if="r.official">© FuFumidi</span>
            </div>
            <div class="rh-row" v-if="!r.official&&!r.fixed">
              <label>{{t('手动标拍')}} <input class="rh-num" type="number" min="0" max="400" v-model.number="tempo"> BPM</label>
              <button class="rh-btn" :disabled="tempo!==0&&(tempo<20||tempo>400)" @click="r.reparse({manualBpm:tempo})">{{t('应用')}}</button>
              <span class="rh-hint">{{t('填 0 恢复原速度图')}}</span>
            </div>
            <p v-if="r.base?.staging" class="rh-hint">{{t(r.base.staging)}}</p>
          </div>
        </details>
        <details class="rh-fold" v-if="canPractice">
          <summary>{{t('练习范围')}}<span>{{first}}–{{last}} / {{measures}} · {{o.speed}}×</span></summary>
          <div class="rh-flow">
            <div class="rh-row">
              <label>{{t('起始小节')}} <input type="number" class="rh-num" :value="first" min="1" :max="measures" @change="segment('a',$event.target.value)"></label>
              <label>{{t('结束小节')}} <input type="number" class="rh-num" :value="last" min="1" :max="measures" @change="segment('b',$event.target.value)"></label>
              <label class="rh-check"><input type="checkbox" v-model="o.loop">{{t('循环')}}</label>
              <button class="rh-btn text" @click="o.from=o.to=0;o.loop=false">{{t('恢复全曲')}}</button>
            </div>
            <div class="rh-row">
              <label>{{t('速度')}} <input type="range" min="0.25" max="2" step=".05" v-model.number="o.speed"> {{o.speed}}×</label>
              <label v-if="o.mode==='perform'&&o.rule!=='rhythm'" class="rh-check"><input type="checkbox" v-model="o.sameOctave">{{t('允许同名音跨八度')}}</label>
            </div>
          </div>
        </details>
        <div class="rh-row">
          <button class="rh-btn text" @click="r.draft()" :disabled="!r.base||r.loading"><Icon name="edit" :size="15"/>{{t('复制到工坊')}}</button>
          <button v-if="r.official" class="rh-btn text" @click="r.safe(()=>saveFile(r.official.title+'.mid',r.bytes))()"><Icon name="download" :size="15"/>{{t('保存 MIDI')}}</button>
          <button class="rh-btn text rh-push" @click="hands=!hands"><Icon name="help" :size="15"/>{{t('怎么玩')}}</button>
        </div>
      </main>
      <div v-else class="rh-empty"><button class="rh-btn" @click="r.song(LIBRARY[0])">{{t('重新载入曲库')}}</button></div>
    </div>
    <RhythmDevices v-if="deviceDialog&&r.active" @close="deviceDialog=false"/>
    <RhythmDialog v-if="removing&&r.active" :title="t('移除曲目')" @close="removing=null">
      <p>{{removing.title}}</p><p>{{t('只移除音游中的副本。关联的谱面与回放会保留，再导入原曲后可继续使用。')}}</p>
      <div class="rh-row"><button class="rh-btn" @click="removing=null">{{t('取消')}}</button><button class="rh-btn primary rh-push" @click="r.safe(erase)()">{{t('移除')}}</button></div>
    </RhythmDialog>
    <RhythmDialog v-if="hands&&r.active" :title="t('怎么玩')" @close="hands=false">
      <p><b>{{t('操作')}}</b>　{{t('音符碰到亮线时按下，带尾音符按住至尾端。金色标记重音或关键动作。')}}</p>
      <p v-for="m in MODES" :key="m"><b>{{label(m)}}</b>　{{t(modeTips[m])}}</p>
      <p>{{t('按空格或 Esc 暂停。暂停时可以调整音量和反馈，自动演示不计成绩。')}}</p>
      <button class="rh-btn primary" @click="hands=false;deviceDialog=true">{{t('按键与校准')}}</button>
    </RhythmDialog>
  </section>
</template>
