// GUI-only checks for long media, tags, artwork, lyrics and APE.
// Run with the synthetic fixtures, never a live audio library.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {hourlySignal} from './large-library-recovery.mjs';
import {ui,desktop} from './large-library.mjs';
const q=JSON.stringify;
const pic='.ai-art img', field='.audio-inspector', current='.audio-now .scrub input';
function visualCover(a) {
  const art='document.querySelector('+q(pic)+')';
  return a.eval('({width:'+art+'.naturalWidth,height:'+art+'.naturalHeight,format:'+art+'.src.split(";")[0]})');
}
function snapshots(dir) {
  return Object.fromEntries(fs.readdirSync(dir).sort().map(n=>{
    const file=path.join(dir,n), st=fs.lstatSync(file);
    assert.ok(st.isFile() && st.size<=10*1024**2);
    return [n,createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
  }));
}
async function openDetail(a,name,cover=true) {
  const {search,wait,first,count,click,dom}=ui(a);
  await search(name);
  await wait(count+'===1 && '+first('.track .song-name b')+'?.innerText==='+q(name));
  await click('.track button','曲目详情');
  await wait(first(field+' strong')+'?.innerText==='+q(name));
  await click('.ai-nav button','信息');
  if(cover)await wait(first(pic)+'?.naturalWidth>0');
  const text=await dom(first('.ai-info')+'.innerText');
  return {text,art:await visualCover(a)};
}

export async function media(a,report,{directory,select,save,capture,cover}) {
  const {library,click,first,count,wait,dom,tab,search}=ui(a);
  report.before=snapshots(directory);
  await library();
  assert.equal(await dom(count),0);
  select(directory);
  await click('[data-audio-folder]');
  const ape=!!report.before['原创脉冲.ape'];
  await wait(count+'==='+(ape?5:4)+' && !'+first('.sound-library .notice[role=status]'),30000);
  report.distinct=await dom(count);
  report.titles=await dom('[...document.querySelectorAll(".track .song-name b")].map(e=>e.innerText)');
  console.log('input',report.titles);
  await capture('input');
  report.playback={};
  for(const name of (ape?['原创脉冲']:[]).concat(['含视频轨','长曲元信息'])) {
    const row=await openDetail(a,name,name==='长曲元信息');
    await capture('meta-'+name);
    const p=report.playback[name]={...row};
    await click('.ai-close');
    const start=performance.now();
    await click('.track .start');
    await wait(first('.track.playing .start[aria-label="暂停"]'),15000);
    p.firstPlayingMs=Math.round(performance.now()-start);
    await tab('正在播放');
    await wait(first('[data-audio-decoder]'));
    p.path=await dom(first('[data-audio-decoder]')+'.innerText');
    p.seconds=Number(await dom(first(current)+'.max'));
    p.start=Number(await dom(first(current)+'.value'));
    await sleep(1250);
    p.next=Number(await dom(first(current)+'.value'));
    assert.ok(p.next-p.start>=1,name+' playback');
    if(name==='原创脉冲') {
      assert.equal(p.path,'本地解码');assert.equal(p.seconds,12);assert.match(p.text,/24 bit/);
    } else {
      assert.ok(Math.abs(p.seconds-3600)<.1);
      if(name==='含视频轨')assert.equal(p.art.width,0,'A video track is not cover art');
      else assert.ok(p.art.width>0);
      await click(current);
      await wait('Number('+first(current)+'.value)>1600');
      p.middle=Number(await dom(first(current)+'.value'));
    }
    await capture('playing-'+name);
    console.log('play',name,q(p));save(report);
    await tab('曲目');
  }
  report.lyrics=[];
  for(const name of ['信号 · 01','高解析']){
    const item=await openDetail(a,name);
    await click('.ai-nav button','歌词');
    await wait(first('.ai-line b'));
    item.lines=await dom('document.querySelectorAll(".ai-line").length');
    assert.equal(item.lines,18);
    await click('.ai-line','',6);
    await wait(first('.ai-line[aria-current=true] b')+'?.innerText==="脉冲 7"');
    await capture('lyrics-'+name);
    await click('.ai-close');
    report.lyrics.push({name,...item});
    save(report);
  }
  await openDetail(a,'长曲元信息');
  select(cover);
  await click('.ai-cover-actions button','更换封面');
  await wait(first(pic)+'?.naturalWidth===286');
  report.custom=await visualCover(a);
  await click('.ai-edit');
  const values={title:'本机显示标题',artist:'本机显示艺术家',album:'本机显示专辑',year:'2024',
    trackNumber:'11',genre:'TestLocal',tags:'仅本机'};
  for(const [key,text] of Object.entries(values)) {
    await click('.ai-form input[name='+key+']');
    await a.key('Ctrl+A');await a.type(text);
  }
  await click('.ai-form button','保存到曲库');
  await wait(first('.ai-name strong')+'?.innerText==="本机显示标题"');
  await capture('new-index');
  await click('.ai-close');
  await search('');
  await wait(count+'==='+report.distinct);
  await click('.s-tools .switch button','专辑');
  await wait('[...document.querySelectorAll(".g-grid .g-desc b")].some(e=>e.innerText==="本机显示专辑")');
  await wait('document.querySelectorAll(".g-grid img[src]").length>=2');
  await capture('albums');
  await click('.s-tools .switch button','歌曲');
  await sleep(550);
  assert.deepEqual(snapshots(directory),report.before);
  report.unchanged=true;
  save(report);
}

export async function mediaRestart(a,report,{capture,directory,save}) {
  const {library,click,first,wait}=ui(a);
  await library();
  const item=report.restart=await openDetail(a,'本机显示标题');
  assert.equal(item.art.width,286);
  assert.match(item.text,/仅本机/);
  assert.match(item.text,/本机显示专辑/);
  await capture('persisted');
  await click('.ai-cover-actions button','恢复原封面');
  await wait(first(pic)+'?.naturalWidth==='+report.playback['长曲元信息'].art.width);
  report.restored=await visualCover(a);
  await capture('restored');
  assert.deepEqual(snapshots(directory),report.before);
  report.unchangedAfterReset=true;
  save(report);
}

// Derive every sample locally. Optional FU_AUDIO_MAC points to a trusted
// Monkey's Audio console encoder. No encoder, SDK, media or credentials ship.
export function makeMedia(directory,source) {
  assert.deepEqual(fs.readdirSync(directory),[]);
  assert.equal(fs.realpathSync(directory),path.resolve(directory));
  const manifest=JSON.parse(fs.readFileSync(path.join(source,'manifest.json'),'utf8'));
  assert.equal(manifest.generation,'Local test chirps, no recorded music');
  const file=n=>path.join(directory,n);
  const input=n=>{
    const f=path.resolve(source,n);
    assert.ok(f.startsWith(path.resolve(source)+path.sep) && fs.realpathSync(f)===f);
    const entry=[...manifest.media,...manifest.sidecars].find(row=>row.file===n);
    assert.ok(entry);
    assert.equal(createHash('sha256').update(fs.readFileSync(f)).digest('hex'),entry.sha256);
    return f;
  };
  for(const item of ['高解析.flac','高解析.lrc','脉冲 VBR.mp3'])
    fs.copyFileSync(input('tags/'+item),file(item),fs.constants.COPYFILE_EXCL);
  const exec=(command,args)=>{
    const child=spawnSync(command,args,{encoding:'utf8',windowsHide:true,timeout:120000});
    assert.equal(child.status,0,child.error?.message||child.stderr);
    return child.stdout;
  };
  const ff=(...args)=>exec('ffmpeg',['-nostdin','-v','error','-n',...args]);
  const cover=input('tags/cover.png');
  const temp=fs.mkdtempSync(path.join(path.dirname(directory),'synthetic-'));
  const wav=path.join(temp,'one-hour.wav');
  hourlySignal(wav);
  try {
    ff('-i',wav,'-i',cover,'-map','0:a','-map','1:v','-metadata','title=长曲元信息',
      '-metadata','album=长曲封面','-metadata','artist=FuFumidi QA','-metadata','track=3/5',
      '-metadata','date=2026','-c:a','flac','-compression_level','0','-threads','1',
      '-c:v','copy','-disposition:v','attached_pic',file('长曲元信息.flac'));
    ff('-f','lavfi','-i','color=c=0x315683:s=64x64:r=1:d=3600','-i',wav,'-map','0:v','-map','1:a',
      '-c:v','libx264','-preset','veryfast','-crf','34','-c:a','aac','-ac','1','-b:a','64k',
      '-ar','24000','-threads','1','-movflags','+faststart','-metadata','title=含视频轨',
      '-metadata','artist=FuFumidi QA','-metadata','album=长曲封面','-f','mp4',file('含视频轨.m4b'));
  } finally {
    fs.unlinkSync(wav);
    fs.rmdirSync(temp);
  }
  ff('-i',cover,'-vf','negate,scale=286:158','-frames:v','1',file('override.png'));
  if(process.env.FU_AUDIO_MAC) {
    const pcm=input('pair/pulse.wav'),ape=file('原创脉冲.ape');
    exec(process.env.FU_AUDIO_MAC,[pcm,ape,'-c2000']);
    const decoded=f=>ff('-i',f,'-map','0:a','-c:a','pcm_s24le','-f','hash','-hash','sha256','-');
    assert.equal(decoded(ape),decoded(pcm));
  } else console.log('SKIP APE: no FU_AUDIO_MAC fixture encoder');
}

if(process.argv[1] && fileURLToPath(import.meta.url)===path.resolve(process.argv[1])) {
  assert.ok(process.argv[2],'Pass the generated QA fixture folder');
  await desktop({},async(a,report,ctx)=>{
    makeMedia(ctx.directory,path.resolve(process.argv[2]));
    await media(a,report,{...ctx,cover:path.join(ctx.directory,'override.png')});
  },mediaRestart,'override.png');
}
