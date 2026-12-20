'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { registerPortableDownload, parseChecksum } = require('../main/update-portable');

const file = 'FuFumidi-7.5.4-win-x64-unpacked.zip';
const payload = Buffer.from('portable fixture');
const hash = createHash('sha256').update(payload).digest('hex');
function portable(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-portable-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true,maxRetries:5}));
  const dest = path.join(dir,file);
  const ipc = {}, phases = [], requests = [];
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (_, data) => phases.push(data.phase),
  });
  const event = {sender};
  registerPortableDownload({
    ipcMain: { handle:(name,fn) => { ipc[name] = fn; } },
    dialog: { showOpenDialog:async () => ({canceled:false,filePaths:[dir]}) },
    BrowserWindow: {fromWebContents:()=>null},
    currentChannel: () => 'stable',
    resolveRelease: async () => ({ channel:'stable', release:{
      tag_name:overrides.tag || 'v7.5.4', prerelease:false,
      assets:[{name:file,size:payload.length,browser_download_url:'https://example.org/wrong'}],
    } }),
    orderUpdateUrls: (_channel,urls) => urls,
    transferOptions: (_channel,urls) => ({urls,preferredUrl:urls[0]}),
    transferStats: p => p,
    fast: {
      downloadBuffer: async ({url}) => {
        requests.push(url);
        return {ok:true, bytes:Buffer.from(overrides.list ?? hash + '  ' + file + '\r\n')};
      },
      downloadFast: async options => {
        requests.push(options.preferredUrl);
        assert.equal(options.expectSize,payload.length);
        assert.equal(path.dirname(path.dirname(options.dest)),fs.realpathSync(dir));
        assert.notEqual(options.dest,dest);
        options.onProgress({received:payload.length});
        if (overrides.during) await overrides.during({ipc,event,dest,ctrl:options.ctrl});
        fs.writeFileSync(options.dest,overrides.corrupt ? Buffer.from('bad') : payload);
        return {host:'cnb.cool',size:payload.length};
      },
    },
  });
  return {start: () => ipc['update:downloadPortable'](event,{path:'../a',url:'https://example.org/wrong'}),
    status: () => ipc['update:portableStatus'](),dest,dir,phases,requests,sender};
}

test('便携包校验表按完整文件名唯一匹配，兼容二进制标记与 CRLF', () => {
  assert.equal(parseChecksum(hash + ' *' + file + '\r\n',file),hash);
  assert.equal(parseChecksum(hash + '  ' + file + '  817421001', file), hash);
  assert.equal(parseChecksum(hash + '  ' + file + '  8174x', file), '');
  assert.equal(parseChecksum(hash + '  ' + file + '.bak',file),'');
  assert.equal(parseChecksum((hash + '  ' + file + '\n').repeat(2),file),'');
});

test('仅用官方校验表，校验通过的便携 ZIP 只保存到用户选定文件夹', async t => {
  const h = portable(t);
  assert.deepEqual(await h.start(),{ok:true,file,sha256:hash});
  assert.deepEqual(h.phases,['checking','choosing','downloading','verifying','saving','done']);
  assert.deepEqual(h.requests.map(s=>new URL(s).host),['cnb.cool','cnb.cool']);
  assert.equal(h.status().phase,'done');
  assert.deepEqual(fs.readFileSync(h.dest),payload);
  assert.deepEqual(fs.readdirSync(h.dir),[file]);
  assert.equal((await h.start()).code,'EXISTS');
  assert.deepEqual(fs.readFileSync(h.dest),payload);
  assert.equal(h.sender.listenerCount('destroyed'),0);
});

test('名称穿越或预发布版本不得进入稳定版文件名', async t => {
  for (const tag of ['v7.5.4/../../x','v7.5.4-beta.1']) {
    const h = portable(t,{tag});
    assert.equal((await h.start()).code,'VERSION');
    assert.equal(h.requests.length,0);
  }
});

test('缺少可信摘要、内容损坏均不得落盘', async t => {
  for (const [opt,code] of [[{list:''},'CHECKSUM'],[{corrupt:true},'MISMATCH']]) {
    const h = portable(t,opt);
    assert.equal((await h.start()).code,code);
    assert.deepEqual(fs.readdirSync(h.dir),[]);
    assert.ok(h.requests.every(url=>['cnb.cool','github.com'].includes(new URL(url).host)));
  }
});

test('下载期间出现的同名用户文件不被替换', async t => {
  const h = portable(t,{during:({dest})=>fs.writeFileSync(dest,'user')});
  assert.equal((await h.start()).code,'EXISTS');
  assert.deepEqual(fs.readdirSync(h.dir),[file]);
  assert.equal(fs.readFileSync(h.dest,'utf8'),'user');
});

test('下载互斥，只有发起窗口能取消，取消及窗口销毁均清理临时文件并释放锁', async t => {
  for (const destroyed of [false,true]) {
    const h = portable(t,{during:async ({ipc,event,ctrl}) => {
      assert.equal((await ipc['update:downloadPortable'](event)).code,'BUSY');
      assert.equal(ipc['update:cancelPortable']({sender:{}}),false);
      if (destroyed) event.sender.emit('destroyed');
      else assert.equal(ipc['update:cancelPortable'](event),true);
      assert.equal(ctrl.signal.aborted,true);
    }});
    assert.equal((await h.start()).code,'CANCELLED');
    assert.equal(h.status().phase,'cancelled');
    assert.deepEqual(fs.readdirSync(h.dir),[]);
  }
});
