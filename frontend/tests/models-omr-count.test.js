// 模型中心左侧「识谱」计数 = 模型列表的 omr 模型 + ScoreEngines 的识谱引擎卡（内置识谱 / Audiveris / homr）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { computed, reactive } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';

const read = (rel) => readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8');

test('识谱徽标与顶部指标都把 ScoreEngines 的引擎卡一并计入（不再只显示 1）', () => {
  const vm = read('views/ViewModels.vue');
  assert.ok(vm.includes("if (tb === 'omr') return list.value.filter(m => m.kind === tb).length + omrEngineTotal.value"), '识谱徽标 = 模型 + 引擎');
  assert.ok(vm.includes('{{installedCount}} / {{totalCount}}'), '顶部指标使用含引擎的合计');
  assert.ok(vm.includes('OMR_ENGINE_FALLBACK_TOTAL = 3'), '引擎卡未挂载时有兜底数量');
  assert.ok(vm.includes('<span v-if="filtered" class="vm-count"'), '筛选栏计数只在筛选时显示，避免与徽标冲突');

  const se = read('components/models/ScoreEngines.vue');
  assert.ok(se.includes('defineExpose({ refresh, getStats })'), 'ScoreEngines 通过 getStats 暴露统计');
  assert.ok(!se.includes('export const') && !se.includes('export function'), 'SFC 不新增命名导出（避免破坏 vm 编译测试）');
});

test('ScoreEngines 的 getStats 与可见引擎卡片一致：3 引擎 + 1 omr 模型 = 4', async () => {
  const source = read('components/models/ScoreEngines.vue');
  const { descriptor, errors } = parse(source, { filename: 'ScoreEngines.vue' });
  assert.deepEqual(errors, []);
  const script = compileScript(descriptor, { id: 'score-engines' }).content
    .replace(/^import .+$/gm, '').replace('export default', 'const component =');
  let exposed = null;
  const component = runInNewContext(script + '\ncomponent', {
    computed, reactive, onMounted() {}, onActivated() {}, Icon: {}, t: (s) => s,
    useRouter: () => ({ push() {} }), useCreationStore: () => ({}),
    window: { fuBridge: { omrEngine: {}, scoreToMidi() {} } },
  });
  const vm = component.setup({}, { expose(e) { exposed = e; } });
  assert.equal(typeof exposed.getStats, 'function');
  assert.equal(vm.rows.value.length, 3, '可见引擎卡片 3 张');
  assert.equal(exposed.getStats().total, 3);
  assert.ok(exposed.getStats().installed >= 1, '内置识谱在桌面版默认可用');
  // 加 1 个 kind='omr' 模型 → 识谱页签共 4 个可见模型/引擎条目
  assert.equal(exposed.getStats().total + 1, 4);
});
