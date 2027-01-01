import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { showView, warmView } from '../src/core/view-switch.js';

test('switch starts with visible content and a quick revisit cancels the previous motion', () => {
  let local = false, system = false;
  const calls = [];
  const el = {
    ownerDocument: {
      documentElement: { classList: { contains: key => key === 'reduce-motion' && local } },
      defaultView: { matchMedia: () => ({ matches: system }) },
    },
    animate(frames, options) {
      const anim = { frames, options, cancel() { this.canceled = true; } };
      calls.push(anim);
      return anim;
    },
  };
  showView(el);
  showView(el);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].canceled, true);
  assert.ok(calls[0].options.duration <= 150);
  assert.ok(calls[0].frames.every(f => f.opacity >= 0.8 && !f.filter && !f.transform));
  calls[0].oncancel(); // a late completion cannot detach a newer motion
  local = true;
  showView(el);
  assert.equal(calls[1].canceled, true);
  local = false;
  system = true;
  showView(el);
  showView({});
  assert.equal(calls.length, 2);
});

test('pointer and focus prewarm once and failed imports do not poison the cache', async () => {
  let n = 0;
  const load = () => ++n === 1 ? Promise.reject(new Error('offline')) : Promise.resolve({});
  warmView(load);
  warmView(load);
  assert.equal(n, 1);
  await Promise.resolve();
  warmView(load);
  warmView(load);
  assert.equal(n, 2);
  warmView();
});

test('Escape belongs to the top dialog even when the last focused key became disabled', () => {
  for (const file of ['App.vue', 'components/GuideOverlay.vue']) {
    const src = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
    const handler = src.slice(src.indexOf('function onKey(e)'));
    assert.match(handler.slice(0, 700), /document\.querySelector\('dialog\[open\]/);
  }
});

test('kept pages scope their tab changes, hidden MIDI tools avoid clock dependencies', () => {
  const source = name => readFileSync(new URL('../src/views/' + name + '.vue', import.meta.url), 'utf8');
  assert.match(source('ViewMusic'), /if \(path !== '\/music'\) return/);
  assert.match(source('ViewResources'), /if \(path !== '\/resources' \|\| !v\) return/);
  const editor = source('ViewEdit');
  const ctx = editor.slice(editor.indexOf('const toolCtx = computed('), editor.indexOf('function openMidiTools'));
  assert.match(ctx, /!midiToolOpen.value \|\| !editActive.value[\s\S]*?detectKeySpec/);
  assert.doesNotMatch(ctx.split('get playhead()')[0], /state\.curSec/);
  assert.match(ctx, /get playhead\(\)[\s\S]*?secToTick\(state\.curSec\)/);
});
