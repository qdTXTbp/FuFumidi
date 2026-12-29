import test from 'node:test';
import assert from 'node:assert/strict';
import { preset, cleanTheme, themePackage, importTheme } from '../src/core/rhythm/theme.js';
import { layout } from '../src/core/rhythm/recital-paint.js';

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

test('six-lane rail and finger targets stay symmetric and clear of the bottom edge',()=>{
  for(const h of [360,720,1080])for(const w of [720,1280,1920])for(const line of [0,48,100]){
    for(const kind of ['line','arc','fan']){
      const g=layout(w,h,cleanTheme({...preset(0),layout:kind,arc:4}),{line});
      for(let i=0;i<6;i++){
        assert.ok(g.y(i)>g.top&&g.y(i)+g.radius<h);
        assert.ok(Math.abs(g.y(i)-g.y(5-i))<1e-5);
        assert.ok(Math.abs(g.x(i)+g.x(5-i)-w)<1e-5);
        if(i)assert.ok(g.x(i)>g.x(i-1));
      }
    }
  }
});
