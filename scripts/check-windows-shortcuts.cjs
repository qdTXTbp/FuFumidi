'use strict';
require('../main/stdio').guardOutputPipes();
// Run with Electron on Windows. Use only temporary shortcuts and an invisible
// test window. Do not notify Explorer, register the app, or change real pins.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {app, BrowserWindow, shell} = require('electron');
const root = path.resolve(__dirname,'..');
const packageDir=process.env.FUFUMIDI_TEST_BRAND_PACKAGE;
const archive=packageDir && path.join(path.resolve(packageDir),'resources','app.asar');
const {syncIcons,locations} = require(path.join(archive || root,'main','windows-brand.js'));
// Windows Shell returns expanded targets for links written below an 8.3
// runner profile. Compare the actual paths, including the working directory,
// in the same long form returned by Electron for a packaged executable.
const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'fu-link-')));
for (const key of ['appData','userData','sessionData','temp','logs','crashDumps','desktop','home','documents']) {
  const dir=path.join(temp,key);
  fs.mkdirSync(dir);
  app.setPath(key,dir);
}
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('proxy-server','127.0.0.1:1');
async function check() {
  const win=new BrowserWindow({show:false,skipTaskbar:true,webPreferences:{offscreen:true}});
  try {
    const exe=path.join(archive ? path.resolve(packageDir) : temp,'FuFumidi.exe');
    if (archive) {
      assert(fs.statSync(exe).isFile());
      assert.equal(require(path.join(archive,'package.json')).version,require('../package.json').version);
    } else fs.writeFileSync(exe,'shortcut target only');
    const dirs=locations(app,{ PUBLIC:path.join(temp,'public'), ProgramData:path.join(temp,'shared') });
    assert.ok(dirs.every(dir=>dir.startsWith(temp+path.sep)));
    const programs=path.join(temp,'appData','Microsoft','Windows','Start Menu','Programs');
    const quick=path.join(temp,'appData','Microsoft','Internet Explorer','Quick Launch');
    const pinned=path.join(quick,'User Pinned');
    const targets=[path.join(temp,'desktop'),path.join(temp,'public','Desktop'),programs,
      path.join(programs,'FuFumidi'),path.join(programs,'Startup'),quick,path.join(pinned,'TaskBar'),
      path.join(pinned,'ImplicitAppShortcuts','ab0123cdef'),
      path.join(temp,'shared','Microsoft','Windows','Start Menu','Programs')];
    const links=targets.map((dir,i)=>{
      fs.mkdirSync(dir,{recursive:true});
      const file=path.join(dir,'音乐练习 '+i+'.lnk');
      assert(shell.writeShortcutLink(file,'create',{target:exe,args:'--practice '+i,cwd:temp,
        description:'自定义说明',icon:exe,iconIndex:1,appUserModelId:'test.legacy'}));
      return file;
    });
    const other=path.join(dirs[0],'other.lnk');
    assert(shell.writeShortcutLink(other,'create',{target:process.execPath,description:'leave unchanged'}));
    const original=fs.readFileSync(other);
    const cache=path.join(temp,'icons');
    const source=fs.readFileSync(path.join(root,'build/icon.ico'));
    const bytes=archive ? fs.readFileSync(path.join(archive,'renderer/dist/app-icon.ico')) : source;
    assert.deepEqual(bytes,source);
    const notifications=[];
    const options={win,shell,exe,appId:'test.fufumidi.brand',version:require('../package.json').version,dirs,cache,bytes,
      afterUpdate:true,notify:async files=>notifications.push(files)};
    await syncIcons(options);
    assert.equal(notifications.length,1);
    assert.equal(notifications[0].length,links.length+2);
    for (const [i,file] of links.entries()) {
      const link=shell.readShortcutLink(file);
      assert.equal(link.target,exe);
      assert.equal(link.cwd,temp);
      assert.equal(link.args,'--practice '+i);
      assert.equal(link.description,'自定义说明');
      assert.equal(link.appUserModelId,options.appId);
      assert.equal(link.iconIndex,0);
      assert.equal(path.dirname(link.icon),cache);
      assert.ok(fs.readFileSync(link.icon).equals(bytes));
      assert.ok(notifications[0].includes(file));
    }
    assert.deepEqual(fs.readFileSync(other),original);
    await syncIcons({...options,afterUpdate:false});
    assert.equal(notifications.length,1);
    const pin=links[6];
    assert(shell.writeShortcutLink(pin,'update',{icon:exe,iconIndex:1,appUserModelId:'test.legacy'}));
    await syncIcons({...options,afterUpdate:false});
    assert.equal(notifications.length,2);
    assert.equal(shell.readShortcutLink(pin).appUserModelId,options.appId);
    assert.equal(shell.readShortcutLink(pin).icon,shell.readShortcutLink(links[0]).icon);
    assert.deepEqual(fs.readFileSync(other),original);
    console.log('Windows shell verified:',links.length,'shortcut locations, restored pin and unrelated link preserved');
  } finally { win.destroy(); }
}
app.whenReady().then(check).then(()=>app.exit(0)).catch(err=>{console.error(err);app.exit(1);});
