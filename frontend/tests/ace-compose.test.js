import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createAceProgress, applyAceEvent, isAceFinalStatus, ACE_TERMINAL_STATUSES, estimateAcePercent, stripLyricTimestamps,
} from '../src/core/ace/events.js';
import { AcePcmPlayer, decodePcm } from '../src/core/ace/player.js';
import { STARTERS, startersFrom } from '../src/core/ace/starters.js';
import { CREATE_TABS } from '../src/core/workspace_tabs.js';
import { I18N_MAP } from '../src/core/i18n.js';
import { I18N_JA } from '../src/core/i18n_ja.js';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(src + rel, 'utf8');
const rootRead = (rel) => readFileSync(fileURLToPath(new URL('../../' + rel, import.meta.url)), 'utf8');

test('ACE 事件归约：状态/元数据/阶段/音频/错误都落到进度对象，未知事件忽略', () => {
  const p = createAceProgress();
  applyAceEvent(p, { seq: 1, event: 'status', status: 'running', seed: 42, elapsed: 0 });
  applyAceEvent(p, { seq: 10, event: 'metadata', elapsed: 1.5, metadata: { bpm: 118, keyscale: 'A major', duration: 150 } });
  applyAceEvent(p, { seq: 23, event: 'lm_progress', stage: 'music', tokens: 320 });
  applyAceEvent(p, { seq: 24, event: 'audio', start: 0, end: 215040, sample_rate: 48000 });
  applyAceEvent(p, { seq: 25, event: 'audio', start: 0, end: 100, sample_rate: 48000 });
  applyAceEvent(p, { seq: 26, event: 'future_unknown', foo: 1 });
  applyAceEvent(p, { seq: 27, event: 'warning', message: 'slow' });
  assert.equal(p.seq, 27);
  assert.equal(p.status, 'running');
  assert.equal(p.seed, 42);
  assert.equal(p.metadata.bpm, 118);
  assert.equal(p.stage, 'music');
  assert.equal(p.tokens, 320);
  assert.equal(p.audioEnd, 215040, 'audio.end 只能增大');
  assert.equal(p.sampleRate, 48000);
  assert.equal(p.warning, 'slow');
  assert.equal(isAceFinalStatus('running'), false);
  assert.equal(isAceFinalStatus('complete'), true);
  // paused 不是终态：恢复生成后事件还会继续来，轮询不能停（2027-01-01 实机回归）。
  assert.equal(isAceFinalStatus('paused'), true, 'paused 仍算「有半成品」');
  assert.ok(!ACE_TERMINAL_STATUSES.includes('paused'), '事件轮询不得把 paused 当终态');
  assert.deepEqual([...ACE_TERMINAL_STATUSES].sort(), ['complete', 'failed', 'stopped']);
  const view = read('views/ViewCompose.vue');
  assert.ok(view.includes('ACE_TERMINAL_STATUSES.includes(st)'), '轮询结束条件必须用终态集合');
  assert.ok(view.includes("st === 'paused' || st === 'pausing'"), '暂停期间保持轮询');
  assert.ok(view.includes('catch (e)') && /任何异常（网络抖动、解析失败）都不允许杀死轮询链路/.test(view), 'pollOnce 必须容错');
  assert.equal(estimateAcePercent(p, 150), Math.round((215040 / 48000 / 150) * 100));
  p.status = 'complete';
  assert.equal(estimateAcePercent(p, 150), 100);
  applyAceEvent(p, { event: 'error', message: 'boom' });
  assert.equal(p.error, 'boom');
  const stage = createAceProgress();
  applyAceEvent(stage, { event: 'lm_progress', stage: 'abc', tokens: 9 });
  assert.equal(stage.stageKey, 'abc');
  assert.equal(estimateAcePercent(stage, 0), 14);
});

test('歌词时间戳剥离：LRC 时间标签与行内标签被去掉，段落标签保留', () => {
  const lrc = '[00:12.34] [Verse]\n[00:14.50] Hello <00:15.00>world\n[00:16.20] \n[00:18.00] [Chorus]\n[00:20.10] La la\n';
  assert.equal(stripLyricTimestamps(lrc), '[Verse]\nHello world\n\n[Chorus]\nLa la');
  assert.equal(stripLyricTimestamps(''), '');
});

test('AcePcmPlayer 无 AudioContext 时安全降级', () => {
  const p = new AcePcmPlayer();
  assert.equal(p.playing, false);
  assert.equal(p.ensure(), null);
  assert.equal(p.enqueue(new Uint8Array(8)), false);
  p.stop();
  p.close();
});

test('PCM 时间轴播放器：解帧、峰值表、时长与重置（无需 AudioContext）', () => {
  const frames = 48000;
  const inter = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    inter[i * 2] = i < 24000 ? 0.25 : -0.75;
    inter[i * 2 + 1] = i < 24000 ? 0.25 : -0.75;
  }
  const body = inter.buffer;
  const { left, right } = decodePcm(body);
  assert.equal(left.length, frames);
  assert.equal(right.length, frames);
  assert.ok(Math.abs(left[100] - 0.25) < 1e-6);
  assert.ok(Math.abs(right[30000] + 0.75) < 1e-6);
  assert.equal(decodePcm(new Uint8Array(4)).left.length, 0);

  const p = new AcePcmPlayer();
  p.append(left, right, 0);
  assert.equal(p.durationSeconds, 1);
  assert.ok(Math.abs(p.peakAt(0.1) - 0.25) < 1e-6);
  assert.ok(Math.abs(p.peakRange(0.6, 0.8) - 0.75) < 1e-6);
  // 追加到后续时间轴位置，时长取最大值
  p.append(left.subarray(0, 4800), right.subarray(0, 4800), 48000 * 2);
  assert.equal(p.durationSeconds, 2.1);
  assert.equal(p.currentSeconds, 0);
  p.seek(1.5);
  assert.ok(Math.abs(p.currentSeconds - 1.5) < 0.01);
  p.seek(999);
  assert.ok(Math.abs(p.currentSeconds - 2.1) < 0.01);
  p.reset();
  assert.equal(p.durationSeconds, 0);
  assert.equal(p.peakRange(0, 2.1), 0);
  p.close();
});

test('官方起手式灵感：21 条三组，startersFrom 轮换取 3 条', () => {
  assert.equal(STARTERS.length, 21);
  assert.deepEqual([...new Set(STARTERS.map((s) => s.group))], ['vocal', 'instrumental', 'experiment']);
  const first = startersFrom(0, 3).map((s) => s.id);
  const next = startersFrom(3, 3).map((s) => s.id);
  assert.equal(first.length, 3);
  assert.notDeepEqual(first, next);
  assert.deepEqual(startersFrom(STARTERS.length, 3).map((s) => s.id), first, '轮回应回到开头');
  assert.ok(STARTERS.some((s) => s.lyrics && s.lyrics.includes('[Verse]')));
});

test('创作页签新增「作曲」，视图映射与标题契约一致', () => {
  const tab = CREATE_TABS.find((x) => x.id === 'compose');
  assert.ok(tab, 'CREATE_TABS 缺少 compose');
  assert.equal(tab.label, '作曲');
  assert.equal(tab.ic, 'spark');
  const transcode = read('views/ViewTranscode.vue');
  assert.match(transcode, /compose:\s*defineAsyncComponent\(\(\) => import\('\.\/ViewCompose\.vue'\)\)/);
  const view = read('views/ViewCompose.vue');
  assert.ok(view.includes('<CreationHeading tab="compose"'));
  assert.ok(!view.includes('<iframe'), '不使用 iframe 嵌套 ACE 网页');
  assert.ok(!/\bfetch\s*\(/.test(view), '渲染进程不直连 127.0.0.1:23765，全部走主进程桥接');
});

test('主进程桥接与 preload 暴露 ace 命名空间', () => {
  const preload = rootRead('preload.js');
  for (const name of ['status', 'config', 'install', 'installCancel', 'pickExisting', 'useExisting', 'pickPath', 'start', 'stop', 'create', 'session', 'sessions', 'events', 'control', 'retake', 'update', 'remove', 'score', 'examples', 'prompts', 'cover', 'pcm', 'exportAudio', 'saveAudio', 'importAudio', 'exportScore', 'uploadAudio', 'uploadFile']) {
    assert.match(preload, new RegExp('\\b' + name + ':'), 'preload.ace 缺少 ' + name);
  }
  for (const ch of ['ace:status', 'ace:create', 'ace:events', 'ace:pcm', 'ace:import-audio', 'ace:export-score', 'ace:install', 'ace:install-cancel', 'ace:pick-existing', 'ace:use-existing', 'ace:pick-path', 'ace:upload-file']) {
    assert.ok(preload.includes("'" + ch + "'"), '缺少 IPC 通道 ' + ch);
  }
  const main = rootRead('main.js');
  assert.match(main, /registerAceMusicIpc\(\{/);
  const mod = rootRead('main/ace-music.js');
  assert.ok(existsSync(fileURLToPath(new URL('../../main/ace-music.js', import.meta.url))));
  assert.match(mod, /function isLoopbackHost/);
  assert.match(mod, /function sanitizeCreate/);
  assert.match(mod, /function normalizeEndpoint/);
  assert.ok(!mod.includes('exec('), '不通过 shell 拼接命令');
  const ipc = rootRead('frontend/src/types/ipc.ts');
  assert.match(ipc, /ace\?: \{/);
});

test('新文案在英日词典中都有翻译', () => {
  for (const key of ['作曲', '作曲台', 'ACE 作品库', '导入音频曲库', '送入转录', 'MIDI 乐谱入库', '服务就绪', '按底稿重新编曲', '打开成曲', '查看进度', '一键安装', '继续安装', '正在安装 ACE Music 组件', '取消安装', '模型下载源', '安装位置', '作曲组件', '使用本机已有安装', '校验通过', '校验未通过', '使用此安装', '已启用本机已有的 ACE Music 安装', '用一句话，刻一张唱片', '从这里重唱', '生成翻唱', '波形时间轴', '纯音乐', '换一批灵感', '风格描述', '更多控制 · 语言 / BPM / 种子']) {
    assert.ok(typeof I18N_MAP[key] === 'string' && I18N_MAP[key].trim(), 'EN missing ' + key);
    assert.ok(typeof I18N_JA[key] === 'string' && I18N_JA[key].trim(), 'JA missing ' + key);
  }
});

test('应用内安装界面：缺失时展示组件状态与一键安装，安装中显示进度并可取消', () => {
  const view = read('views/ViewCompose.vue');
  assert.ok(view.includes('bridge.install('), '作曲页应调用应用内安装桥');
  assert.ok(view.includes('bridge.installCancel()'), '作曲页应能取消安装');
  assert.ok(view.includes('installNeeds'), '应展示缺失的安装组件');
  assert.ok(view.includes('installPct'), '安装中应展示进度百分比');
  assert.ok(view.includes('模型下载源'), '应可选择模型下载源');
  assert.ok(view.includes('bridge.pickExisting()'), '应能手动选择本机已有安装目录');
  assert.ok(view.includes('bridge.useExisting('), '校验通过后应能启用已有安装');
  assert.ok(view.includes('bridge.pickPath('), '服务设置里应能选择并校验路径');
  assert.ok(view.includes('existingCheck'), '应展示已有安装的校验结果');
  const main = rootRead('main.js');
  assert.match(main, /registerAceMusicIpc\(\{[\s\S]*?FastDL:/);
  const tc = read('components/TaskCenter.vue');
  assert.ok(tc.includes("aceInstall: '作曲组件'"), '任务中心应识别安装任务');
  const installMod = rootRead('main/ace-install.js');
  assert.ok(installMod.includes('function inspectModels'));
  assert.ok(installMod.includes('function runtimeReady'));
  assert.ok(installMod.includes('parseSha256'));
});

test('官方原版功能对齐：波形/时间轴、重唱、翻唱、乐谱复制、格式下载、纯音乐、上传与舞台布局', () => {
  const view = read('views/ViewCompose.vue');
  assert.ok(view.includes("import AceWaveform from '../components/ace/AceWaveform.vue'"));
  assert.ok(view.includes('<AceWaveform'), '舞台应包含波形时间轴');
  assert.ok(view.includes('@seek="onSeek"'), '波形应支持点击/拖拽定位');
  assert.ok(view.includes('bridge.retake('), '应支持从这里重唱');
  assert.ok(view.includes('bridge.score(') && view.includes('score.abc'), '翻唱应沿用当前曲谱');
  assert.ok(view.includes('navigator.clipboard.writeText'), '乐谱面板应支持复制 ABC');
  assert.ok(view.includes('AUDIO_FORMATS') && view.includes("saveAudioAction(current.id"), '应支持 FLAC/MP3/WAV 下载');
  assert.ok(view.includes('v-model="instrumental"') || view.includes('instrumental = !instrumental'), '应支持纯音乐开关');
  assert.ok(view.includes('bridge.uploadFile()'), '作品库应支持直接上传音频文件');
  assert.ok(view.includes('bridge.saveAudio(id, title || \'\', format)'), '保存音频应带格式');
  assert.ok(view.includes('ace-meta-grid'), '应展示 BPM/调式/拍号/人声元数据');
  assert.ok(view.includes('aria-label="作曲"'), '作曲面板应带语义标签');
  const wave = read('components/ace/AceWaveform.vue');
  assert.ok(wave.includes('peakRange'), '波形应读取播放器峰值表');
  assert.ok(wave.includes('onPointerUp') && wave.includes("emit('seek'"), '拖拽释放后提交定位');
  const main = rootRead('main/ace-music.js');
  assert.match(main, /\/api\/launch/);
  assert.match(main, /wrap\('ace:upload-file'/);
  assert.match(main, /const fmt = AUDIO_FORMATS\.has\(format\)/);
});

test('与 FuFumidi 深度融合：任务中心登记、成曲回跳、退出随应用关闭服务', () => {
  const tc = read('components/TaskCenter.vue');
  assert.ok(tc.includes("ace: '作曲'"), '任务中心应识别 ace 任务类型');
  assert.ok(tc.includes("it.kind === 'ace'"), '任务中心应提供查看进度 / 打开成曲入口');
  assert.ok(tc.includes('aceOpen'), '回跳作曲页应带打开令牌');
  const view = read('views/ViewCompose.vue');
  assert.ok(view.includes('openFromRoute'), '作曲页应响应任务中心回跳');
  assert.ok(view.includes('route.query.ace'), '作曲页应从路由查询打开指定成曲');
  const main = rootRead('main.js');
  assert.match(main, /registerAceMusicIpc\(\{[^}]*center:\s*taskCenter/);
  assert.match(main, /AceMusicService\.dispose\(\)/);
  const mod = rootRead('main/ace-music.js');
  assert.match(mod, /kind:\s*'ace'/);
  assert.match(mod, /function registerCreatedSessions/);
  assert.match(mod, /return \{ dispose \}/);
});

test('乐谱导出外部转换器：设置透传 + 友好报错（官方约定 MIDI 用 abc2midi）', () => {
  const view = read('views/ViewCompose.vue');
  assert.ok(view.includes('abc2midi: config.abc2midi'), '保存设置应携带 abc2midi');
  assert.ok(view.includes('config.abc2xml'), '服务设置应有 abc2xml 字段');
  assert.ok(view.includes('/abc2midi/i'), '错误映射应识别 abc2midi');
  assert.ok(view.includes('/abc2xml/i'), '错误映射应识别 abc2xml');
  const mod = rootRead('main/ace-music.js');
  assert.ok(mod.includes('ACEMUSIC_ABC2MIDI') && mod.includes('ACEMUSIC_ABC2XML'), '主进程应透传官方环境变量');
  assert.ok(mod.includes("s['ace.abc2midi']") && mod.includes("s['ace.abc2xml']"), '读取转换器路径设置');
  assert.ok(mod.includes("['abc2midi', 'ace.abc2midi']"), 'ace:config 白名单应包含转换器路径');
  const settings = rootRead('main/settings.js');
  assert.ok(settings.includes("'ace.abc2midi'") && settings.includes("'ace.abc2xml'"), '设置默认键');
  for (const key of ['乐谱导出失败', 'abc2midi（MIDI 导出，可选）', 'abc2xml（MusicXML 导出，可选）']) {
    assert.ok(typeof I18N_MAP[key] === 'string' && I18N_MAP[key].trim(), 'EN missing ' + key);
    assert.ok(typeof I18N_JA[key] === 'string' && I18N_JA[key].trim(), 'JA missing ' + key);
  }
});

test('设计打磨：圆形转圈指示器、应用内弹窗、自动时长、自动入库、容器响应式', () => {
  const view = read('views/ViewCompose.vue');
  // 转圈指示器正圆（全局 squircle 会把 border-radius:50% 方化，必须 round）
  const tokens = read('styles/tokens.css');
  assert.ok(tokens.includes('.ace-spinner, .ace-gen-spin'), 'tokens 圆白名单应含作曲页转圈');
  assert.ok(view.includes('corner-shape: round'), '作曲页应显式声明正圆');
  // 不使用系统弹窗
  assert.ok(!/window\.confirm\s*\(/.test(view), '不得调用系统 window.confirm');
  assert.ok(!/window\.alert\s*\(/.test(view), '不得调用系统 window.alert');
  assert.ok((view.match(/app\.confirmDialog\(/g) || []).length >= 3, '确认弹窗应走应用内 confirmDialog');
  // 自动时长
  assert.ok(view.includes('durationAuto'), '应有自动时长状态');
  assert.ok(view.includes('if (!durationAuto.value) payload.duration = durationValue.value'), '自动时长不传 duration');
  assert.ok(view.includes(":aria-label=\"t('自动时长')\""), '应有自动时长开关');
  // 生成完成自动入库
  assert.ok(view.includes("doImportAudio(cur.id, { auto: true })"), 'complete 后应自动导入曲库');
  assert.ok(view.includes('importInflight') && view.includes('importPending'), '自动/手动导入应去重且有进行态');
  // 容器查询响应式
  assert.ok(view.includes('container-name: ace-page') && view.includes('container-type: inline-size'), '页面应建立容器查询');
  assert.ok(view.includes('@container ace-page (max-width: 1120px)'), '三栏应按容器宽度降为两栏');
  assert.ok(view.includes('@container ace-stage'), '舞台内部应按自身宽度自适应');
  assert.ok(!/@media \(max-width: 1240px\)/.test(view), '不应再按视口宽度做三栏断点');
  for (const key of ['自动时长', '已自动加入音频曲库', '正在加入曲库…', '停止 ACE 服务', '删除作品', '上传音频做底稿']) {
    assert.ok(typeof I18N_MAP[key] === 'string' && I18N_MAP[key].trim(), 'EN missing ' + key);
    assert.ok(typeof I18N_JA[key] === 'string' && I18N_JA[key].trim(), 'JA missing ' + key);
  }
});
