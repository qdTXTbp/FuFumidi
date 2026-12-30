import test from 'node:test';
import assert from 'node:assert/strict';
import {preset, THEMES, themePackage, importTheme} from '../src/core/rhythm/theme.js';
import {layout} from '../src/core/rhythm/recital-paint.js';
import {fieldLocked,themeFields} from '../src/core/rhythm/theme-fields.js';
import {readFileSync} from 'node:fs';
import {parse,compileScript} from 'vue/compiler-sfc';
import {
  moveLayer, galleryOrder, moveCover, applyLayerPose, applyScale, mutatePose, poseFields,
  localPoint, selectionHandles, pickMark,
} from '../src/core/rhythm/theme-transform.js';

test('locked geometry also blocks shared changes through another layer without locking independent settings',()=>{
  const theme=preset(),layer=name=>theme.layers.find(v=>v.key===name);
  layer('tracks').locked=true;
  for(const id of ['curve','layout','color','guides','centerGuide'])assert.equal(fieldLocked(theme,id),true,id);
  for(const id of ['shape','particles','back','tail'])assert.equal(fieldLocked(theme,id),false,id);
  layer('tracks').locked=false;
  layer('ring').locked=true;
  assert.equal(fieldLocked(theme,'curve'),false);
  assert.equal(fieldLocked(theme,'particles'),true);
  assert.equal(fieldLocked(theme,'glow'),true);
  assert.equal(fieldLocked(theme,'burst'),true);
});

test('native control edits make no history on Tab, preserve original keyframe after saturation and cancel cleanly',()=>{
  let theme=preset();
  const snapshot=()=>structuredClone(theme),history=[];
  const fields=themeFields(snapshot,v=>history.push(v),v=>theme=v);
  const target={},other={};
  const layer=()=>theme.layers[3];
  layer().frames=[{scale:1.25}];
  const first=snapshot();
  assert.equal(fields.finish(target),false);
  fields.begin(target);
  applyScale(layer(),fields.initial.layers[3],1.45);
  assert.equal(layer().frames[0].scale,1.45);
  fields.begin(target);
  applyScale(layer(),fields.initial.layers[3],1);
  assert.equal(fields.finish(target),false);
  assert.deepEqual(theme,first);
  assert.equal(history.length,0);
  fields.begin(target);
  layer().scale=1.11;
  fields.begin(target);
  layer().scale=1.17;
  assert.equal(fields.finish(other),false);
  assert.equal(fields.finish(target),true);
  assert.deepEqual(history,[first]);
  fields.begin(other);
  layer().scale=.7;
  assert.equal(fields.cancel(),true);
  assert.equal(layer().scale,1.17);
  assert.equal(history.length,1);
  assert.equal(fields.initial,undefined);
});

test('theme and gallery components compile with input-based history, comparison guards and keyboard sorting',()=>{
  for(const name of ['RhythmThemes','StageControls','RecitalGallery']){
    const filename=name+'.vue';
    const source=readFileSync(new URL('../src/components/rhythm/'+filename,import.meta.url),'utf8');
    const {descriptor,errors}=parse(source,{filename});
    assert.deepEqual(errors,[]);
    compileScript(descriptor,{id:name,inlineTemplate:true});
    if(name==='RhythmThemes'){
      assert.doesNotMatch(source,/(@focus|@pointerdown.capture)="checkpoint"/);
      assert.match(source,/@input.capture="beginField"/);
      assert.match(source,/comparison\.value\|\|busy\.value/);
      assert.match(source,/curveLocked/);
    }
    if(name==='RecitalGallery')assert.match(source,/@keydown="historyKey"/);
    if(name==='StageControls')assert.match(source,/fieldLocked\(theme,'layout'\)/);
  }
});

test('untouched themes serialize without new keys, transformed package round-trips and rejects invalid poses', async()=>{
  for(const theme of THEMES){
    const first=await themePackage(theme);
    assert.equal(first.minimum,'7.7.2');
    const copy=structuredClone(theme);
    for(const v of copy.layers)Object.assign(v,{dx:0,dy:0,angle:360});
    assert.deepEqual(await themePackage(copy),first);
    assert.deepEqual(await importTheme(first),first.theme);
  }
  const custom=preset();
  const grade=custom.layers.find(v=>v.key==='grade');
  Object.assign(grade,{dx:.2,dy:-.1,angle:-45});
  const data=await themePackage(custom);
  assert.equal(data.minimum,'7.8.3');
  assert.deepEqual(await importTheme(data),data.theme);
  data.theme.layers.find(v=>v.key==='heads').dy=.4;
  await assert.rejects(importTheme(data),/invalid/);
});

test('sorting filtered cards leaves hidden slots fixed and reconciles added or removed IDs',()=>{
  const ids=galleryOrder(['A','B','C','D','E'],['X','C','A','B','C']);
  assert.deepEqual(ids,['C','A','B','D','E']);
  assert.deepEqual(moveCover(ids,['C','B','E'],'C','E'),['B','A','E','D','C']);
  assert.deepEqual(moveCover(ids,['C','B','E'],'E','C'),['E','A','C','D','B']);
  assert.deepEqual(ids,['C','A','B','D','E']);
});

test('reordering cannot displace locked layers or the immutable background',()=>{
  const rows=['back','tracks','heads','tails','caps'].map(key=>({key,locked:key==='tails'}));
  for(const [from,to] of [['tracks','back'],['heads','tails'],['caps','heads'],['tails','caps'],['back','tracks']]){
    assert.equal(moveLayer(rows,from,to),rows);
  }
  assert.deepEqual(moveLayer(rows,'heads','tracks').map(v=>v.key),['back','heads','tracks','tails','caps']);
});

test('bounded visual poses never move a six-lane target, hitbox, or timing point',()=>{
  const src=preset();
  const modified=structuredClone(src);
  for(const layer of modified.layers)Object.assign(layer,poseFields({key:layer.key,dx:.7,dy:5,angle:-410}));
  assert.deepEqual(poseFields({key:'tracks',dx:.2,dy:-.2,angle:23}),{});
  assert.deepEqual(poseFields({key:'grade',dx:Infinity,dy:NaN,angle:NaN}),{});
  assert.deepEqual(poseFields({key:'grade',dx:.7,dy:5,angle:-410}),{dx:.4,dy:.16,angle:-50});
  assert.deepEqual(poseFields({key:'caps',dx:.4,dy:.2,angle:363}),{angle:3});
  for(const [width,height] of [[1920,1080],[980,650],[620,850]]){
    const a=layout(width,height,src,{}),b=layout(width,height,modified,{});
    for(const k of ['slot','floor','top','radius'])assert.equal(a[k],b[k]);
    for(let k=0;k<6;k++)for(const q of [0,.3,.6,1]){
      assert.equal(a.x(k,q),b.x(k,q));
      assert.equal(a.y(k,q),b.y(k,q));
    }
  }
  const ops=[];
  const c={translate:(x,y)=>ops.push([x,y]),rotate:r=>ops.push([r])};
  applyLayerPose(c,{},50,40,100,80);
  assert.deepEqual(ops,[]);
  applyLayerPose(c,{dx:.1,dy:-.1,angle:90},50,40,100,80);
  assert.deepEqual(ops,[[60,32],[Math.PI/2],[-50,-40]]);
});

test('scaling keyframes uses the original envelope once, bounded with snap and no cumulative drift',()=>{
  const src={key:'grade',scale:1,frames:[{ms:0,scale:.6},{ms:700,scale:1},{ms:1200,scale:1.4}]};
  const edit=structuredClone(src);
  for(let i=0;i<20;i++)applyScale(edit,src,1.3);
  assert.deepEqual(edit.frames.map(v=>v.scale),[.78,1.3,1.45]);
  mutatePose(edit,src,'scale',.795,0,true);
  assert.deepEqual(edit.frames.map(v=>v.scale),[.55,.8,1.12]);
  mutatePose(edit,src,'move',.037,.016,true);
  mutatePose(edit,src,'rotate',33,0,true);
  assert.deepEqual(poseFields(edit),{dx:.025,dy:.025,angle:30});
  assert.deepEqual(src.frames.map(v=>v.scale),[.6,1,1.4]);
});

test('stage picking follows CSS sizing, prioritizes handles and visible notes, and keeps handles inside a narrow preview',()=>{
  const rect={left:40,top:10,width:500,height:280};
  assert.deepEqual(localPoint(290,80,rect,1000,560),{x:500,y:140});
  const note={key:'heads',x:499,y:140,rx:13,ry:8};
  const back={key:'back',x:490,y:140,rx:200,ry:100};
  const track={key:'tracks',curve:.7,x:500,y:140,rx:10,ry:12};
  assert.equal(pickMark([note,back,track],500,140,null,1000,560).box,note);
  const selected=selectionHandles(note,1000,560);
  for(const op of ['scale','rotate']){
    const p=selected[op];
    assert.equal(pickMark([],p.x,p.y,note,1000,560).operation,op);
    assert.equal(pickMark([],p.x,p.y,note,1000,560,false),null);
  }
  assert.equal(pickMark([track],504,140,null,1000,560).operation,'curve');
  const edge=selectionHandles({...note,x:310,y:11},312,204);
  for(const p of [edge.scale,edge.rotate]){
    assert.ok(p.x>=12&&p.x<=300&&p.y>=12&&p.y<=192);
  }
});
