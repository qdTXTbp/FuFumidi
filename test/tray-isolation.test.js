const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const closing = require('../main/window-close');

const main = fs.readFileSync(path.resolve(__dirname, '..', 'main.js'), 'utf8');
const setup = main.slice(main.indexOf('let _tray = null;'), main.indexOf('function bundledPython()'));
const startup = main.match(/app\.on\('before-quit', \(\) => \{ app\.isQuiting = true; \}\);\s*if \(!E2E_MODE\) setupTray\([^;]+;/);
const tick = () => new Promise(resolve=>setImmediate(resolve));

function boot(options={}) {
  const app=new EventEmitter(), win=new EventEmitter(), wc=win.webContents=new EventEmitter();
  const state={settings:{...options.settings}, requests:[], native:[], writes:0, quit:0, registered:0,
    removed:0, hidden:0, shown:0, destroyed:false, visible:true, busy:!!options.busy, failWrite:false};
  wc.mainFrame={};
  wc.send=(channel,r)=>{assert.equal(channel,'win:closeRequest');state.requests.push(r);};
  wc.isCrashed=()=>!!options.crash;
  wc.isLoadingMainFrame=()=>false;
  wc.isDestroyed=win.isDestroyed=()=>state.destroyed;
  win.isVisible=()=>state.visible;
  win.isMinimized=()=>false;
  win.focus=()=>{};
  win.show=()=>{state.shown++;state.visible=true;};
  win.hide=()=>{state.hidden++;state.visible=false;};
  win.close=()=>{
    let prevented=false;
    win.emit('close',{preventDefault(){prevented=true;}});
    if (prevented) return true;
    if (options.dirty) {
      let discard=false;
      wc.emit('will-prevent-unload',{preventDefault(){discard=true;}});
      if (!discard) return true;
    }
    state.destroyed=true;
    win.emit('closed');
    return false;
  };
  app.quit=()=>{state.quit++;app.emit('before-quit');app.emit('will-quit');};
  class Tray extends EventEmitter {
    constructor(){super();state.registered++;state.tray=this;}
    setToolTip() {}
    setContextMenu(items){if(options.fail) throw Error('no menu');state.menu=items;}
    isDestroyed(){return !!state.removed;}
    destroy(){state.removed++;}
  }
  let handler;
  closing.registerCloseIpc({handle:(key,h)=>{assert.equal(key,'win:answerClose');handler=h;}});
  const reply=(action,patch={},sender=wc,senderFrame=sender.mainFrame)=>
    handler({sender,senderFrame},{id:state.requests.at(-1)?.id,action,...patch});
  const dialog={showMessageBox:async(w,opts)=>{assert.equal(win,w);state.native.push(opts);return options.native||{response:opts.cancelId};}};
  assert.ok(startup,'tray startup must be gated for isolated windows');
  vm.runInNewContext(setup+'\n'+startup[0],{
    app,mainWin:win,E2E_MODE:!!options.e2e,process:{},path,__dirname,dialog,fs:{existsSync:()=>true},
    readSettings:()=>({...state.settings}),storageBusy:()=>state.busy,
    writeSettings:next=>{if(state.failWrite)throw Error('disk full');state.settings=next;state.writes++;},
    require:id=>{assert.equal(id,'./main/window-close');return closing;},console:{warn(){}},
    Tray,Menu:{buildFromTemplate:items=>items},
  });
  return {app,win,wc,state,reply,close:win.close};
}

test('isolated QA never installs or hides to the tray',()=>{
  const qa=boot({e2e:true});
  assert.equal(qa.close(),false);
  assert.equal(qa.state.registered+qa.state.hidden,0);
  qa.app.emit('before-quit');
  assert.equal(qa.app.isQuiting,true);
});

test('new and legacy profiles ask on every close, with one pending request and no implicit save',()=>{
  for(const settings of [{},{close_to_tray:true},{close_to_tray:false},{window_close_action:'bad'}]) {
    const {close,reply,state,app}=boot({settings});
    assert.ok(close());assert.ok(close());
    assert.equal(state.requests.length,1);assert.equal(state.requests[0].mode,'ask');
    assert.ok(reply('shown',{visible:true}).ok);
    assert.ok(reply('cancel',{remember:true}).ok);
    assert.equal(reply('tray').code,'stale');
    assert.ok(close());assert.ok(reply('tray').ok);assert.equal(state.hidden,1);
    state.tray.emit('double-click');
    assert.equal(state.shown,1);
    assert.ok(close());assert.equal(state.requests.length,3);assert.equal(state.writes,0);
    app.emit('before-quit');
    assert.equal(close(),false);
    app.emit('will-quit');
    assert.equal(state.registered,1);assert.equal(state.removed,1);
  }
});
test('remember tray preserves changes made during prompt, explicit tray Quit still exits',async()=>{
  const {close,reply,state}=boot();
  close();state.settings.accent='new';
  assert.ok(reply('tray',{remember:true}).ok);
  assert.deepEqual(state.settings,{accent:'new',window_close_action:'tray'});
  assert.ok(close());assert.equal(state.requests.length,1);assert.equal(state.hidden,2);
  state.menu.at(-1).click();
  assert.equal(state.requests.at(-1).mode,'quit');
  assert.ok(reply('quit',{remember:true}).ok);
  await tick();await tick();
  assert.equal(state.quit,1);assert.equal(state.removed,1);assert.equal(state.writes,1);
});
test('missing tray never strands the user or writes tray preference',async()=>{
  const {close,state,reply}=boot({fail:true,settings:{window_close_action:'tray'}});
  assert.ok(close());assert.equal(state.requests[0].tray,false);
  assert.equal(reply('tray',{remember:true}).code,'no-tray');
  assert.equal(state.hidden+state.writes,0);
  assert.ok(reply('quit',{remember:true}).ok);
  await tick();await tick();
  assert.equal(state.settings.window_close_action,'quit');assert.equal(state.quit,1);assert.equal(state.removed,1);
});
test('untrusted, stale, duplicate and unpersisted replies cannot close or hide the window',()=>{
  const {close,state,reply,wc}=boot();
  close();
  const old=state.requests[0];
  assert.equal(reply('quit',{},{}).code,'stale');
  assert.equal(reply('quit',{},wc,{}).code,'stale');
  assert.equal(reply('yes').code,'invalid');
  wc.emit('did-start-navigation',{},'',false,true);
  close();
  assert.equal(reply('quit',{id:old.id}).code,'stale');
  state.failWrite=true;
  assert.equal(reply('tray',{remember:true}).code,'save');
  assert.equal(state.writes+state.hidden+state.quit,0);
  assert.ok(reply('cancel').ok);
  assert.equal(reply('quit').code,'stale');
});
test('newly started work and previously remembered Quit require a second decision',async()=>{
  for(const settings of [{},{window_close_action:'quit'}]){
    const {close,state,reply}=boot({settings});
    close(); state.busy=true;
    assert.equal(reply('quit',{remember:true}).code,'confirm');
    assert.equal(state.writes+state.quit,0);
    assert.ok(reply('cancel').ok);
    close(); assert.ok(state.requests.at(-1).tasks);
    assert.ok(reply('quit',{confirmed:true,remember:true}).ok);
    await tick();await tick();
    assert.equal(state.settings.window_close_action,'quit');assert.equal(state.quit,1);
  }
});
test('the editor can veto a race with close and the next decision may discard the dirty document',async()=>{
  const {close,state,reply}=boot({dirty:true});
  close();reply('quit');
  await tick();await tick();
  assert.equal(state.destroyed,false);assert.equal(state.requests.at(-1).blocked,true);
  assert.ok(reply('quit',{confirmed:true}).ok);
  await tick();await tick();
  assert.equal(state.quit,1);assert.equal(state.destroyed,true);
});
test('renderer failure offers a native, cancel-first prompt with opt-in remember',async()=>{
  const {close,state}=boot({crash:true,native:{response:0,checkboxChecked:true},settings:{lang:'en'}});
  close();await tick();
  assert.equal(state.native.length,1);
  const box=state.native[0];
  assert.equal(box.defaultId,box.cancelId);assert.equal(box.checkboxChecked,false);
  assert.equal(box.checkboxLabel,'Remember my choice');
  assert.equal(state.settings.window_close_action,'tray');assert.equal(state.hidden,1);
});
