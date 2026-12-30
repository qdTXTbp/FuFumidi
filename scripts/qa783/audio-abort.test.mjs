// Exercise the interval after FFmpeg exits and before its pipes finish closing.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

const require=createRequire(import.meta.url);

test('decoder exit before stdout drains cannot turn a cancelled range into success',async t=>{
  const started=Promise.withResolvers();
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  t.mock.method(require('node:child_process'),'spawn',()=>{
    started.resolve();
    return child;
  });
  const {createAudioProbe}=require('../../main/audio-probe.js');
  const {processAudio}=createAudioProbe({ffmpeg:'isolated-test'});
  const ctl=new AbortController(),received=[];
  const reading=processAudio('pulse.wav',[],{signal:ctl.signal,onData(b){
    received.push(b[0]);ctl.abort();
  }});
  await started.promise;
  // Node can no longer signal the exited child. No child error is emitted.
  child.emit('exit',0,null);
  child.stdout.write(Buffer.from([1]));
  child.stdout.write(Buffer.from([2]));
  child.stdout.end();child.stderr.end();
  child.emit('close',0,null);
  await assert.rejects(reading,{name:'AbortError'});
  assert.deepEqual(received,[1]);
});
