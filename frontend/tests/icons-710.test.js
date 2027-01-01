import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { compileScript, parse } from 'vue/compiler-sfc';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { VOCAL_TABS, WORKSPACE_TABS, CREATE_TABS } from '../src/core/workspace_tabs.js';
import { VIEW_TABS } from '../src/core/nav_history.js';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const read = file => readFileSync(join(src, file), 'utf8');
const source = read('components/Icon.vue');
const shapes = Array.from(source.matchAll(/^  '?([-\w]+)'?: '(.+)',/gm), m => [m[1],m[2]]);
const icons = new Map(shapes);

test('所有图形名称和图案唯一，编译后的 Vue 组件能渲染每个名称并处理未知名称', async () => {
  assert.equal(icons.size, shapes.length);
  assert.equal(new Set(icons.values()).size, icons.size);
  const { descriptor, errors } = parse(source, { filename: 'Icon.vue' });
  assert.deepEqual(errors, []);
  // 在内存中编译单一组件，不启动 Vite 或桌面程序。
  const req = createRequire(import.meta.url);
  const code = compileScript(descriptor, {id:'icon', inlineTemplate:true, templateOptions:{ssr:true}}).content
    .replaceAll('import.meta.env.DEV', 'false')
    .replace(/from ['"](vue(?:\/server-renderer)?)['"]/g, (_, id) => 'from "' + pathToFileURL(req.resolve(id)).href + '"');
  const { default: Icon } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const draw = (name, size = 16) => renderToString(createSSRApp({render:() => h(Icon, { name, size })}));
  for (const [name, body] of icons) {
    assert.ok(body.startsWith('<'), name);
    const svg = await draw(name);
    assert.ok(svg.toLowerCase().includes('viewbox="0 0 24 24"') && svg.includes('stroke="currentColor"'), name);
    assert.ok(svg.includes('>' + body + '</svg>'), name);
  }
  for (const name of ['missing-icon', 'constructor', '__proto__']) assert.equal(await draw(name), await draw('help'));
});

test('创作页四个标题与对应页签使用同一图标', () => {
  const views = { transcribe: 'Transcribe', convert: 'Convert', score: 'ScoreConvert', format: 'Format', compose: 'Compose' };
  for (const { id, ic, label } of CREATE_TABS) {
    const template = parse(read('views/View' + views[id] + '.vue')).descriptor.template.content;
    assert.ok(template.includes('<CreationHeading tab="' + id + '"'), label);
    const heading = read('components/creation/CreationHeading.vue');
    assert.match(heading, /CREATE_TABS\.find\(x => x.id === props.tab\)/);
    assert.ok(heading.includes('<Icon :name="item.ic"'));
    assert.ok(heading.includes('t(item.label)'));
    assert.ok(icons.has(ic), ic);
  }
});

function* sources(dir = src) {
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(file);
    else if (entry.isFile() && /\.(vue|ts|js)$/.test(file)) yield file;
  }
}

test('静态图标、菜单与页签配置、播放模式、任务类型和条件表达式均引用已定义图形', () => {
  const refs = new Set();
  for (const file of sources()) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/<Icon\b[^>]*?\sname=["']([-\w]+)["']|\b(?:ic|icon)\s*:\s*['"]([-\w]+)['"]/g)) {
      refs.add(match[1] || match[2]);
    }
    for (const match of text.matchAll(/<Icon\b[^>]*?\s:name="([^"]+)"|const (?:modeIcon|KIND_ICON) = (.+)/g)) {
      for (const value of (match[1] || match[2]).matchAll(/(?:\?|:|\|\|)\s*'([-\w]+)'/g)) refs.add(value[1]);
    }
  }
  assert.deepEqual([...refs].filter(key => !icons.has(key)), []);
  for (const name of ['pin','warn','repeat1','repeatAll','modeOnce','skipGap','extension']) assert.ok(refs.has(name), name);
});

test('调教和翻唱只在工作台出现，快捷入口和历史复用同一份配置', () => {
  const all = [...WORKSPACE_TABS, ...CREATE_TABS];
  assert.deepEqual(VOCAL_TABS.map(({id, label, ic}) => [id,label,ic]), [['singer','调教','utau'],['cover','翻唱','mic'],['dialogue','台词合成','dialogue']]);
  for (const v of VOCAL_TABS) {
    assert.ok(WORKSPACE_TABS.includes(v));
    assert.equal(all.filter(tab => tab.id === v.id || tab.label === v.label).length, 1);
  }
  assert.deepEqual(VIEW_TABS.views, WORKSPACE_TABS.map(t => t.id));
  assert.deepEqual(VIEW_TABS.transcode, CREATE_TABS.map(t => t.id));
  assert.match(read('stores/app.ts'), /\.\.\.VOCAL_TABS,/);
  assert.match(read('views/ViewViews.vue'), /WORKSPACE_TABS as tabs/);
  assert.match(read('views/ViewTranscode.vue'), /CREATE_TABS as tabs/);
  assert.doesNotMatch(read('views/ViewTranscode.vue'), /ViewSing|ViewCover/);
});

test('同组功能的图形可区分，窄屏更多菜单与播放栏工具一致', () => {
  for (const page of ['ViewViews', 'ViewTranscode', 'ViewMusic']) {
    const tabs = page === 'ViewViews' ? WORKSPACE_TABS.map(t => t.ic) :
      page === 'ViewTranscode' ? CREATE_TABS.map(t => t.ic) :
      [...read('views/'+page+'.vue').matchAll(/\bic: '([-\w]+)'/g)].map(m => m[1]);
    if (page === 'ViewViews') {
      assert.deepEqual(tabs, ['edit', 'chart', 'utau', 'mic', 'dialogue']);
      const editor=read('views/ViewViews.vue');
      for (const name of ['roll','arrange']) {
        assert.ok(editor.includes('data-editor-panel="'+name+'"'));
        assert.ok(editor.includes('<Icon name="'+name+'"'));
      }
    }
    else if (page === 'ViewTranscode') assert.deepEqual(tabs, ['transcribe', 'render', 'scan', 'convert', 'spark']);
    else assert.ok(tabs.length >= 4, page);
    assert.equal(new Set(tabs).size, tabs.length, page);
  }
  const player = read('components/PlayerBar.vue');
  for (const name of ['midiOut','skipGap','metro','mixer','fx']) {
    assert.equal(player.split('name="' + name + '"').length - 1, 2, name);
  }
});
