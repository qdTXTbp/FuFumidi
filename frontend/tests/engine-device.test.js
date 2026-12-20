import {test} from 'node:test';
import assert from 'node:assert/strict';
import {executionLabel,executionRequestedLabel} from '../src/core/engineHint.js';

test('DirectML names agree between the device selector and finished jobs',()=>{
  const info={device:'dml',engine:'Basic Pitch',requested:'directml'};
  assert.equal(executionLabel(info),'Basic Pitch · DirectML');
  assert.equal(executionRequestedLabel(info),'');
});

test('a GPU failure identifies the requested provider and CPU execution separately',()=>{
  const info={device:'cpu',engine:'Basic Pitch',requested:'dml',fallback:'GPU_MEMORY'};
  assert.match(executionLabel(info),/^Basic Pitch · CPU · .+/);
  assert.match(executionRequestedLabel(info),/DirectML$/);
});
