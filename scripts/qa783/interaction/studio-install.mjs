// Check a locally trained, non-diagnostic bank through the actual studio UI.
// FU_STUDIO_BANK is the exported package. FU_STUDIO_VOCODER is its local dependency.
import {run} from './ui.mjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const source=fs.realpathSync(process.env.FU_STUDIO_BANK);
const decoder=fs.realpathSync(process.env.FU_STUDIO_VOCODER);
const manifest='studio-manifest.json';
const info=JSON.parse(fs.readFileSync(path.join(source,manifest),'utf8'));
assert.ok(info.schema===1 && info.kind==='acoustic' && !info.diagnostic);
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const identity=hash(path.join(source,manifest));
function fixture(from,into,file,expected){
  assert.ok(file.split('/').every(p=>/^[\w.-]+$/.test(p) && p!=='.' && p!=='..'));
  const src=path.join(from,file),dst=path.join(into,file);
  assert.equal(fs.realpathSync(src),src);
  assert.ok(fs.lstatSync(src).isFile());
  fs.mkdirSync(path.dirname(dst),{recursive:true});
  assert.equal(fs.realpathSync(path.dirname(dst)),path.dirname(dst));
  fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL);
  assert.equal(hash(dst),expected||hash(src),file);
}
function copyDecoder(dir){
  fixture(decoder,dir,'vocoder.yaml');
  fixture(decoder,dir,info.vocoder.model,info.vocoder.sha256);
}

process.env.FU_NO_CAPTURE='1';
await run(async({a,$,dir,wait,click,key,log})=>{
  const bank=path.join(dir,'new-bank'), workspace=path.join(dir,'check');
  const vocoder=path.join(dir,'selected-vocoder');
  const edition=key=>path.join(a.dataRoot,key,'edition-2');
  const library=edition('diffsinger-voicebanks');
  const label='Studio-783-QA';
  // Optional comparison of two isolated builds. Only supply an authorised
  // holdout word, never a training or validation excerpt. No fabricated ratings.
  const holdout=process.env.FU_STUDIO_AUTHORIZED_TEST_WORD;
  if(holdout){
    assert.match(holdout,/^[a-z]+$/);
    const base=fs.realpathSync(process.env.FU_STUDIO_BASE);
    const original=JSON.parse(fs.readFileSync(path.join(base,manifest),'utf8'));
    assert.equal(original.kind,'acoustic');assert.equal(original.language,info.language);
    assert.ok(!original.diagnostic && original.vocoder.sha256===info.vocoder.sha256);
    assert.notEqual(hash(path.join(base,manifest)),identity);
    const reference=path.join(library,'Studio-Reference');
    fixture(base,reference,manifest);
    for(const [file,sha] of Object.entries(original.files))fixture(base,reference,file,sha);
  }
  const installed=path.join(library,label);
  fs.mkdirSync(workspace);
  fixture(source,bank,manifest,identity);
  for(const [file,sha] of Object.entries(info.files))fixture(source,bank,file,sha);
  copyDecoder(vocoder);
  const ready=expr=>a.waitFor(expr,{timeout:24000,message:expr});
  const query=s=>'document.querySelector('+JSON.stringify(s)+')';
  const report=()=>$('document.querySelector("[data-ds=report]")?.innerText');
  const check=async name=>{
    const sel='[data-ds-action='+name+']';
    await ready(query(sel+':enabled'));
    await click(sel);
    await a.waitFor('!document.querySelector("[data-ds-action=cancel]")',{timeout:150000,message:'finish '+name});
    await wait(650);
    log('Studio',name,(await report())||await $('document.querySelector("[data-guide=training-add]")?.parentElement.innerText'));
  };
  await click('.rail-item','工作台');
  await click('.gp-tab[data-view=singer]');
  await click('[data-guide=sing-tools]');
  await click('[data-guide=sing-tab-training]');
  await click('.ds-flow button','验证已有声库');
  for(const [name,file] of Object.entries({bank,workspace,vocoder})){
    const button='[data-pick='+name+']';
    fs.writeFileSync(path.join(a.dataRoot,'files.json'),JSON.stringify([file]));
    await click(button);
    await ready(query(button)+'.title==='+JSON.stringify(file));
  }
  await click('[data-ds=language]');await key('Ctrl+A');await a.type(info.language);
  const validate=async()=>{
    await check('validate');
    assert.match(await report(),/推理验证通过/);
    await click('.ds-row input[placeholder="声库名"]');await key('Ctrl+A');await a.type(label);
  };
  await validate();
  const temp=()=>fs.readdirSync(library).filter(f=>f.startsWith('.studio-'));
  await check('install');
  assert.match(await report(),/请先安装匹配的声码器/);
  assert.ok(!fs.existsSync(installed));assert.deepEqual(temp(),[]);
  log('PASS unavailable runtime vocoder leaves no partial bank');
  copyDecoder(path.join(edition('diffsinger'),'vocoder'));
  await validate();
  await check('install');
  await ready('!document.querySelector("[data-ds-action=cancel]")');
  await ready(query('[data-guide=training-add]:enabled'));
  const details=await $(query('[data-guide=training-add]')+'.parentElement.innerText');
  log('Bank',details);
  assert.equal((details.match(/已就绪/g)||[]).length,3);
  assert.equal(hash(path.join(installed,manifest)),identity);
  for(const [file,sha] of Object.entries(info.files)){
    assert.equal(hash(path.join(installed,file)),sha,file);
    assert.equal(hash(path.join(source,file)),sha,file);
  }
  assert.deepEqual(temp(),[]);assert.deepEqual(a.consoleErrors,[]);
  const saved={manifest:identity,files:Object.keys(info.files).length,language:info.language,
    acousticSteps:info.models.acoustic.steps,durationSteps:info.models.duration.steps};
  fs.writeFileSync(path.join(a.evidence,'studio-install.json'),JSON.stringify(saved,null,2));
  log('PASS installed bank and source hashes, staging cleanup',saved);
  await click('[data-guide=training-add]');
  await ready(query('[data-guide=sing-check-note]:enabled'));
  const choice=await $(query('[data-guide=roll-choose]')+'.title');
  log('Singer selected',choice);
  await click('[data-guide=sing-check-note]');
  const state='.phrases .state';
  await a.waitFor(query(state+'.ready')+'||'+query(state+'.bad'),{timeout:55000,message:'audition result'});
  const result=await $('(e=>[e.innerText,e.title,e.classList.contains("ready")])('+query(state)+')');
  log('Audition',result);
  assert.ok(result[2],result[1]);
  assert.equal(result[1],'');
  const audition=query('.phrases button.primary');
  const failed=query(state+'.bad');
  await ready(audition+'.innerText.includes("停止") || '+failed);
  await ready(audition+'.innerText.includes("试听本句") || '+failed);
  assert.ok(!await $('!!'+failed),'phrase playback error');
  if(info.language==='en')assert.equal(await $(query('.phrases .words')+'.title'),'ah');
  log('PASS studio added track and first-note playback');
  if(holdout){
    const tools=async()=>{
      if(!await $('!!document.querySelector("[data-guide=sing-tab-training]")?.getClientRects().length'))
        await click('[data-guide=sing-tools]');
    };
    await tools();await click('[data-guide=roll-phrases]');
    await click('[data-guide=sing-phrase-lyrics]');
    await click('.singdlg-ta');await key('Ctrl+A');await a.type(holdout);
    await click('.singdlg-foot button','填入');
    await ready(query('.phrases .words')+'.title==='+JSON.stringify(holdout));
    await tools();await click('[data-guide=sing-tab-training]');
    await click('[data-guide=ds-local]');
    await click('[data-ds-listen] summary');
    const bank='[data-ds-candidate]';
    await ready('Array.from(document.querySelectorAll("'+bank+'")).filter(e=>e.value&&!e.disabled).length===2');
    const pair=await $('Array.from(document.querySelectorAll("'+bank+'"),e=>e.value)');
    assert.deepEqual(pair.map(x=>path.basename(x)).sort(),[label,'Studio-Reference'].sort());
    const compare='[data-ds-compare]';
    await click('[data-ds-listen] fieldset input[value=sustain]');
    assert.equal(await $(query(compare)+'.disabled'),true);
    await click('[data-ds-consent]');
    await ready(query(compare+':enabled'));await click(compare);
    const take=i=>'[data-ds-audition="'+i+'"]';
    const issue='[data-ds-listen] [role=alert]';
    await a.waitFor(query(take(1))+'||'+query(issue),{timeout:90000,message:'two takes'});
    assert.equal(await $(query(issue)+'?.innerText||""'),'');
    for(const i of [0,1]){
      await click(take(i));
      await ready(query(take(i))+'.innerText.includes("再听一次")');
    }
    const empty=await $('Array.from(document.querySelectorAll(".take input"),e=>e.value)');
    assert.equal(empty.length,10);assert.ok(empty.every(v=>v===''));
    assert.ok(await $(query('[data-ds-listen] button.primary:disabled')+'?.innerText.includes("揭晓顺序")'));
    assert.equal(await $('document.querySelectorAll(".take b").length'),0);
    log('PASS blinded A/B: two completed playbacks, no ratings, reveal remains locked');
  }
  assert.deepEqual(a.consoleErrors,[]);
},{w:1420,h:930});
