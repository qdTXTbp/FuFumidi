// GitHub issue #39 回归护栏：同一条轨在卷帘、混音台、分析页、乐谱、迷你卷帘必须同一颜色。
//
// 根因是两套调色板并存且顺序不同：
//   --track-1..8（主题色板，8 色，深浅各一档）  vs  VIEW_TRACK_RAMP（固定序列，10 色）
// 同一索引落到两种颜色，用户看到「drum 轨在轨道图是红、在均衡器是蓝」「Voice 是土黄 vs 紫」。
// 修复后所有「轨色」入口统一走 palette.trackColor()；10 色序列只留给波形/视频导出。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { trackColor, trackColorOf, TRACK_FALLBACK, VIEW_TRACK_RAMP } from '../src/core/palette.js';

test('轨道颜色：稳定、唯一、支持 seed 与自定义色', () => {
  assert.match(trackColor(0), /^hsl\(/);
  assert.equal(trackColor(0), trackColor(0), '同一索引必须稳定');
  assert.equal(trackColor('2'), trackColor(2), '字符串轨号也能用');
  const colors = Array.from({ length: 24 }, (_, i) => trackColor(i, { total: 24, seed: 'song-a' }));
  assert.equal(new Set(colors).size, 24, '24 轨颜色必须唯一');
  assert.notDeepEqual(
    Array.from({ length: 8 }, (_, i) => trackColor(i, { total: 8, seed: 'a' })),
    Array.from({ length: 8 }, (_, i) => trackColor(i, { total: 8, seed: 'b' })),
    '不同曲目 seed 应得到不同颜色映射',
  );
  assert.equal(trackColorOf({ color: '#ff0000' }, 3), '#ff0000', '自定义色优先');
  assert.notEqual(trackColorOf({ color: 'not-a-color' }, 3), 'not-a-color', '非法色回退自动色');
});

test('issue #39 的核心断言：同索引在两套色板上必须是不同颜色', () => {
  for (const i of [0, 3, 4, 7]) {
    assert.notEqual(
      trackColor(i), VIEW_TRACK_RAMP[i % VIEW_TRACK_RAMP.length],
      'index ' + i + ' 两套色板撞成同色，护栏失效',
    );
  }
  assert.equal(TRACK_FALLBACK.length, 8);
  assert.equal(VIEW_TRACK_RAMP.length, 10);
});

test('源码契约：不再用 TRACK_COLORS[i] 给轨道上色', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const files = [
    'src/stores/app.ts',
    'src/store.js',
    'src/core/viz.js',
    'src/views/ViewAnalyze.vue',
    'src/views/ViewScore.vue',
    'src/views/ViewEdit.vue',
  ];
  const bad = [];
  for (const rel of files) {
    const p = path.join(root, rel);
    if (!fs.existsSync(p)) continue;
    const s = fs.readFileSync(p, 'utf8');
    if (/TRACK_COLORS\s*\[/.test(s)) bad.push(rel);
  }
  assert.deepEqual(bad, [], '这些文件仍在用 10 色序列取轨色：' + bad.join(', '));
});
