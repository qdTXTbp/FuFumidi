// E2E：源码包 A/B 可视化已接入现有「可视化」页与视频导出模板。
import { encodeMidi } from '../../../frontend/src/core/midi.js';
const mk = (start,end,midi,vel=100,ch=0)=>({start,end,midi,vel,ch});
const tracks=[{name:'Piano',ch:0,program:0,ccs:[],events:[],notes:[]},{name:'Strings',ch:1,program:48,ccs:[],events:[],notes:[]},{name:'Drums',ch:9,program:0,ccs:[],events:[],notes:[]}];
for(let i=0;i<26;i++){ const s=i*240, e=s+200; tracks[0].notes.push(mk(s,e,60+[0,4,7,12,7,4][i%6],90,0)); if(i%2===0) tracks[1].notes.push(mk(s,e+120,48+[0,7,12][i%3],75,1)); if(i%4===0) tracks[2].notes.push(mk(s,e,36+(i%2?1:0),100,9)); }
const MIDI=Array.from(encodeMidi(tracks,{division:480}));
export default async function(app){
  await app.waitFor('!!window.__fufumidiE2E',{timeout:20000,message:'E2E 测试钩子已注册'});
  if(!(await app.eval('!!window.__fufumidiE2E.hasSong()'))){
    await app.eval("window.__fufumidiE2E.importMidi('viz-replica-ui.mid', "+JSON.stringify(MIDI)+")");
    await app.waitFor('window.__fufumidiE2E.hasSong()',{timeout:20000,message:'可视化曲目已导入'});
  }
  await app.navigate('#/viz');
  await app.waitFor('!!document.querySelector("#vizRoll") && !!document.querySelector(".viz-page")',{timeout:20000,message:'可视化页已挂载'});
  const clickText=async(txt)=>{ const ok=await app.eval('(()=>{const b=[...document.querySelectorAll("button")].find(x=>x.textContent.trim()==='+JSON.stringify(txt)+'); if(!b)return false;b.click();return true})()'); app.assert(ok,'可点击按钮 '+txt); await new Promise(r=>setTimeout(r,700)); };
  await clickText('镜头石阶');
  app.assert((await app.eval('document.querySelector(".vc-head b")?.textContent'))==='镜头石阶','A 模式标题切换');
  app.assert(await app.eval('!!document.querySelector(".viz-replica-bar")'),'A 模式选项条显示');
  app.assert(await app.eval('!!document.querySelector(".viz-replica-bar") && [...document.querySelectorAll(".viz-replica-bar .chip-btn")].some(b=>b.textContent.trim()==="自适应")'),'A 镜头/标签选项可操作');
  const aNonBlank=await app.eval('(()=>{const c=document.querySelector("#vizRoll");const d=c.getContext("2d").getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data;return d[3]>0})()');
  app.assert(aNonBlank,'A 画布已绘制');
  await clickText('光尾');
  app.assert((await app.eval('document.querySelector(".vc-head b")?.textContent'))==='JMBox 光尾','B 模式标题切换');
  app.assert(await app.eval('!!document.querySelector(".viz-replica-bar") && [...document.querySelectorAll(".viz-replica-bar .chip-btn")].some(b=>b.textContent.trim()==="单弧线")'),'B 原版选项可操作');
  const bNonBlank=await app.eval('(()=>{const c=document.querySelector("#vizRoll");const d=c.getContext("2d").getImageData(Math.floor(c.width/2),Math.floor(c.height/2),1,1).data;return d[3]>0})()');
  app.assert(bNonBlank,'B 画布已绘制');
  await app.navigate('#/convert');
  await app.waitFor('!!document.querySelector(".conv-form")',{timeout:20000,message:'视频导出面板已挂载'});
  const opts=JSON.parse(await app.eval('JSON.stringify([...document.querySelectorAll("select")].flatMap(s=>[...s.options]).map(o=>o.value+":"+o.textContent.trim()).filter(s=>/orchestra|neotrail|waterfall|镜头|光尾|瀑布/.test(s)))'));
  app.assert(opts.includes('orchestra:镜头石阶') && opts.includes('neotrail:JMBox 光尾'),'导出模板包含 A/B：'+JSON.stringify(opts));
  const ar=JSON.parse(await app.eval("JSON.stringify(window.__fuVizRender({w:1280,h:720,sec:1.2,visual:'orchestra',png:false,reps:1}))"));
  const br=JSON.parse(await app.eval("JSON.stringify(window.__fuVizRender({w:1280,h:720,sec:1.2,visual:'neotrail',png:false,reps:1}))"));
  app.assert(ar && ar.ms>=0 && ar.visual==='orchestra','A 导出管线可渲染');
  app.assert(br && br.ms>=0 && br.visual==='neotrail','B 导出管线可渲染');
  app.assert(app.exceptions.length===0,'A/B 页面无未捕获异常');
}