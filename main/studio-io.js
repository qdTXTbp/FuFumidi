'use strict';
const path = require('node:path');
const fs = require('node:fs');

function registerStudioIO({ipcMain, dialog, spawnEngine}) {
  const sessions = new Map();
  let scanning;
  function command(args, session, progress) {
    return new Promise(resolve => {
      const child = spawnEngine(args,{
        script:'studio_capture.py',
        timeoutMs:session ? 32 * 60 * 1000 : 20000,
        idleTimeoutMs:session ? 20000 : 0,
        onProgress:progress,
        onError:error => resolve({ok:false,error}),
        onDone:(code,{result}) => resolve(code === 0 && result ? result : {ok:false,error:'CAPTURE_UNAVAILABLE'}),
      });
      if (session) {
        session.child = child;
        child.stdin.on('error',() => {});
      }
    });
  }
  ipcMain.handle('studio:inputs',() => {
    if (!scanning) scanning = command(['--list']).finally(() => { scanning = null; });
    return scanning;
  });
  ipcMain.handle('studio:stop-input',({sender}) => {
    const job = sessions.get(sender);
    if (!job) return false;
    job.stop();
    return true;
  });
  ipcMain.handle('studio:start-input',async ({sender,senderFrame},options) => {
    if (senderFrame !== sender.mainFrame || sessions.size) return {ok:false,error:'CAPTURE_BUSY'};
    const {device,rate,channels,block,name,api,exclusive} = options || {};
    if (!Number.isSafeInteger(device) || device < 0 || device > 4096 || ![44100,48000,96000,192000].includes(rate) ||
      ![1,2].includes(channels) || ![64,128,256,512,1024].includes(block) || !['Windows WASAPI','ASIO'].includes(api) ||
      typeof name !== 'string' || !name || name.length > 512) return {ok:false,error:'CAPTURE_BAD_SETTINGS'};
    const job = {stop() {
      if (job.stopped) return;
      job.stopped = true;
      job.child?.stdin.end('stop\n');
    }};
    sender.once('destroyed',job.stop);
    sessions.set(sender,job);
    try {
      const selected = await dialog.showSaveDialog({title:'录制麦克风输入到新 WAV 文件', defaultPath:'Take-'+Date.now()+'.wav',
        filters:[{name:'WAV',extensions:['wav']}]});
      if (selected.canceled || !selected.filePath || job.stopped || sender.isDestroyed()) return {ok:false,canceled:true};
      const destination = selected.filePath;
      if (!path.isAbsolute(destination) || path.extname(destination).toLowerCase() !== '.wav' ||
          fs.existsSync(destination)) return {ok:false,error:'CAPTURE_DEST_EXISTS'};
      const args = ['--dest',destination,'--device',String(device),'--channels',String(channels),
        '--api',api,'--rate',String(rate),'--block',String(block),'--name64',Buffer.from(name).toString('base64')];
      if (exclusive && api === 'Windows WASAPI') args.push('--exclusive');
      const result = await command(args,job,msg => {
        if (!sender.isDestroyed()) sender.send('studio:input-meter',msg);
      });
      if (!result.ok) return result;
      if (!Number.isSafeInteger(result.frames) || result.frames <= 0 || result.rate !== rate ||
          (await fs.promises.stat(destination)).size !== 44 + result.frames * channels * 2)
        return {ok:false,error:'CAPTURE_INCOMPLETE'};
      return {...result,path:destination};
    } catch (err) { return {ok:false,error:String(err.message || err)}; }
    finally {
      sender.removeListener('destroyed',job.stop);
      sessions.delete(sender);
    }
  });
}
module.exports = {registerStudioIO};
