import assert from 'node:assert/strict';
import test from 'node:test';

import { executeTabGrouping } from '../src/grouper.js';
import { installBrowser, installProvider, makeTabs, OPENAI } from './plan-harness.js';

test('Auto-collapse decides whether Chrome collapses the groups a cleanup makes, and the group being read stays open', async () => {
  const provider = installProvider();
  try {
    for (const [windowId, collapseGroupsOnCreation] of [[971, true], [972, false]]) {
      const { calls } = installBrowser(makeTabs(windowId, windowId * 100));
      await executeTabGrouping(windowId, { ...OPENAI, collapseGroupsOnCreation });
      // The first group holds the active tab.
      assert.deepEqual(calls.update.map(update => update.collapsed), [false, collapseGroupsOnCreation]);
    }
  } finally {
    provider.restore();
  }
});
