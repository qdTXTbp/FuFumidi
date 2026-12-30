import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {inspectSource,withEvidence,verifyProof,report,run} from './audit-interaction.mjs';

const file = 'frontend/src/views/TestAudit.vue';
const source = [
  '<script setup lang="ts">',
  "const grip=pointerDrag({move(){},cancel(){}})",
  "function persist(event: Event){ /* not a test */ }",
  "plot.value.addEventListener('pointerdown',persist)",
  '</script>',
  '<template>',
  '  <!-- <button @click="notAControl">comment</button> -->',
  '  <button :disabled="busy"',
  '          @click.prevent="persist"><span class="grip">Save</span></button>',
  '  <span class="handle" @pointerdown="grip.down" tabindex="0" role="separator" @keydown.left="move(-1)" />',
  '  <section v-for="i in data" :key="i" class="pseudo">Item</section>',
  '  <div class="mask" @click.self="dismiss" @keydown.esc="dismiss" />',
  '  <input type="range" v-model="amount" :min="0" />',
  '  <input type="hidden" name="ignored" />',
  '  <canvas ref="plot" />',
  '  <div @click.stop />',
  '  <span>read-only</span>',
  '  <div role="button" @click="go" />',
  '</template>',
  '<style>.pseudo:hover{cursor:pointer}.foo span{cursor:pointer}.handle:focus-visible{outline:1px solid}</style>'
].join('\n');

test('SFC AST records true template and event locations, script refs and CSS-only affordances',()=>{
  const rows=inspectSource(source,file);
  assert.equal(rows.length,7);
  const [button,grip,pseudo,modal,range,canvas,custom]=rows;
  assert.deepEqual([button.line,button.column,button.label],[8,3,'Save']);
  assert.match(button.bindings,/@click.prevent L9 → persist \(L3\)/);
  assert.match(button.focus,/disabled=busy/);
  assert.match(button.keyboard,/Enter/);
  assert.match(grip.cancellation,/pointerDrag@2/);
  assert.match(grip.focus,/焦点样式/);
  assert.match(grip.keyboard,/keydown.left/);
  assert.equal(pseudo.kind,'视觉候选');
  assert.match(pseudo.expected,/cursor=pointer/);
  assert.match(pseudo.focus,/v-for/);
  assert.equal(modal.kind,'遮罩');
  assert.match(modal.cancellation,/keydown/);
  assert.match(range.data,/v-model → amount/);
  assert.match(canvas.bindings,/监听 pointerdown L4/);
  assert.ok(!rows.some(r=>r.kind==='事件防冒泡/默认行为'));
  assert.match(custom.gaps,/键盘/);
  assert.ok(rows.every(row=>row.status==='未实测'));
  assert.ok(!JSON.stringify(rows).includes('notAControl'));
});

test('scope cursors, merge visible labels and keep the actual drag targets',()=>{
  const rows=inspectSource(`<template>
    <button @click="open">Open</button>
    <button @pointerdown="tap">Tap</button>
    <label>Gain<input type="range" v-model="v"></label>
    <input id="text"><label for="text">Artist</label>
    <label for="pick">File</label><input id="pick" type="file" hidden>
    <div style="display: none"><button @click="old"/></div>
    <div @drop.prevent="add" @dragover.prevent/>
    <span class="grip" aria-hidden="true"/>
    <div @click.stop/>
    <div role="slider" @pointerdown="begin" @pointermove="track"/>
  </template><style>.tray button:hover {cursor:grab}</style>`, 'frontend/src/views/RhythmLibrary.vue');
  assert.deepEqual(rows.map(r=>r.severity),['P2','P1','P1','P2','P2','P0','P0']);
  assert.equal(rows[0].expected.includes('grab'),false);
  assert.deepEqual(rows.slice(2,5).map(r=>r.label),['Gain','Artist','File']);
  assert.equal(rows[4].kind,'关联标签');
});

test('only an exact, complete, per-gesture record can change untested to an observed outcome',()=>{
  const rows=inspectSource(source,file);
  const {key,fingerprint}=rows[0];
  const evidence={key,fingerprint,status:'部分通过',observed:'Tab → Enter',result:'显示成功',undo:'未测撤销',proof:'qa/demo.json#steps-1'};
  const tested=withEvidence(rows,[evidence]);
  assert.equal(tested[0].status,'部分通过');
  const failure={...evidence,status:'失败',defect:'严重',repair:'保留编辑记录并复查撤销'};
  const marked=withEvidence(rows,[failure]);
  assert.equal(marked[0].defect,'严重');
  assert.match(report(1,marked).markdown,/保留编辑记录并复查撤销/);
  assert.throws(()=>withEvidence(rows,[{...failure,status:'通过'}]),/Invalid/);
  assert.throws(()=>withEvidence(rows,[{...failure,defect:'P0'}]),/Invalid/);
  assert.throws(()=>withEvidence(rows,[{...failure,repair:'C:\\private\\demo'}]),/Invalid/);
  assert.equal(rows[0].status,'未实测');
  assert.ok(tested.slice(1).every(r=>r.status==='未实测'));
  assert.throws(()=>withEvidence(rows,[evidence,evidence]),/Duplicate/);
  assert.throws(()=>withEvidence(rows,[{...evidence,observed:''}]),/Invalid/);
  assert.throws(()=>withEvidence(rows,[{...evidence,proof:'../outside.json'}]),/Invalid/);
  assert.throws(()=>withEvidence(rows,[{...evidence,result:'C:\\private\\demo'}]),/Invalid/);
  assert.throws(()=>withEvidence(rows,[{...evidence,proof:'/tmp/raw.mp4'}]),/Invalid/);
  assert.throws(()=>withEvidence(rows,[{...evidence,status:'done'}]),/status/);
  assert.throws(()=>withEvidence(inspectSource(source.replace('click.prevent','dblclick'),file),[evidence]),/stale/);
  assert.throws(()=>withEvidence(inspectSource('\n'+source,file),[evidence]),/stale/);
});
test('CSV and Markdown are safe to open; no silent output or invalid source skips',()=>{
  const rows=inspectSource('<template><button>=1+1 | &lt;b&gt;</button><button title="C:\\personal\\fixture">details</button></template>',file);
  const {csv,markdown,summary}=report(1,rows);
  assert.match(csv,/"'=1\+1/);
  assert.match(markdown,/\\\|/);
  assert.ok(!markdown.includes('<b>'));
  assert.ok(!csv.includes('personal')&&!markdown.includes('personal'));
  assert.equal(summary.evidence.未实测,2);
  assert.throws(()=>inspectSource(source,'/home/test.vue'),/relative/);
  assert.throws(()=>inspectSource('<template><button></template>',file),/TestAudit/);
  assert.throws(()=>run([]),/--out/);
});
test('proof paths stay relative to the explicit evidence folder and stale evidence is rejected',()=>{
  const base=fileURLToPath(new URL('.',import.meta.url));
  assert.throws(()=>verifyProof(base,'absent.json#step1'),/missing/);
  assert.throws(()=>verifyProof(base,'../external.json'),/Invalid/);
  assert.throws(()=>verifyProof(base,'/private/example'),/Invalid/);
  assert.doesNotThrow(()=>verifyProof(base,'audit-interaction.test.mjs#step1'));
});
test('the static report is deterministic and needs no runtime evidence',()=>{
  const rows=inspectSource(source,file);
  assert.deepEqual(report(1,rows),report(1,inspectSource(source,file)));
});
