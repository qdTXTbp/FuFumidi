<script setup>
import { computed } from 'vue';
import { t } from '../core/i18n.js';

const props = defineProps({ song: Object, format: String });
const rows = computed(() => [
  ['midi', 'MIDI', t('保留音符、变速、拍号、控制器和歌词。设备专用消息可能丢失。')],
  ['score', 'MusicXML', t('写入变速、拍号与起始音色，歌词按音符匹配。总谱省略鼓轨与标记。')],
  ['stems', t('音频分轨'), t('仅导出有音符的轨道，音色渲染为音频，无法编辑原始音符。')],
  ['video', t('视频成片'), t('画面与配乐合成，字幕无法作为独立歌词轨编辑。')],
  ['daw', 'DAWproject', t('保留音符、初始速度、初始拍号和标记。目标软件导入效果待验证。')],
]);
const omitted = computed(() => {
  const s = props.song;
  if (!s || !['score', 'parts', 'daw'].includes(props.format)) return [];
  const tracks = s.tracks || [];
  const items = [];
  if (props.format === 'daw' && s.tempoMap?.length > 1) items.push(t('后续变速'));
  if (props.format === 'daw' && s.sigMap?.length > 1) items.push(t('后续拍号'));
  if (tracks.some(tr => tr.ccs?.length || tr.events?.some(e => e.type === 'bend'))) items.push(t('控制器与弯音'));
  if (['score', 'parts'].includes(props.format) && tracks.some(tr => tr.isDrum && tr.notes?.length)) items.push(t('鼓轨音符'));
  if (props.format === 'daw' && tracks.some(tr => tr.events?.some(e => e.type === 'lyric' && e.text))) items.push(t('歌词事件'));
  if (props.format === 'score' && tracks.some(tr => tr.events?.some(e => (e.type === 'marker' || e.type === 'text') && e.text))) items.push(t('标记'));
  if (props.format === 'daw') {
    // DAWproject only writes Channel defaults; the mixer state (app.tracks vol/mute/pan) is not read.
    // Compose from existing translated words so no new i18n keys are required.
    items.push(t('混音台') + ' ' + t('音量') + '/' + t('声像') + '/' + t('静音') + ' → 1.0 / 0.5 / false');
    if (tracks.some(tr => tr && tr.program != null)) items.push(t('音色') + ' (program)');
  }
  return items;
});
</script>

<template>
  <details class="format-help small">
    <summary>
      {{ t('导出格式与限制') }}
      <span v-if="omitted.length"> · {{ (format === 'score' || format === 'parts') ? 'MusicXML' : 'DAWproject' }} {{ t('未写入') }} {{ omitted.join(' / ') }}</span>
    </summary>
    <dl>
      <div v-for="[id, name, info] of rows" :key="id" :class="{ current: id === format || (format === 'parts' && id === 'score') }">
        <dt>{{ name }}</dt><dd>{{ info }}</dd>
      </div>
    </dl>
  </details>
</template>

<style scoped>
.format-help { flex: none; line-height: 1.5; margin-block: var(--sp-1); }
summary { cursor: pointer; }
summary span { color: var(--t-warn, currentColor); }
dl { margin: var(--sp-2) 0; overflow: auto; max-height: 24vh; }
dl div { display: flex; flex-wrap: wrap; padding: var(--sp-1) var(--sp-2); gap: var(--sp-2); }
dt { flex: 0 0 8em; font-weight: 600; }
dd { flex: 1 1 14em; margin: 0; }
.current { background: color-mix(in srgb, var(--accent) 10%, transparent); }
</style>
