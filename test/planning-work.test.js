// The paths that end in the local result all give the same one, a changed tab is
// digested anew, and Ungroup counts the groups in one pass.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fingerprintTab, tabSetSignature } from '../src/cache-engine.js';
import { executeTabGrouping, ungroupAllTabs } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, OPENAI } from './plan-harness.js';

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };

function windowOf(count, startId) {
  return makeTabs(startId, startId * 100, { count });
}

test('the fallback, unusable and review-only results are the offline result for the same window', async () => {
  const count = 40;
  const outcomes = {};
  for (const [name, settings, provider] of [
    ['offline', OFFLINE, null],
    ['failed', OPENAI, { status: 500 }],
    ['unusable', OPENAI, { raw: '{"folders":[]}' }],
    ['review-only', OPENAI, { answer: rows => ({ folders: [{ name: 'Review Later', ids: rows.map(row => row[0]) }] }) }]
  ]) {
    // The same tab ids and titles each time: only the path differs.
    const windowId = 630 + Object.keys(outcomes).length;
    installBrowser(makeTabs(windowId, 63000, { count }).map(tab => ({ ...tab, windowId })));
    const stub = provider ? installProvider(provider) : null;
    try {
      const result = await executeTabGrouping(windowId, settings);
      outcomes[name] = result;
    } finally {
      stub?.restore();
    }
  }
  const shape = result => result.groups.map(group => ({ name: group.name, ids: [...group.tabIds].sort((a, b) => a - b) }));
  for (const name of ['failed', 'unusable', 'review-only']) {
    assert.deepEqual(shape(outcomes[name]), shape(outcomes.offline), `${name} keeps the offline membership, names and order`);
    assert.deepEqual(outcomes[name].unplacedTabIds, outcomes.offline.unplacedTabIds);
  }
  assert.equal(outcomes.offline.fallbackUsed, false);
  assert.equal(outcomes.failed.fallbackUsed, true);
});

/** How often `work` calls `object[name]`. */
async function callsOf(object, name, work) {
  const original = object[name];
  let calls = 0;
  object[name] = function (...args) { calls++; return original.apply(this, args); };
  try {
    return { value: await work(), calls };
  } finally {
    object[name] = original;
  }
}

test('another title or address of the same tab is digested anew', async () => {
  const [tab] = windowOf(1, 671);
  const read = async item => [await fingerprintTab(item), await tabSetSignature([item]), await tabSetSignature([item], { titles: true })];
  const seen = [];
  const same = async () => {
    const values = await read(tab);
    assert.deepEqual(values, await read({ ...tab }), 'as for a tab read afresh');
    seen.push(values);
  };
  await same();
  tab.title = 'Sourdough starter hydration';
  await same();
  tab.url = 'https://www.other.example/page';
  await same();
  tab.pendingUrl = 'https://www.next.example/page';
  await same();
  const [first, titled, moved, leaving] = seen;
  assert.deepEqual(titled.map((value, index) => value === first[index]), [false, true, false], 'the address alone does not count titles');
  assert.ok(moved.every((value, index) => value !== titled[index]));
  assert.deepEqual(leaving.map((value, index) => value === moved[index]), [true, false, false]);
});

test('Ungroup counts the groups in one pass, also for the answer when the last read fails', async t => {
  t.mock.method(console, 'warn', () => {});
  const count = 1000;
  const tabs = windowOf(count, 690);
  installBrowser(tabs);
  tabs.forEach((tab, index) => { tab.groupId = index % 10 === 9 ? -1 : 100 + index % 7; });
  const { calls, value } = await callsOf(Array.prototype, 'includes', () => ungroupAllTabs(690));
  assert.deepEqual([value.ungroupedCount, value.remainingGroups, value.outcome], [900, 0, 'complete']);
  assert.ok(calls < 20, `${calls} searches of the tab list`);

  const few = windowOf(6, 691);
  installBrowser(few);
  few.forEach((tab, index) => { tab.groupId = [100, 100, 101, 102, 102, -1][index]; });
  chrome.tabs.ungroup = async () => {
    chrome.tabs.query = async () => { throw new Error('Synthetic read failure'); };
    throw new Error('Synthetic refusal');
  };
  const failed = await ungroupAllTabs(691);
  assert.deepEqual([failed.attempted, failed.failed, failed.remainingGroups, failed.outcome], [5, 5, 3, 'failed']);
});
