import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MATERIALS, applyMaterial, saveMaterialBlur, loadMaterialBlur, setMaterialOpacity, loadMaterialOpacity, wallpaperBlurFor, wallpaperFilter} from '../src/core/material.js';

test('wallpaper blur and darkness are independent, bounded, and truly off at zero',()=>{
  assert.equal(wallpaperFilter(0,0),'none');
  assert.equal(wallpaperFilter(8,0),'blur(8px)');
  assert.equal(wallpaperFilter('0','18'),'brightness(82%)');
  assert.equal(wallpaperFilter(100,100),'blur(24px) brightness(20%)');
  assert.equal(wallpaperFilter(-8,-9),'none');
  assert.equal(wallpaperFilter('no',null),'brightness(82%)');
});

test('all six materials respect a saved 0/40 px, restore, and survive remounts',t=>{
  const values=new Map(),css=new Map();
  const el={dataset:{},style:{setProperty:(k,v)=>css.set(k,v)}};
  for(const [name,value] of Object.entries({
    document:{documentElement:el},
    localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)}
  })){
    const saved=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{if(saved)Object.defineProperty(globalThis,name,saved);else delete globalThis[name];});
  }
  const expected=[24,18,24,8,14,0];
  for(const [i,p] of MATERIALS.entries()){
    saveMaterialBlur(null);setMaterialOpacity(null);
    applyMaterial(p.id);
    assert.equal(css.get('--mat-blur'),'blur('+expected[i]+'px)');
    assert.equal(css.get('--mat-filter')==='none',expected[i]===0);
    for(const px of [0,40]){
      saveMaterialBlur(px);setMaterialOpacity(px);
      css.clear();applyMaterial(p.id);
      assert.equal(loadMaterialBlur(),px);assert.equal(loadMaterialOpacity(),px);
      assert.equal(css.get('--mat-filter')==='none',px===0);
      assert.equal(css.get('--mat-blur'),'blur('+px+'px)');
      assert.equal(css.get('--mat-opacity'),px+'%');
    }
  }
  values.clear();applyMaterial('invalid');
  assert.equal(css.get('--mat-blur'),'blur(24px)');
  assert.equal(el.dataset.material,'default');
  assert.equal(wallpaperBlurFor({}),22);
  assert.equal(wallpaperBlurFor({wallpaper_blur:0}),0);
  assert.equal(wallpaperBlurFor({ui_material:'velvet'}),0);
  saveMaterialBlur(0);applyMaterial('default');
  assert.equal(wallpaperBlurFor({ui_material:'default'}),0);
  assert.equal(wallpaperBlurFor({wallpaper_blur:11}),11);
  saveMaterialBlur(null);assert.equal(wallpaperBlurFor({wallpaper_blur:null}),22);
});
