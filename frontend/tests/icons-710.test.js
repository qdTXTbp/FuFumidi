import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { compileScript, parse } from 'vue/compiler-sfc';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';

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

test('同组功能的图形可区分，窄屏更多菜单与播放栏工具一致', () => {
  for (const page of ['ViewViews', 'ViewTranscode', 'ViewMusic']) {
    const tabs = [...read('views/'+page+'.vue').matchAll(/\bic: '([-\w]+)'/g)].map(m => m[1]);
    assert.ok(tabs.length >= 4, page);
    assert.equal(new Set(tabs).size, tabs.length, page);
  }
  const player = read('components/PlayerBar.vue');
  for (const name of ['midiOut','skipGap','metro','mixer','fx']) {
    assert.equal(player.split('name="' + name + '"').length - 1, 2, name);
  }
});
