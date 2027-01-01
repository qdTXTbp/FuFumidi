// 模型中心「作曲」页签：ACE Music 组件下载卡（状态轮询 / 一键安装 / 取消 / 下载源 / 跳作曲页）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { I18N_MAP } from '../src/core/i18n.js';
import { I18N_JA } from '../src/core/i18n_ja.js';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(src + rel, 'utf8');

test('模型中心新增「作曲」页签并渲染 ACE 下载卡', () => {
  const view = read('views/ViewModels.vue');
  assert.ok(view.includes("id: 'ace'"), 'TABS 应有作曲页签');
  assert.ok(view.includes("AceComposeModels v-else-if=\"curTab === 'ace'\""), '应渲染 ACE 卡片');
  assert.ok(view.includes("import AceComposeModels from '../components/models/AceComposeModels.vue'"), '应导入卡片组件');
  assert.ok(/tb === 'ds' \|\| tb === 'rvc' \|\| tb === 'ace'/.test(view), '作曲页签不显示计数徽标');
});

test('ACE 下载卡：状态轮询、一键安装、取消、下载源与去作曲', () => {
  const card = read('components/models/AceComposeModels.vue');
  assert.ok(card.includes('bridge.ace.status()'), '应轮询 ace 状态');
  assert.ok(card.includes('bridge.ace.install('), '应触发安装');
  assert.ok(card.includes('bridge.ace.installCancel()'), '应支持取消');
  assert.ok(card.includes('source: source.value'), '安装应携带所选下载源');
  assert.ok(card.includes("path: '/transcode'") && card.includes("tab: 'compose'"), '去作曲应跳作曲页签');
  assert.ok(card.includes('value="auto"') && card.includes('value="modelscope"') && card.includes('value="huggingface"'), '三档下载源');
  assert.ok(card.includes('cancelInstall'), '安装中应可取消');
  assert.ok(card.includes('install.percent') || card.includes('progressPct'), '应展示安装进度');
  for (const key of ['cli', 'runtime', 'models']) assert.ok(card.includes(`key: '${key}'`), '组件三态：' + key);
  assert.ok(card.includes("running.value || busy.value || cancelling.value ? 1500 : 15000"), '安装中应加快状态轮询');
});

test('ACE 下载卡新文案在英日词典中都有翻译', () => {
  for (const key of [
    '去作曲', '服务运行中', '整曲作曲模型 · 写词成歌，支持翻唱与重编',
    '组件已就绪，去作曲页启动服务即可写歌',
    '模型约 8–13 GB，由 acemusic 从所选模型源下载；已下载的部分会保留，重试即续装。',
    '待安装', '待下载', '一键安装', '继续安装', '取消安装', '安装位置', '模型下载源',
    '自动选择源', '国内源 ModelScope', '国外源 Hugging Face', '使用本机已有环境',
  ]) {
    assert.ok(typeof I18N_MAP[key] === 'string' && I18N_MAP[key].trim(), 'EN missing ' + key);
    assert.ok(typeof I18N_JA[key] === 'string' && I18N_JA[key].trim(), 'JA missing ' + key);
  }
});
