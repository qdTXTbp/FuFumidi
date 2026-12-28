import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reactive } from 'vue';
import { parse, compileScript, compileTemplate } from 'vue/compiler-sfc';
import { assistantEn, assistantJa } from '../src/core/assistantI18n782.js';
import { dotIntent } from '../src/core/dot-intent.js';
import { defaultScope, describeNotes, matchesPlan, noteScope, planNotes } from '../src/core/dot-notes.js';
import { explicitNoteBatch, selectRequest } from '../src/core/mcp-editor.js';

const note = (start, midi, vel=80, extra={}) => ({start, end:start+96, midi, vel, ...extra});
function fixture() {
  const song = {
    tpb:480, studioRev:3, tracks:[
      {ch:0,notes:[note(9,60),note(113,126,125),note(120,88,40,{muted:true})]},
      {ch:9,notes:[note(0,36)]},
      {ch:4,notes:[note(121,50,1)]},
    ],
  };
  const editor = {version:2, trackIndex:0, canvas:{}, notes:[song.tracks[0].notes[0],song.tracks[2].notes[0]]};
  return {song,editor};
}

test('offline requests map to bounded transforms and explicit target scopes', () => {
  for (const [text,scope,action,amount] of [
    ['选区升两个半音','selection','transpose',2],
    ['第三轨降一个八度','track:2','transpose',-12],
    ['全曲力度设为 90','song','velocity-set',90],
    ['選區降兩個半音','selection','transpose',-2],
    ['將選中音符力度提高到 90','selection','velocity-set',90],
    ['选区力度降低至 75','selection','velocity-set',75],
    ['把选区拉长 20%','selection','duration',120],
    ['本轨力度减 8','track','velocity',-8],
    ['选中音符时值缩短 20%','selection','duration',80],
    ['Transpose track 2 by -3 semitones','track:1','transpose',-3],
    ['Lower selected velocities by 12','selection','velocity',-12],
    ['Set velocity to 90','', 'velocity-set',90],
    ['選択範囲を2半音上げる','selection','transpose',2],
    ['ベロシティを90に設定','','velocity-set',90],
    ['選択範囲を１オクターブ下げる','selection','transpose',-12],
  ]) {
    const result=dotIntent(text);
    assert.deepEqual(result,{kind:'edit',...(scope?{scope}:{}),rule:{action,amount}},text);
  }
  assert.deepEqual(dotIntent('量化到 1/16，强度 70%'),{kind:'edit',rule:{action:'quantize',grid:16,strength:70}});
  assert.deepEqual(dotIntent('quantize selection to 1/8'),{kind:'edit',scope:'selection',rule:{action:'quantize',grid:8,strength:100}});
  assert.deepEqual(dotIntent('检查选区音域'),{kind:'report',scope:'selection'});
  assert.deepEqual(dotIntent('undo'),{kind:'undo'});
});

test('ambiguous, out-of-range, unsupported and remote requests never create an edit', () => {
  for (const text of [
    '选区和全曲升半音','不要移调 +2','transpose 400 semitones','量化 1/0','quantize to 1/12',
    '力度设为 0','设为 128 力度','第 1 小节升调 2','降低力度并升半音','移调 +2.5','reduce velocity +15',
    'delete selected notes and transpose up','https://example.invalid/transpose/3','如何把音频转成 MIDI？',
    '只量化钢琴','transpose C4','reduce drum velocity','别量化','what is transcription?',
  ]) assert.notEqual(dotIntent(text)?.kind,'edit',text);
});

test('a missing selection or track never expands to a song, even with reactive wrappers', () => {
  const {song,editor}=fixture();
  assert.equal(defaultScope(null),'song');
  assert.equal(defaultScope(editor),'selection');
  assert.equal(defaultScope({...editor,notes:[]}),'track');
  assert.equal(noteScope(song,null,'selection').error,'no_selection');
  assert.equal(noteScope(song,null,'track').error,'no_track');
  assert.equal(noteScope(song,editor,'track:44').error,'no_track');
  assert.equal(noteScope(song,{...editor,notes:[{...editor.notes[0]}]},'selection').error,'stale');
  const scoped=noteScope(reactive(song),editor,'selection');
  assert.deepEqual(scoped.tracks.map(item=>item.index),[0,2]);
  const info=describeNotes(reactive(song),editor,'song');
  assert.deepEqual([info.count,info.pitched,info.minPitch,info.maxPitch,info.earlyLate,info.advice],
    [4,3,50,126,3,'timing']);
});

test('a preview is immutable and detects changes in the document, selection or note values', () => {
  const {song,editor}=fixture();
  const before=structuredClone(song);
  const plan=planNotes(song,editor,'selection',{action:'transpose',amount:2});
  assert.deepEqual(plan.tracks,[0,2]);
  assert.deepEqual(plan.changes.map(change=>change.after.midi),[62,52]);
  assert.deepEqual(song,before);
  assert.equal(matchesPlan(plan,song,editor),true);
  assert.equal(matchesPlan(plan,{...song},editor),false);
  assert.equal(matchesPlan(plan,song,{...editor,version:3}),false);
  const all = planNotes(song,editor,'song',{action:'velocity-set',amount:90});
  assert.equal(matchesPlan(all,song,{...editor,version:3}),true);
  assert.equal(matchesPlan(all,song,{...editor,canvas:{}}),false);
  assert.equal(matchesPlan(plan,song,{...editor,notes:[editor.notes[0]]}),false);
  song.studioRev++;
  assert.equal(matchesPlan(plan,song,editor),false);
  song.studioRev--;
  editor.notes[0].vel++;
  assert.equal(matchesPlan(plan,song,editor),false);
});

test('pitch skips percussion, mute and overflows, velocity clamps, timing preserves note length', () => {
  const {song,editor}=fixture();
  const pitch=planNotes(song,editor,'song',{action:'transpose',amount:2});
  assert.equal(pitch.skipped,3);
  assert.equal(pitch.changes.length,2);
  const velocity=planNotes(song,editor,'song',{action:'velocity',amount:8});
  assert.equal(velocity.clipped,1);
  assert.equal(velocity.changes[1].after.vel,127);
  assert.equal(planNotes(song,editor,'track:1',{action:'transpose',amount:2}).error,'not_applicable');
  assert.equal(planNotes(song,editor,'track:1',{action:'velocity-set',amount:80}).error,'no_change');
  const scaled=planNotes(song,editor,'track',{action:'duration',amount:50});
  assert.equal(scaled.changes[0].after.end,57);
  const quantized=planNotes(song,editor,'selection',{action:'quantize',grid:16,strength:100});
  assert.deepEqual(quantized.changes.map(c=>[c.after.start,c.after.end]),[[0,96],[120,216]]);
  for(const rule of [{action:'duration',amount:0},{action:'velocity-set',amount:128},
    {action:'quantize',grid:13,strength:100},{action:'transpose',amount:Infinity},{action:'delete'}])
    assert.equal(planNotes(song,editor,'song',rule).error,'invalid_rule');
});

test('MIDI selection is zero-based and half-open, including the first track and tick', () => {
  const {song}=fixture();
  assert.equal(selectRequest(song,{mode:'clear'}).notes.length,0);
  assert.equal(selectRequest(song,{mode:'all'}).notes.length,5);
  assert.equal(selectRequest(song,{mode:'filter'}).error,'invalid_filter');
  assert.equal(selectRequest(song,{mode:'filter',minPitch:50,maxPitch:49}).error,'invalid_filter');
  assert.equal(selectRequest(song,{mode:'filter',trackIndex:0,endTick:113}).notes.length,1);
  assert.deepEqual(selectRequest(song,{mode:'filter',pitch:36,startTick:0}).indices,[1]);
  assert.deepEqual(selectRequest(song,{mode:'filter',minPitch:49,maxPitch:61}).indices,[0,2]);
});

test('batch preview validates every row and never mutates a valid prefix', () => {
  const {song,editor}=fixture(), before=structuredClone(song);
  const patch={trackIndex:0,noteIndex:0,velocity:90};
  const prepare=notes=>explicitNoteBatch('editor_update_notes',{notes},song,editor);
  assert.equal(prepare([patch,patch]).error,'duplicate_note');
  assert.equal(prepare([patch,{trackIndex:1,noteIndex:0,startTick:96}]).error,'invalid_note');
  assert.equal(prepare([patch,{trackIndex:99,noteIndex:0,startTick:96}]).error,'no_track');
  assert.equal(prepare([patch,{trackIndex:1,noteIndex:5,velocity:33}]).error,'no_note');
  assert.equal(prepare([patch,{trackIndex:1,noteIndex:0,muted:true}]).count,2);
  const insert=notes=>explicitNoteBatch('editor_insert_notes',{notes},song,editor);
  assert.equal(insert([{pitch:75,startTick:0,endTick:0}]).error,'invalid_note');
  assert.deepEqual(insert([{pitch:75,startTick:0,endTick:1}]).indices,[0]);
  assert.equal(explicitNoteBatch('editor_delete_notes',{},song,editor).count,2);
  assert.equal(explicitNoteBatch('editor_delete_notes',{},song,{...editor,notes:[]}).error,'no_selection');
  assert.deepEqual(song,before);
});

test('public editor tools are finite, explicitly writable and use closed argument schemas', () => {
  const schema=JSON.parse(readFileSync(new URL('../../shared/mcp-editor.json',import.meta.url),'utf8'));
  assert.deepEqual(schema.map(s=>s.name),['editor_select','editor_edit','editor_insert_notes',
    'editor_update_notes','editor_delete_notes','editor_undo','editor_redo']);
  for(const spec of schema) {
    assert.equal(spec.annotations.readOnlyHint,false);
    assert.equal(spec.inputSchema.additionalProperties,false);
    const batch=spec.inputSchema.properties.notes;
    if(batch) {
      assert.equal(batch.items.additionalProperties,false);
      assert.ok(batch.maxItems<=512 && batch.minItems>0);
    }
  }
});

test('assistant SFCs compile, local requests are isolated, and copy preserves placeholders', () => {
  for(const filename of ['DotAssistant.vue','DotWorkbench.vue']) {
    const source=readFileSync(new URL('../src/components/'+filename,import.meta.url),'utf8');
    const {descriptor,errors}=parse(source,{filename});
    assert.deepEqual(errors,[]);
    const script=compileScript(descriptor,{id:'dot'});
    assert.deepEqual(compileTemplate({id:'dot',source:descriptor.template.content,filename,
      compilerOptions:{bindingMetadata:script.bindings}}).errors,[]);
    if (filename==='DotWorkbench.vue') assert.doesNotMatch(script.content,/fetch\(|fuBridge|localStorage|\.help\(/);
  }
  assert.deepEqual(Object.keys(assistantEn),Object.keys(assistantJa));
  const placeholders=text=>(text.match(/\{\w+\}/g)||[]).sort();
  for(const [key,en] of Object.entries(assistantEn)) {
    assert.deepEqual(placeholders(key),placeholders(en),key);
    assert.deepEqual(placeholders(key),placeholders(assistantJa[key]),key);
  }
});
