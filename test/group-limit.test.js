// The most groups a By task cleanup makes. Rules are the person's own choice, so
// more than ten of them are all kept, and the result then says so.
import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';
import { executeTabGrouping } from '../src/grouper.js';

import { installBrowser, makeTabs } from './plan-harness.js';

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };

/** A cleanup of twelve tabs of which the first `count` each have a rule of their own. */
async function withRules(windowId, count) {
  const tabs = makeTabs(windowId, windowId * 100, { count: 12 });
  const { local } = installBrowser(tabs);
  await LearningCache.ensureSchema();
  local[LearningCache.STORAGE_KEY] = tabs.slice(0, count).map((tab, index) => ({
    pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category: `Rule ${index}`, source: 'manual_rule', confidence: 1, userOverride: true
  }));
  return { result: await executeTabGrouping(windowId, OFFLINE), run: local.foldnex_last_run };
}

test('a By task cleanup of eleven groups is reported as too many, one of ten is not', async () => {
  const eleven = await withRules(801, 11);
  assert.equal(eleven.result.groups.length, 11);
  assert.deepEqual(eleven.result.qualityCodes, ['too_many']);
  assert.ok(eleven.run.qualityFlags.includes('too_many'));
  assert.deepEqual(eleven.run.qualityValues, { too_many: 11 });
  assert.equal(eleven.result.unplacedTabs, 1, 'and no further group is made');

  const ten = await withRules(802, 10);
  assert.equal(ten.result.groups.length, 10);
  assert.deepEqual(ten.result.qualityCodes, []);
  assert.equal(ten.result.unplacedTabs, 2);
});
