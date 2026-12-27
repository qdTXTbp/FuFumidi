import test from 'node:test';
import assert from 'node:assert/strict';
import { collectLyrics, selectionForSinger, formatSubtitles, moveLyric } from '../src/core/lyrics_lane.js';
import { addSelectedLyrics } from '../src/core/workbench_range.js';
import { WORKSPACE_TABS } from '../src/core/workspace_tabs.js';
import { buildDeepLink, parseDeepLink } from '../src/core/nav_history.js';

const line=(tick,text)=>({type:'lyric',tick,text});
function project() {
  return {
    tracks:[{events:[line(0,'甲'),line(160,'乙'),line(320,'甲')]},{events:[line(0,'甲'),line(160,'B')]}],
    totalTicks:500, totalSec:1.0427001, baseSec:x=>x/480,
  };
}

test('old lyrics links land on the piano roll with the correct project',()=>{
  assert.deepEqual(WORKSPACE_TABS.map(x=>x.id),['edit','analyze','arrange','singer','cover','dialogue']);
  for (const old of ['lyrics?song=a','views?tab=lyrics&song=a','music?tab=lyrics&song=a','transcode?tab=lyrics&song=a']) {
    const p=parseDeepLink('#/'+old);
    assert.equal(p.path,'/views');
    assert.deepEqual(p.query,{song:'a',tab:'edit',panel:'lyrics'});
    assert.equal(p.tab,'edit');
    assert.equal(parseDeepLink(buildDeepLink(p.view,{query:p.query})).query.song,'a');
  }
  assert.equal(buildDeepLink('lyrics'),'#/views?tab=edit&panel=lyrics');
  assert.equal(buildDeepLink('music',{tab:'lyrics'}),'#/views?tab=edit&panel=lyrics');
  assert.equal(parseDeepLink('#/views?tab=dialogue').tab,'dialogue');
});

test('same chorus at a second time stays, translations share end, final selection ends at song end',()=>{
  const rows=collectLyrics(project());
  assert.deepEqual(rows.map(x=>[x.text,x.tick,x.endTick]),[['甲',0,160],['乙',160,320],['B',160,320],['甲',320,500]]);
  assert.deepEqual(selectionForSinger(rows,new Set([rows[0].ev,rows[3].ev]),{from:15,to:40}).selectedRows,
    [{text:'甲',tick:0,endTick:160},{text:'甲',tick:320,endTick:500}]);
  assert.equal(selectionForSinger(rows,new Set(),null).selectedRows.length,0);
  const span=selectionForSinger(rows,new Set(),{from:160,to:300});
  assert.deepEqual(span.range,{startTick:160,endTick:300});
  assert.deepEqual(span.selectedRows.map(x=>x.endTick),[300,300]);
});
test('SRT bilingual text never creates 0ms subtitles, fractional last timestamps round cleanly',()=>{
  const s=project();
  assert.equal(formatSubtitles(collectLyrics(s),s),[
    '1','00:00:00,000 --> 00:00:00,333','甲','',
    '2','00:00:00,333 --> 00:00:00,667','乙','B','',
    '3','00:00:00,667 --> 00:00:01,043','甲','',
  ].join('\n'));
});
test('marker dragging touches only the chosen event, reorders it and refuses stale or invalid drops',()=>{
  const s=project(), row=s.tracks[0].events[0];
  assert.ok(moveLyric(s,row,400));
  assert.equal(s.tracks[1].events[0].tick,0);
  assert.deepEqual(s.tracks[0].events.map(x=>x.tick),[160,320,400]);
  for (const tick of [-1,501,1.7,Infinity,NaN,400]) assert.equal(moveLyric(s,row,tick),false);
  assert.equal(moveLyric(project(),row,20),false);
});
test('one repeated line per selected onset, including chords, can be undone without touching other events',()=>{
  const s=project(),track={events:[...s.tracks[0].events]};
  const notes=[12,12,26,90].map(start=>({start,vel:120}));
  const ret=addSelectedLyrics(track,notes,'词组',true);
  assert.equal(ret.count,3);
  assert.deepEqual(track.events.filter(e=>e.text==='词组').map(e=>e.tick),[12,26,90]);
  assert.ok(addSelectedLyrics(track,notes,'词组',true).error);
  assert.ok(ret.undo());
  assert.deepEqual(track.events,s.tracks[0].events);
});
