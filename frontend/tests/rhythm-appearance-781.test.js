import test from 'node:test';
import assert from 'node:assert/strict';
import { preset, cleanTheme, themePackage, importTheme } from '../src/core/rhythm/theme.js';
import { layout } from '../src/core/rhythm/recital-paint.js';
import { fourKeyArc, fourKeyFloorOffset } from '../src/core/rhythm/draw.js';

test('theme flags round trip without changing existing appearance packages',async()=>{
  const original=preset();
  const legacy=await themePackage(original);
  assert.equal(legacy.minimum,'7.7.2');
  assert.equal(legacy.theme.hints,false);
  assert.deepEqual(await themePackage({...original,guides:true,centerGuide:false,chordLinks:true,comboFx:true}),legacy);
  const quick={guides:false,centerGuide:true,chordLinks:false,comboFx:false};
  const file=await themePackage({...original,...quick,hints:true,previewSpread:.37});
  assert.equal(file.minimum,'7.8.1');
  const applied=await importTheme(file);
  assert.equal(applied.hints,true);
  assert.ok(!Object.hasOwn(applied,'previewSpread'));
  for(const [key,value] of Object.entries(quick))assert.equal(applied[key],value);
  const modified={...file,theme:{...file.theme,comboFx:true}};
  await assert.rejects(importTheme(modified),/invalid/);
});

test('spread interpolates only in the preview and keeps the end point fixed',()=>{
  for(const source of [0,10,25]){
    const base=cleanTheme({...preset(source),layout:'fan'});
    const entry={...base,previewSpread:0},exit={...base,previewSpread:1};
    const geo=(s,preview=true)=>layout(1440,820,s,{},preview);
    const a=geo(entry),b=geo(exit),mid=geo({...base,previewSpread:.5});
    assert.ok(a.x(0,0)<mid.x(0,0)&&mid.x(0,0)<b.x(0,0));
    for(let i=0;i<6;i++){
      assert.equal(a.x(i),b.x(i));
      assert.equal(a.y(i),b.y(i));
      assert.equal(geo(entry,false).x(i,0),geo(exit,false).x(i,0));
    }
  }
});

test('four-key target rail and finger targets stay symmetric and clear of the bottom edge',()=>{
  assert.equal(fourKeyFloorOffset(),92);
  assert.equal(fourKeyFloorOffset(-300),80);
  assert.equal(fourKeyFloorOffset(48),140);
  for(const height of [360,720,2160]){
    const curve={layout:'arc',arc:4};
    for(let i=0;i<4;i++){
      assert.equal(fourKeyArc({layout:'line',arc:4},i,height),0);
      assert.equal(fourKeyArc(curve,i,height),fourKeyArc(curve,3-i,height));
    }
    assert.ok(fourKeyArc(curve,0,height)<fourKeyArc(curve,1,height));
  }
});
