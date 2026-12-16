// Result hand-offs from transcription / cover to the tuning view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { queueProjectImport, takeProjectImport } from '../src/core/project_import_queue.js';

test('project import handoff is FIFO and rejects jobs without a kind', () => {
  assert.equal(queueProjectImport(null), false);
  assert.equal(queueProjectImport({}), false);
  assert.equal(takeProjectImport(), null);
  assert.equal(queueProjectImport({ kind: 'midi', name: 'a' }), true);
  assert.equal(queueProjectImport({ kind: 'audio', name: 'b' }), true);
  assert.equal(takeProjectImport().name, 'a');
  assert.equal(takeProjectImport().name, 'b');
  assert.equal(takeProjectImport(), null);
});

