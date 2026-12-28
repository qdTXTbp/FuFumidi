import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'vue/compiler-sfc';

function component(name) {
  const file = new URL('../src/components/' + name + '.vue', import.meta.url);
  const { descriptor, errors } = parse(readFileSync(file, 'utf8'), { filename: file.pathname });
  assert.deepEqual(errors, []);
  return descriptor;
}

function byClass(node, name) {
  const classes = node.props?.find(prop => prop.name === 'class')?.value?.content || '';
  const matches = classes.split(/\s+/).includes(name) ? [node] : [];
  return matches.concat((node.children || []).flatMap(child => byClass(child, name)));
}

test('混音台通过轨道对象显示选择器，不能把第一轨序号 0 当成未选择', () => {
  const { template, scriptSetup } = component('PlayerBar');
  const [picker] = byClass(template.ast, 'mx-instr-mask');
  assert.match(scriptSetup.content, /instrumentFor\.value\s*===\s*null\s*\?\s*null\s*:\s*state\.tracks\[instrumentFor\.value\]/);
  assert.equal(picker.props.find(prop => prop.name === 'if')?.exp.content, 'instrumentTrack');
  assert.match(template.content, /@click="instPicked\(instrumentFor, it.program\)"/);
  assert.match(template.content, /@click="instReset\(instrumentFor\)"/);
});

test('音色选择器保持在混音弹窗内，脱离单轨卡片的高度限制', () => {
  const mixer = byClass(component('PlayerBar').template.ast, 'mx-overlay').find(node => byClass(node, 'mix-track').length);
  assert.equal(byClass(mixer, 'mx-instr-mask').length, 1);
  for (const card of byClass(mixer, 'mx-card')) assert.equal(byClass(card, 'mx-instr-mask').length, 0);
});

test('卷帘参数和标签同组换行', () => {
  const groups = byClass(component('viz/RollPreview').template.ast, 'roll-control').map(node => node.loc.source);
  for (const id of ['rollBpm', 'rollPx', 'rollRow', 'rollHl']) {
    assert.ok(groups.some(group => group.includes('for="' + id + '"') && group.includes('id="' + id + '"')), id);
  }
});

test('音频播放和 MIDI 统计分开显示，速度倍率提交给播放器', () => {
  const view = component('../views/ViewPlay');
  const play = view.template;
  assert.match(view.styles[0].content, /\.page\s*\{[^}]*width:\s*100%/);
  const [audio] = byClass(play.ast, 'audio-preview');
  assert.equal(audio.props.find(prop => prop.name === 'else-if')?.exp.content, 'state.isAudio');
  assert.match(audio.loc.source, /state\.totalStr/);
  assert.doesNotMatch(audio.loc.source, /stats|BPM/);
  assert.match(play.content, /<template v-else-if="stats">\s*<PianoRoll/);
  const { template, scriptSetup } = component('PlayerBar');
  assert.equal(byClass(template.ast, 'pb-bpm')[0].props.find(prop => prop.name === 'if')?.exp.content, '!isAudio');
  assert.doesNotMatch(template.content, /v-model\.number="state.tempo"/);
  assert.match(scriptSetup.content, /setTempo\(input\.valueAsNumber\)/);
});

test('音频调速不重载、不跳转，MIDI 暂停时先同步时钟再保存断点', () => {
  const source = readFileSync(new URL('../src/stores/app.ts', import.meta.url), 'utf8');
  const rate = source.match(/function setLibraryAudioRate\b[^]*?\n\}/)?.[0];
  assert.match(rate, /el\.playbackRate\s*=\s*rate/);
  assert.match(rate, /el\.preservesPitch\s*=\s*true/);
  assert.doesNotMatch(rate, /el\.(?:src|currentTime|load|play|pause)\b/);
  const pause = source.match(/player\.pause\(\);[^]*?this\.saveResumePos\(\);/)?.[0];
  assert.match(pause, /this\.curSec\s*=\s*player\.currentSec\(\)/);
  assert.match(pause, /this\.progress\s*=.*player\.currentTick\(\)/);
});
