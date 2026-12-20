import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { computed, ref } from 'vue';
import { applyTheme } from '../src/core/theme.js';
import { PALETTES, trackColorOf, refreshTrackColors, setActiveTrackColors } from '../src/core/palette.js';

test('the live palette follows profile changes, survives a theme swap and restores the current theme', t => {
  const vars = new Map();
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    documentElement: { style: { setProperty: (k, v) => vars.set(k, v) }, dataset: {} },
  } });
  t.after(() => {
    setActiveTrackColors([]);
    if (saved) Object.defineProperty(globalThis, 'document', saved);
    else delete globalThis.document;
  });
  const css = () => Array.from({ length: 8 }, (_, i) => vars.get('--track-' + (i + 1)));
  applyTheme('fufu', '', 'light');
  const original = css();
  const display = computed(() => trackColorOf({}, 4));
  assert.match(display.value, /^hsl/);
  setActiveTrackColors(PALETTES.distinct);
  assert.equal(display.value, PALETTES.distinct[4]);
  assert.deepEqual(css(), PALETTES.distinct);
  applyTheme('hc', '', 'dark');
  assert.deepEqual(css(), PALETTES.distinct);
  setActiveTrackColors([]);
  assert.notDeepEqual(css(), original);
  assert.notDeepEqual(css(), PALETTES.distinct);
  assert.match(display.value, /^hsl/);
  applyTheme('fufu', '', 'light');
  assert.deepEqual(css(), original);
});

test('changing the appearance recolors a loaded mixer by track index without altering custom colors or audio', t => {
  t.after(() => setActiveTrackColors([]));
  const item = { name: 'demo', song: { tracks: [{}, { color: '#deadbe' }, {}] } };
  const channels = [{ index: 2, mute: true, vol: 0.25 }, { index: 1, pan: -0.2 }, { index: 0, solo: true }];
  const before = structuredClone(item);
  setActiveTrackColors(PALETTES.muted);
  refreshTrackColors(item, channels);
  assert.deepEqual(channels, [
    { index: 2, mute: true, vol: 0.25, color: PALETTES.muted[2] },
    { index: 1, pan: -0.2, color: '#deadbe' },
    { index: 0, solo: true, color: PALETTES.muted[0] },
  ]);
  assert.deepEqual(item, before);
  setActiveTrackColors([]);
  refreshTrackColors(item, channels);
  assert.match(channels[0].color, /^hsl/);
  assert.equal(channels[1].color, '#deadbe');
});

function tabFixture() {
  const { parse, babelParse } = createRequire(import.meta.url)('vue/compiler-sfc');
  const { descriptor } = parse(readFileSync(new URL('../src/components/SongTabs.vue', import.meta.url), 'utf8'));
  const script = descriptor.scriptSetup.content;
  const nodes = babelParse(script, { sourceType: 'module' }).program.body;
  const code = nodes.filter(n => ['onTabKey', 'scrollTabs'].includes(n.id?.name)).map(n => script.slice(n.start, n.end)).join('\n');
  const log = [], tb = { id: 'a' };
  const prefs = { reduced: false, system: false };
  const env = {
    store: { tabs: [tb] },
    closeTab: (_, id) => log.push(['close', id]),
    pick: id => log.push(['select', id]),
    scrollEl: { value: { clientWidth: 240, scrollBy: args => log.push(args) } },
    document: { documentElement: { classList: { contains: () => prefs.reduced } } },
    window: { matchMedia: () => ({ matches: prefs.system }) },
  };
  const handlers = compileFunction(code + '\nreturn {onTabKey,scrollTabs}', Object.keys(env))(...Object.values(env));
  const press = (key, extra) => handlers.onTabKey({ key, preventDefault() {}, stopPropagation() {}, ...extra }, tb, 0);
  return { press, log, prefs, scroll: handlers.scrollTabs };
}

test('held or composing keys do not accidentally close or switch tabs', () => {
  const { press, log } = tabFixture();
  for (const key of ['Enter', ' ', 'Delete']) {
    for (const flag of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { ctrlKey: true }]) press(key, flag);
  }
  assert.deepEqual(log, []);
  press('Enter'); press(' '); press('Delete');
  assert.deepEqual(log, [['select', 'a'], ['select', 'a'], ['close', 'a']]);
});

test('tab arrows honor both the appearance preference and reduced motion from the OS', () => {
  const { prefs, scroll, log } = tabFixture();
  scroll(1);
  prefs.reduced = true;
  scroll(-1);
  prefs.reduced = false;
  prefs.system = true;
  scroll(1);
  assert.deepEqual(log, [
    { left: 180, behavior: 'smooth' },
    { left: -180, behavior: 'instant' },
    { left: 180, behavior: 'instant' },
  ]);
});

test('new tab searches all library metadata, pages past 60 results and omits workspace-only songs',async()=>{
  const {parse}=createRequire(import.meta.url)('vue/compiler-sfc');
  const script=parse(readFileSync(new URL('../src/components/SongTabs.vue', import.meta.url),'utf8')).descriptor.scriptSetup.content;
  const code=script.slice(script.indexOf('const pageSize ='),script.indexOf('function showPane'));
  const songs=Array.from({length:90},(_,i)=>({id:String(i),name:'Piano '+i,studioOnly:i===0}));
  const app={songs,tagsMap:()=>({'79':{artist:'Astra',tags:['Pop']}})};
  const filter={value:''};
  const env={app,filter,pane:{value:'new'},computed,watch:()=>{},ref,groupOf:()=>'',nextTick:async()=>{},allMenuEl:{value:null}};
  const search=compileFunction(code+'\nreturn {results,loadMore}',Object.keys(env))(...Object.values(env));
  assert.equal(search.results.value.length,60);
  assert.equal(search.results.value[0].id,'1');
  await search.loadMore();
  assert.equal(search.results.value.length,89);
  for(const q of ['ＡＳＴＲＡ','pop']){
    const fresh={...env,filter:{value:q}};
    const result=compileFunction(code+'\nreturn results.value',Object.keys(fresh))(...Object.values(fresh));
    assert.deepEqual(result.map(item=>item.id),['79']);
  }
});
