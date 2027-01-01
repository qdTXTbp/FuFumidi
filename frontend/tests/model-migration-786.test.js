import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateTranscribeQueue} from '../src/core/transcribe-migration.js';
import {catalog} from '../src/core/transcribe-models.js';

test('preserve finished take identity, require confirmation even after restart',()=>{
  const old={umodel:'basic_pitch',mode:'universal',params:{model:'basic',basic_device:'cpu',onset_threshold:.4,auto_bpm:true},
    items:[{status:'done',out:'old.mid',execution:{engine:'basic'}},{status:'pending'}]};
  const next=migrateTranscribeQueue(old);
  assert.equal(next.migration786.confirm,true);
  assert.equal(next.migration786.previous.params.onset_threshold,.4);
  assert.equal(next.params.onset_threshold,undefined);
  assert.equal(next.params.device,'cpu');
  assert.equal(next.umodel,'dettato');
  assert.equal(next.items[0],old.items[0]);
  assert.equal(migrateTranscribeQueue(next).migration786.confirm,true);
  assert.equal(old.umodel,'basic_pitch');
  assert.equal(migrateTranscribeQueue({...old,items:old.items.slice(0,1)}).migration786.confirm,false);
});
test('only retired models migrate',()=>{
  assert.equal(catalog.universal[0][0],'dettato');
  for (const [umodel] of catalog.universal) {
    const input={umodel,mode:'universal',items:[]};
    assert.deepEqual(migrateTranscribeQueue(input),input);
  }
  assert.equal(migrateTranscribeQueue({mode:'piano',pmodel:'aria',umodel:'basic'}).pmodel,'aria');
});
