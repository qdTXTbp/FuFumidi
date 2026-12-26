// Exercise the production renderer in an isolated Electron profile.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {launchApp,ROOT,ARTIFACTS,sleep} from '../e2e/lib.mjs';

if(!process.argv.includes('--packaged'))delete process.env.FUFUMIDI_E2E_EXECUTABLE;
delete process.env.FUFUMIDI_E2E_ASAR;
delete process.env.FUFUMIDI_UPDATE_TOKEN;
process.env.FUFUMIDI_E2E_HIDDEN='1';
const out=path.join(ARTIFACTS,'library-ui');
fs.mkdirSync(out,{recursive:true});
const app=await launchApp({port:process.argv.includes('--empty')?9846:9845,args:[
  '--mute-audio','--force-device-scale-factor=1','--disable-background-timer-throttling',
  '--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows',
  '--disable-features=CalculateNativeWinOcclusion'
]});
const query=sel=>'document.querySelector('+JSON.stringify(sel)+')';
const wait=sel=>app.waitFor(query(sel),{timeout:20000,message:sel});
const count=sel=>app.eval('document.querySelectorAll('+JSON.stringify(sel)+').length');
const click=async sel=>{await wait(sel);await app.click(sel);};
const assertHit=async sel=>{
  await wait(sel);
  const hit=await app.eval('('+function(selector){
    const b=document.querySelector(selector),r=b.getBoundingClientRect();
    const el=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    return b.contains(el)?true:[b.className,el?.className];
  }+')('+JSON.stringify(sel)+')');
  app.assert(hit===true,sel+' reachable '+JSON.stringify(hit));
};
const input=async(sel,v)=>{
  await wait(sel);
  await app.eval('(()=>{const e='+query(sel)+';e.value='+JSON.stringify(v)+';e.dispatchEvent(new Event("input",{bubbles:true}));})()');
};
async function size(width,height,deviceScaleFactor=1){
  await app.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false});
  await sleep(250);
}
async function snap(name,check=true){
  if(process.argv.includes('--actions'))return;
  await sleep(700);
  const data=await app.eval('('+function(){
    const overflow=[...document.querySelectorAll('.rh-page,.rh-body,.lv-host,.lv-floor,.lv-dock,.lv-actions,.lv-head,.lv-detail,.lv-grade-list,.lv-grade-h,.lv-grade-stats,.lv-bonus,.lv-band,.lv-shelf-label,.lv-home,.lv-top,.lv-picks,.lv-pick,.lv-pl,.lv-drawer[open],.ld-heading,.ld-deck,.ld-cta,.ld-mods,.ld-levels,.ld-card')].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.clientWidth,el.scrollWidth]);
    return {w:innerWidth,h:innerHeight,overflow,host:document.querySelector('.lv-host')?.getBoundingClientRect().toJSON()};
  }+')()');
  console.log(name,JSON.stringify(data));
  const capture=await app.send('Page.captureScreenshot',{format:'png',optimizeForSpeed:true},process.argv.includes('--sharp')?45000:10000)
    .catch(e=>{if(!e.message.startsWith('CDP Page.captureScreenshot'))throw e;return app.capturePng();});
  fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(capture.data,'base64'));
  if(check&&!process.argv.includes('--inspect'))app.assert(!data.overflow.length,name+' fits viewport');
}
async function init(){
  await app.waitFor('window.__fufumidiE2E');
  await app.completeFirstRun();
  if(process.argv.includes('--isolated')){
    const directory=process.argv.includes('--empty')?'library-dist-empty':'library-dist';
    const url=pathToFileURL(path.resolve(ROOT,'..',directory,'index.html')).href;
    await app.send('Page.navigate',{url});
    await app.waitFor('location.pathname.includes("library-dist")&&window.__fufumidiE2E');
    await app.waitFor('document.querySelector(".rail-item")&&!document.querySelector(".lang-welcome-mask")');
  }
  await size(1440,900);
  await click('.rail-item[aria-label="音游"]');
  await wait(process.argv.includes('--empty')?'.lv-reload':'.lv-dock button.play:enabled');
}
const home='.lv-welcome',ready='.lv-dock button.play:enabled',back='[data-library=back]';
async function browse(){
  await snap('home');
  await click('[data-group=all]');
  await wait('.lv-medallion');
  await snap('all');
  await click(back);
  await click('.lv-sleeve[data-group=selection]');
  await wait('.lv-now');
  await snap('album');
  await click('[data-library=advanced]');
  await snap('practice');
  await app.key('Escape');
  await wait('.lv-dock.rh-launch');
  await size(980,640);
  await snap('album-small');
  await click(back);
  await snap('home-small');
  await click('.lv-sleeve[data-group=all]');
  await snap('all-small');
  await click(back);
  await size(1920,1080);
  await snap('home-large');
  await size(1440,900);
  await assertHit('.lv-hero');
  await click('.lv-hero');
  await assertHit('.lv-label');
  await assertHit('.lv-keys button');
  await assertHit('.lv-now');
  await assertHit('.lv-levels button:last-child');
  await assertHit('.lv-create');
  await assertHit(ready);
}
async function music(){
  await wait(ready);
  app.assert(await count('.lv-levels [data-level]')===15,'All chart levels visible');
  await click('[data-level="15"]');
  await wait('[data-level="15"][aria-pressed=true]');
  await wait(ready);
  await click('[data-lanes="4"]');
  await wait('[data-lanes="4"][aria-pressed=true]');
  await wait(ready);
  await click('[data-lanes="6"]');
  await wait('[data-lanes="6"][aria-pressed=true]');
  await wait(ready);
  await click('[data-level="6"]');
  await wait(ready);
  await app.key('S');
  await app.waitFor('document.querySelector(".lv-now em")?.textContent.trim()==="2 / 19"',{message:'S selects the next song'});
  await wait(ready);
  await app.key('W');
  await app.waitFor('document.querySelector(".lv-now em")?.textContent.trim()==="1 / 19"',{message:'W selects the previous song'});
  await wait(ready);
  await click('.lv-label');
  await wait('.lv-play-gloss.audible');
  await click('.lv-label');
  await click('.lv-star');
  await wait('.lv-star[aria-pressed=true]');
  await click(back);
  await click('.lv-sleeve[data-group=favorites]');
  await wait('.lv-medallion');
  app.assert(await count('.lv-medallion')===1,'Only the marked song appears');
  await click(back);
  await click('.lv-sleeve[data-group=all]');
  await wait('.lv-medallion');
  app.assert(await count('[data-group=selection] .lv-medallion')===19,'All 19 featured songs in the grid');
  app.assert(await count('.lv-medallion')<120,'Large collections render one page');
  const titles=await app.eval('[...document.querySelectorAll(".lv-medallion")].map(e=>e.title)');
  await input('.lv-search input',titles[3]);
  await app.waitFor('document.querySelectorAll(".lv-medallion").length===1',{message:'Search result'});
  await click('.lv-medallion');
  await wait(ready);
  await app.waitFor('document.querySelector(".lv-print").title==='+JSON.stringify(titles[3]),{message:'Selected search result'});
  await click('.lv-filter');
  await click('.lv-filters button:last-child');
  app.assert(await count('[data-group=selection] .lv-medallion')===19,'Cleared filter shows all 19 featured songs');
  await click(back);
  await wait(home);
}
async function playlists(){
  await click('[data-library=new]');
  await input('.lv-pl input[type=text]','回廊 · 练习');
  await click('.lv-pl button[type=submit]');
  await wait('.lv-no-songs');
  await wait('[data-library=import]');
  await app.send('Page.setInterceptFileChooserDialog',{enabled:true});
  await click('[data-library=import]');
  await app.eval('('+function(){
    // Existing e2e C4 fixture and a transposed note, both in the temporary profile.
    const transfer=new DataTransfer();
    for(let i=0;i<2;i++){
      const pitch=60+i;
      const bytes=[77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,13,0,144,pitch,100,131,96,128,pitch,0,0,255,47,0];
      transfer.items.add(new File([new Uint8Array(bytes)],(i===0?'练习曲 01 · Piano exercise, a score with an intentionally long filename':'练习曲 02')+'.mid',{type:'audio/midi'}));
    }
    const input=document.querySelector('.lv-host>input[type=file]');
    input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  }+')()');
  await app.send('Page.setInterceptFileChooserDialog',{enabled:false});
  await wait('.lv-now');
  await wait(ready);
  app.assert(await count('.lv-orbit')===1,'Two songs in the new playlist');
  await snap('playlist');
  await click('.lv-path>button');
  await click('[data-library=new]');
  await input('.lv-pl input[type=text]','曲谱 B');
  await click('.lv-members input:first-child');
  await snap('playlist-edit');
  await click('.lv-pl button[type=submit]');
  await wait('.lv-now');
  await click(back);
  await click('.lv-sleeve[data-group=all]');
  await app.waitFor('document.querySelectorAll(".lv-group:not([data-group=collection]) .lv-medallion").length===22',{message:'Shared song belongs to two playlists'});
  const ids=await app.eval('[...document.querySelectorAll(".lv-group:not([data-group=collection]) .lv-medallion")].map(e=>e.dataset.song)');
  app.assert(new Set(ids).size===21,'Unique song count');
  await snap('playlist-grouped');
  await click(back);
  await click('[data-library=expand]');
  await snap('playlist-home');
  await click('[data-library=expand]');
  await click('.lv-sleeve[title^="回廊"]');
  await wait('.lv-now');
  await wait(ready);
  const edit='.lv-actions [aria-label="编辑歌单"]';
  await click(edit);
  await input('.lv-pl input[type=text]','晨星');
  await click('.lv-pl button[aria-pressed=false]');
  await click('.lv-member:first-child button:last-child');
  await click('.lv-pl button[type=submit]');
  await app.waitFor('document.querySelector(".lv-path strong")?.textContent==="晨星"',{message:'Renamed playlist appears immediately'});
  await click('.lv-now');
  const ordered=await app.eval('[...document.querySelectorAll(".lv-medallion")].map(b=>b.title)');
  app.assert(ordered[0]==='练习曲 02','MIDI playlist order changed immediately');
  await click(edit);
  await click('.lv-member:nth-child(2) input');
  await click('.lv-pl button[type=submit]');
  await wait('.lv-now');
  await wait(ready);
  app.assert(await count('.lv-orbit')===0,'Removal affects the edited playlist immediately');
  await click('.lv-path>button');
  await wait('.lv-sleeve[data-group=loose]');
  await wait('.lv-sleeve[title^="晨星 · 1"]');
  await click('.lv-sleeve[data-group=selection]');
  await wait(ready);
}
async function links(){
  await click('.lv-wallet');
  await wait('#rh-tab-themes[aria-selected=true]');
  await click('#rh-tab-library');
  await wait(ready);
  await click('.lv-current');
  await wait('.rc-choose[data-owned=false]');
  await click('.rc-choose[data-owned=false]');
  await wait('.rc-choose[data-owned=false][aria-pressed=true]');
  app.assert(!await count('dialog[open] .rc-use'),'Locked themes cannot be applied from the library');
  const exchange='[...document.querySelectorAll("dialog[open] button")].find(b=>b.textContent.trim()==="前往兑换")';
  await app.waitFor(exchange);
  await app.eval(exchange+'.click()');
  await wait('#rh-tab-themes[aria-selected=true]');
  await click('#rh-tab-library');
  await wait(ready);
  await click('.rh-expand');
  await wait('.rh-expanded');
  await click('.lv-dock .play');
  await wait('.ld-page');
  await snap('difficulty-wide');
  await click('.ld-mods');
  await wait('#co-page[data-page=mods]');
  await click('[data-settings-close]');
  await app.waitFor('!document.querySelector("dialog[open]")');
  await assertHit('.ld-tools button:nth-child(2)');
  await click('.ld-tools button:nth-child(2)');
  await wait('dialog[open][aria-label="演奏指南"]');
  await app.key('Escape');
  await app.waitFor('!document.querySelector("dialog[open]")');
  await click('.ld-switches button:last-child.ld-round');
  await wait('.lv-drawer[open]');
  await app.key('Escape');
  await app.waitFor('!document.querySelector("dialog[open]")');
  await wait('.ld-cta.rh-launch');
  await assertHit('.ld-card.current');
  await app.key('Escape');
  await wait('.rh-expanded .lv-dock .play:enabled');
  await app.waitFor('document.activeElement.closest(".lv-host")',{message:'Focus returns to the record before exiting full screen'});
  // Allow the restored focus to settle before the next independent key.
  await sleep(160);
  await app.key('Escape');
  await app.waitFor('!document.querySelector(".rh-expanded")',{timeout:2000,message:'Escape leaves the expanded record library'});
}
async function graded(){
  // Persist actual completed one-note sessions only in the disposable profile.
  const {decodeScore}=await import('../../frontend/src/core/rhythm/score.js');
  const {autoChart,adapt,settings,chartHash}=await import('../../frontend/src/core/rhythm/chart.js');
  const {Session,replayFrom}=await import('../../frontend/src/core/rhythm/session.js');
  const {recordEvaluation}=await import('../../frontend/src/core/rhythm/evaluation.js');
  const {creditSong}=await import('../../frontend/src/core/rhythm/rewards.js');
  const bytes=[77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,14,131,96,144,60,100,131,96,128,60,0,0,255,47,0];
  const music=await decodeScore(new Uint8Array(bytes),{title:'中央 C · C4'});
  const rows=[];
  let wallet;
  for(const level of ['2','6','9','13']){
    const opts=settings({entry:'free',mode:'fall',level,lanes:6,device:'keyboard',noteMode:'hard'});
    const chart=adapt(await autoChart(music,opts),opts),session=new Session(music,chart,opts);
    for(const n of chart.targets){
      const token='k:'+n.lane;
      session.input({kind:'down',at:n.at,lane:n.lane,pitch:n.pitch,token});
      session.input({kind:'up',at:n.kind==='hold'?n.end:n.at+45,token});
    }
    session.advance(session.timeLimit);
    const replay=replayFrom(session,await chartHash(chart)),summary=session.summary();
    wallet=creditSong(wallet,replay).wallet;
    const record={id:'level-'+level,at:Date.now(),mode:opts.mode,noteMode:opts.noteMode,device:opts.device,level,lanes:6,
      entry:opts.entry,rule:opts.rule,category:summary.category,board:replay.board,musicKey:music.key,version:1,
      title:music.title,score:summary.score,best:summary.best,accuracy:summary.accuracy,...recordEvaluation(summary)};
    rows.push({record,replay,opts});
  }
  app.assert(wallet.balance===120,'Completed sessions award 120 total');
  await app.eval('('+function({rows,wallet,bytes,length}){
    return new Promise((resolve,reject)=>{
      const open=indexedDB.open('FuFumidi-Rhythm',1);
      open.onsuccess=()=>{
        const db=open.result,tx=db.transaction(['songs','records','replays','profile','metadata'],'readwrite');
        const {musicKey:key,title}=rows[0].record;
        for(const row of rows){
          tx.objectStore('records').put(row.record,row.record.id);
          tx.objectStore('replays').put(row.replay,row.record.id);
        }
        tx.objectStore('songs').put(new Uint8Array(bytes),key);
        tx.objectStore('metadata').put({title,key,count:1,length,sequence:0,at:Date.now()},key);
        tx.objectStore('profile').put({selected:key,preferences:rows.at(-1).opts},'preferences');
        tx.objectStore('profile').put(wallet,'recitalWallet');
        tx.oncomplete=()=>{db.close();window.__seeded=true;resolve(true);};
        tx.onabort=()=>reject(tx.error);
      };
      open.onerror=()=>reject(open.error);
    });
  }+')('+JSON.stringify({rows,wallet,bytes,length:music.length})+')');
  await app.send('Page.reload',{});
  await app.waitFor('!window.__seeded&&window.__fufumidiE2E&&document.querySelector(".rail-item")');
  await click('.rail-item[aria-label="音游"]');
  await wait(ready);
  await click('.lv-hero');
  await wait('.lv-now');
  await wait(ready);
  app.assert(await count('.lv-badge [data-rating="3"]')===4,'Each band receives the stored perfect rating');
  app.assert(await app.eval('document.querySelector(".lv-wallet").textContent.trim()==="120"'),'Shared wallet display');
  await snap('album-rated');
  await app.key('F');
  await wait('.ld-page');
  app.assert(await count('.ld-reward')===0,'Claimed bonuses stay hidden');
  app.assert(await count('.ld-result')===4,'Each card reflects its full completed performance');
  await snap('difficulty-rated');
  await size(980,640);
  await snap('difficulty-rated-small');
  await click('.ld-lanes button:first-child');
  await wait('.ld-lanes button:first-child[aria-pressed=true]');
  await wait('.ld-cta .play:enabled');
  app.assert(await count('.ld-result,.ld-reward')===0,'4K has separate records but shares rewards with 6K');
}
async function empty(){
  await wait(home);
  app.assert(await count('.lv-sleeve[data-group]')===2,'All and favorites remain available');
  app.assert(await count('.lv-dock .play:disabled')===1,'Launch unavailable without music');
  await assertHit('.lv-reload');
  await snap('empty');
  await click('.lv-sleeve[data-group=all]');
  await wait('.lv-no-songs');
  await click(back);
  await click('[data-library=new]');
  await input('.lv-pl input[type=text]','第一张唱片');
  await click('.lv-pl button[type=submit]');
  await wait('.lv-no-songs');
  await assertHit('[data-library=import]');
  await snap('empty-playlist');
}
async function collection(){
  await wait(home);
  const first='.lv-sleeve[data-group^=album-]';
  await wait(first);
  const total=await app.eval('document.querySelector(".lv-sleeve[data-group=all]").title');
  app.assert(total.endsWith('150'),'All songs counted once');
  app.assert(await count(first)===13,'The 13 soundtrack albums are available offline');
  await snap('collection');
  await click('[data-library=expand]');await snap('all-albums');await click('[data-library=expand]');
  for(let i=0;i<13;i++){
    await app.eval('document.querySelectorAll(".lv-sleeve[data-group^=album-]")['+i+'].click()');
    await wait('.lv-now');await wait(ready);
    const size=i===11?11:10;
    await app.waitFor('document.querySelector(".lv-now em")?.textContent.trim()==="1 / '+size+'"',{message:'First dynamically loaded MIDI'});
    await app.key('W');
    await app.waitFor('document.querySelector(".lv-now em")?.textContent.trim()==="'+size+' / '+size+'"',{message:'Last dynamically loaded MIDI'});
    await wait(ready);
    if(i===0||i===12)await snap('collection-'+i);
    await click(back);await wait(home);
  }
}
async function difficulty(){
  await wait(ready);
  await app.key('F');
  await wait('.ld-page');
  await assertHit('.ld-card.current');
  await assertHit('.ld-cta .play:enabled');
  app.assert(await count('.ld-card')===4,'Four difficulty bands');
  app.assert(await count('.ld-reward')===3,'Three initial currency bonuses');
  await snap('difficulty');
  await click('.ld-card[data-band="3"]');
  await click('.ld-page [data-level="15"]');
  await wait('.ld-page [data-level="15"][aria-pressed=true]');
  await wait('.ld-cta .play:enabled');
  await app.key('R');
  await wait('[data-pair]');
  await snap('difficulty-duet');
  await app.key('Escape');
  await app.waitFor('!document.querySelector("dialog[open],[aria-modal=true]")');
  await click('.ld-card[data-band="1"]');
  await wait('.ld-card.current[data-band="1"]');
  await wait('.ld-cta .play:enabled');
}
async function keyboard(){
  await difficulty();
  await app.key('F');
  await wait('.rs-hold');
  await click('.rs-hold');
  await wait('.rs-veil');
  const exit='[...document.querySelectorAll(".rs-panel button")].find(x=>x.innerText.trim()==="退出演奏")';
  await app.waitFor(exit);
  await app.eval(exit+'.click()');
  await app.waitFor('!document.querySelector(".rh-stage,.rs-veil,[aria-modal=true],dialog[open],#rh-panel[inert]")',{message:'Stage released focus'});
  if(await count('.ld-page'))await app.key('Escape');
  await wait(ready);
  await app.eval('document.activeElement.blur()');
  await app.key('R');
  await wait('#rh-tab-studio[aria-selected=true]');
  await click('#rh-tab-library');
  await wait(ready);
}
async function locales(){
  const index=await app.eval('[...document.querySelectorAll(".primary-rail .rail-item")].findIndex(b=>b.classList.contains("on"))');
  for(const [lang,mode,title] of [['en','light','Playlists'],['ja','dark','プレイリスト']]){
    await size(980,640);
    await app.eval('window.__pendingReload=true; localStorage.setItem("fufumidi_lang","'+lang+'"); localStorage.setItem("fufumidi_mode","'+mode+'"); true;');
    await app.send('Page.reload',{});
    await app.waitFor('!window.__pendingReload&&window.__fufumidiE2E&&document.querySelector(".primary-rail .rail-item")',{message:'Reload with '+lang+' UI'});
    await app.eval('document.querySelectorAll(".primary-rail .rail-item")['+index+'].click()');
    await wait(ready);
    await app.waitFor('document.querySelector(".lv-shelf-label")?.textContent.includes('+JSON.stringify(title)+')',{message:'Translated playlist UI'});
    await snap('home-'+lang);
    await click('.lv-sleeve[data-group=all]');
    await wait('.lv-medallion');
    await snap('all-'+lang);
    await click(back);
    await click('.lv-sleeve[data-group=selection]');
    await snap('album-'+lang);
    await assertHit('.lv-label');
    await assertHit(ready);
    await app.key('F');
    await wait('.ld-page');
    await snap('difficulty-'+lang);
    await app.key('Escape');
    await wait(ready);
  }
}
async function sharp(){
  await size(1920,1200,2);
  await wait('.lv-sleeve[data-group=selection]');
  await click('.lv-sleeve[data-group=all]');
  await wait('.lv-medallion');
  await app.waitFor('[...document.querySelectorAll("[data-group=selection] .lv-medallion canvas")].every(c=>c.width>16)',{message:'All visible high-DPI sleeves painted'});
  const distinct=await app.eval('new Set([...document.querySelectorAll("[data-group=selection] .lv-medallion canvas")].map(c=>c.toDataURL())).size');
  app.assert(distinct===19,'All 19 catalogue illustrations painted');
  await snap('catalogue-hidpi');
  await click(back);
  await click('.lv-sleeve[data-group=selection]');
  await assertHit('.lv-label');
  await snap('album-hidpi');
}
try{
  await init();
  if(process.argv.includes('--locales'))await locales();
  else if(process.argv.includes('--sharp'))await sharp();
  else if(process.argv.includes('--collection'))await collection();
  else if(process.argv.includes('--empty'))await empty();
  else if(process.argv.includes('--graded'))await graded();
  else if(process.argv.includes('--links'))await links();
  else if(process.argv.includes('--difficulty')){
    await click('.lv-hero');
    await difficulty();
    await size(980,640);
    await snap('difficulty-small');
    await size(1920,1200,2);
    await snap('difficulty-hidpi');
  }
  else if(!process.argv.includes('--actions'))await browse();
  else await click('.lv-hero');
  if(!['--screens','--locales','--sharp','--difficulty','--collection','--empty','--graded','--links'].some(x=>process.argv.includes(x))){
    await music();
    await playlists();
    await keyboard();
  }
  app.assert(!app.consoleErrors.length,'No renderer errors');
  console.log('Passed',app.steps.length,'checks');
}catch(e){
  console.log('error',e.message,'renderer',JSON.stringify(app.consoleErrors).slice(-1250));
  console.log('screen',await app.eval('({url:location.pathname,active:document.activeElement?.outerHTML.slice(0,100),overlay:document.querySelector("dialog[open],[aria-modal=true]")?.outerHTML.slice(0,80),text:document.body.innerText.slice(-760)})'));
  if(!e.message.includes('captureScreenshot'))await snap('failure',false);
  throw e;
}finally{await app.close();}
