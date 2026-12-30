import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findGuideSteps, restoreTourCursor, spotlightBox, placeGuide } from '../src/core/guide_navigation.js';
import { lessons, restoreCourse, stageOf } from '../src/core/guide_lessons.js';
import { startPractice, takePractice } from '../src/core/guide_practice.js';

const chapters=[
  {id:'entry',title:'快捷键',steps:[{id:'keys',title:'音频',desc:'F1 搜索 MIDI 联动'}]},
  {id:'music',title:'曲库',steps:[{id:'pair',title:'MIDI 联动',desc:'音频'}]},
];
test('guide position follows identifiers, never stale chapter indexes',()=>{
  const cursor=JSON.stringify({chapter:'music',step:'pair'});
  assert.deepEqual(restoreTourCursor(chapters,cursor),{chapter:1,step:0});
  assert.deepEqual(restoreTourCursor([...chapters].reverse(),cursor),{chapter:0,step:0});
  for(const v of ['null','{','{}','[]',cursor.replace('pair','removed')]) assert.equal(restoreTourCursor(chapters,v),null);
});
test('multi-keyword search ranks titles and uses the actual shortcut',()=>{
  assert.deepEqual(findGuideSteps(chapters,'  ＭＩＤＩ   联动 ').map(x=>x.key),['music-pair','entry-keys']);
  assert.equal(findGuideSteps(chapters,'音频 F2',t=>t.replace('F1','F2'))[0].key,'entry-keys');
  assert.equal(findGuideSteps(chapters,'曲库 音频').length,1);
  assert.deepEqual(findGuideSteps(chapters,'  '),[]);
  assert.deepEqual(findGuideSteps(chapters,'[.*]'),[]);
});
test('spotlight crops to viewport and handles CSS zoom and invisible controls',()=>{
  assert.deepEqual(spotlightBox({left:-10,top:20,width:120,height:80},200,100,2),
    {left:0,top:5,width:60,height:50});
  assert.equal(spotlightBox({left:210,top:20,width:90,height:20},200,100),null);
  assert.equal(spotlightBox({left:0,top:0,width:0,height:0},200,100,0),null);
});
test('guide card stays reachable and misses highlighted controls when there is space',()=>{
  for (const [width,height] of [[715,525],[1080,660],[1440,900]]){
    const card={width:416,height:260};
    for (const [left,top] of [[0,0],[width-80,40],[0,height/2],[width-80,height-30]]){
      const box={left,top,width:80,height:30};
      const s=placeGuide(box,{width,height},card);
      const x=parseInt(s.left),y=parseInt(s.top);
      assert.ok(x>=0 && y>=0 && x+card.width<=width && y+card.height<=height);
      assert.ok(x+card.width<=left || x>=left+80 || y+card.height<=top || y>=top+30);
    }
    const result=placeGuide({left:0,top:0,width,height},{width,height},card);
    assert.ok(parseInt(result.top)+card.height<=height);
    assert.ok(parseInt(result.left)+card.width<=width);
  }
});
test('new practice routes browse the right library without starting or replacing playback',()=>{
  const state={ui:{},playing:true},library={prefs:{},browse(mode){this.mode=mode;}};
  for(const [id,mode,tab] of [['localAudio','audio','library'],['link','audio','link'],['play','midi'],['library','midi']]){
    const lesson=lessons.find(l=>l.id===id);
    assert.equal(startPractice(state,lesson,undefined,library),'#/'+lesson.route);
    assert.equal(library.mode,mode);
    if(tab)assert.equal(library.prefs.tab,tab);
    assert.equal(takePractice(state),id);
    assert.equal(state.playing,true);
  }
});
test('legacy course IDs and selected lesson stay valid; groups and new-only practice are distinct',()=>{
  const legacy=lessons.filter(x=>!x.textOnly).map(x=>x.id);
  assert.deepEqual(restoreCourse(JSON.stringify({done:legacy,id:'arrange'})),{done:legacy,id:'arrange'});
  assert.deepEqual(lessons.map((l,i)=>stageOf(i)).reduce((a,n)=>{a[n]=(a[n]||0)+1;return a;},[]),[7,4,2,6,3,4]);
  for (const l of lessons) assert.doesNotMatch(JSON.stringify(l),/四键|键数|\.fufumidi|导入旧工程|4K/);
  const manual=readFileSync(new URL('../../scripts/build-guide-710.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(manual,/四键|四轨按|导入旧工程|音游 4K/);
});
