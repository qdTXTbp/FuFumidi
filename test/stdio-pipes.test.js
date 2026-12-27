'use strict';
const { test } = require('node:test');
const { EventEmitter, once } = require('node:events');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { guardOutputPipes } = require('../main/stdio');

test('a closed log pipe must not end an Electron task or hide a real error', () => {
  const a = new EventEmitter(), b = new EventEmitter();
  guardOutputPipes(a, b);
  guardOutputPipes(a, b);
  for (const stream of [a, b]) {
    assert.equal(stream.listenerCount('error'), 1);
    stream.emit('error', Object.assign(new Error('closed'), { code:'EPIPE' }));
    const disk = Object.assign(new Error('disk'), { code:'ENOSPC' });
    assert.throws(() => stream.emit('error', disk), e => e === disk);
    const found = [];
    stream.on('error', error => found.push(error));
    stream.emit('error', disk);
    assert.deepEqual(found, [disk]);
  }
});

test('worker completes after launcher closes both pipe readers', { timeout:10000 }, async t => {
  const child = spawn(process.execPath, ['-e', `
    require(${JSON.stringify(require.resolve('../main/stdio'))}).guardOutputPipes();
    process.send('ready');
    process.once('message', () => {
      console.log('completed');
      console.error('status');
      setTimeout(() => process.disconnect(), 60);
    });`], {stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
  t.after(() => { if (child.exitCode == null) child.kill(); });
  const done = once(child, 'exit');
  await once(child, 'message');
  child.stdout.destroy();
  child.stderr.destroy();
  child.send('go');
  assert.deepEqual(await done, [0, null]);
});
