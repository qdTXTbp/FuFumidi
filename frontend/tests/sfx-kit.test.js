// 音效采样契约：改用 HarmonyOS Sound Kit（Site02/harmonyos-sound-kit）的 8 个 WAV，不再 WebAudio 合成。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, existsSync } from 'node:fs';

const sfx = readFileSync(new URL('../src/core/sfx.js', import.meta.url), 'utf8');

test('音效改用 HarmonyOS Sound Kit 采样：8 个 WAV 存在且是 RIFF', () => {
  assert.ok(!/createOscillator|exponentialRampToValueAtTime/.test(sfx), '不再用 WebAudio 合成');
  const imports = [...sfx.matchAll(/from '\.\.\/assets\/sfx\/([A-Za-z0-9_.-]+\.wav)'/g)].map((m) => m[1]);
  assert.equal(imports.length, 8);
  assert.equal(new Set(imports).size, 8);
  for (const f of imports) {
    const url = new URL('../src/assets/sfx/' + f, import.meta.url);
    assert.ok(existsSync(url), f + ' 存在');
    const buf = readFileSync(url);
    assert.equal(buf.toString('ascii', 0, 4), 'RIFF', f + ' RIFF 头');
    assert.ok(statSync(url).size > 20000, f + ' 非空采样');
  }
});

test('音效 cue 映射 / 重播节流 / play() catch 仍在', () => {
  for (const cue of ['click', 'toggle', 'success', 'error', 'notify', 'complete_bright', 'complete_soft', 'complete_short']) {
    assert.ok(sfx.includes(cue + ':'), cue);
  }
  assert.match(sfx, /new Audio\(\)/);
  assert.match(sfx, /if \(now - \(lastAt\[key\] \|\| 0\) < cue\.gap\) return false;/);
  assert.match(sfx, /p\.catch\(\(\) => \{\}\)/);
  assert.match(sfx, /export function playDoneChime\(failed = false\)/);
  assert.match(sfx, /playSfx\(failed \? 'error' : 'complete', 'chime'\)/);
  // 三档 chime 风格仍然可选
  assert.match(sfx, /complete_' \+ \(s === 'soft' \|\| s === 'short' \? s : 'bright'\)/);
  // 原来源说明
  const notice = readFileSync(new URL('../src/assets/sfx/NOTICE.md', import.meta.url), 'utf8');
  assert.ok(notice.includes('Site02/harmonyos-sound-kit'));
});
