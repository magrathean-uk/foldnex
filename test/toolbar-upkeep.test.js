import assert from 'node:assert/strict';
import test from 'node:test';

import { describeOutcome } from '../src/toolbar.js';

test('the toolbar says that new tabs could not be added when Chrome refused them, not that no group was placed', () => {
  const shown = result => {
    const { text, title } = describeOutcome('cleanup', { success: true, groupsCreated: 0, source: 'plan-upkeep', upkeepFailed: 2, ...result });
    return [text, title];
  };
  assert.deepEqual(shown({ outcome: 'partial' }),
    ['!', 'Foldnex cleanup: partial, some new tabs could not be added; run cleanup again']);
  assert.deepEqual(shown({ outcome: 'partial', groupsCreated: 1, duplicateTabsClosed: 1 }),
    ['1!', 'Foldnex cleanup: partial, placed 1 group; some new tabs could not be added; closed 1 duplicate tab; run cleanup again']);
  assert.deepEqual(shown({ outcome: 'failed' }), ['ERR', 'Foldnex cleanup: failed; some new tabs could not be added']);
});
