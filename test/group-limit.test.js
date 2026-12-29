// The most groups a By task cleanup makes. Rules are the person's own choice, so
// more than ten of them are all kept, and the result then says so.
import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';
import { executeTabGrouping } from '../src/grouper.js';
import { describeResult } from '../src/result-text.js';

import { installBrowser, installProvider, makeTabs, OPENAI } from './plan-harness.js';

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };

/** A cleanup in which the first `count` tabs each have a rule of their own. */
async function withRules(windowId, count, { total = 12, settings = OFFLINE } = {}) {
  const tabs = makeTabs(windowId, windowId * 100, { count: total });
  const { local } = installBrowser(tabs);
  await LearningCache.ensureSchema();
  local[LearningCache.STORAGE_KEY] = tabs.slice(0, count).map((tab, index) => ({
    pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category: `Rule ${index}`, source: 'manual_rule', confidence: 1, userOverride: true
  }));
  return { result: await executeTabGrouping(windowId, settings), run: local.foldnex_last_run, tabs, local };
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

test('a full window keeps its locked groups without running local clustering or the provider', async t => {
  const total = 210;
  const arrays = [];
  const Float64 = globalThis.Float64Array;
  const provider = installProvider();
  t.after(() => {
    globalThis.Float64Array = Float64;
    provider.restore();
  });
  globalThis.Float64Array = new Proxy(Float64, {
    construct(ArrayType, args) {
      const array = new ArrayType(...args);
      arrays.push(array.length);
      return array;
    }
  });

  for (const settings of [OFFLINE, OPENAI]) {
    arrays.length = 0;
    const { result, run } = await withRules(807, 10, { total, settings });
    assert.deepEqual(result.groups.map(group => group.name), Array.from({ length: 10 }, (_, index) => `Rule ${index}`));
    assert.equal(result.unplacedTabs, 200);
    assert.ok(run.qualityFlags.includes('no_free_slot'));
    assert.ok(!arrays.includes(200 ** 2), 'did not allocate the 320,000-byte similarity matrix');
  }

  arrays.length = 0;
  const control = await withRules(808, 9, { total, settings: OPENAI });
  assert.equal(control.result.groups.length, 10);
  assert.ok(arrays.includes(201 ** 2), 'clustering still runs when a slot is free');
  assert.equal(provider.requests.length, 0);
});

const loose = tabs => tabs.filter(tab => tab.groupId === -1).length;

test('an unchanged full window reports the tabs without a slot at every cleanup', async () => {
  const { result: first, tabs, local } = await withRules(803, 10);
  assert.deepEqual([first.unplacedTabs, loose(tabs)], [2, 2]);
  const again = await executeTabGrouping(803, OFFLINE);
  assert.deepEqual([again.unplacedTabs, loose(tabs), local.foldnex_last_run.tabsUnplaced], [2, 2, 2]);

  // The person moves a tab between two groups: their groups are kept, and the count too.
  tabs[0].groupId = tabs[1].groupId;
  const kept = await executeTabGrouping(803, OFFLINE);
  assert.deepEqual([kept.source, kept.unplacedTabs, loose(tabs), local.foldnex_last_run.tabsUnplaced], ['kept-changes', 2, 2, 2]);
  assert.match(describeResult('cleanup', kept).text, / 2 tabs left ungrouped\.$/);
});

const tenFolders = rows => ({ folders: Array.from({ length: 10 }, (_, index) => ({
  name: `Topic ${'ABCDEFGHIJ'[index]}`, ids: rows.map(([id]) => id).filter(id => id % 10 === index)
})) });

function addTab(tabs, id, title) {
  const tab = { ...makeTabs(tabs[0].windowId, id, { count: 1 })[0], active: false, index: tabs.length, title };
  tabs.push(tab);
  return tab;
}

test('a model plan that is brought back or kept reports the tabs without a slot again', async () => {
  const W = 805;
  const tabs = makeTabs(W, 80500, { count: 40 });
  const { local } = installBrowser(tabs);
  const provider = installProvider({ answer: tenFolders });
  const click = async () => {
    const result = await executeTabGrouping(W, OPENAI);
    assert.equal(result.unplacedTabs, loose(tabs));
    assert.equal(local.foldnex_last_run.tabsUnplaced, loose(tabs));
    return result;
  };
  try {
    await click();
    addTab(tabs, 80590, 'Sourdough starter hydration');
    const second = addTab(tabs, 80591, 'Municipal swimming timetable');
    assert.deepEqual([(await click()).source, loose(tabs)], ['plan-upkeep', 2]);
    for (let repeat = 0; repeat < 2; repeat++) {
      const again = await click();
      assert.deepEqual([again.source, again.unplacedTabs], ['stored-plan', 2]);
      assert.equal(describeResult('cleanup', again).text,
        'Reused the earlier grouping for unchanged tabs; nothing was sent. 2 tabs left ungrouped.');
    }

    tabs[0].groupId = tabs[1].groupId;
    const kept = await click();
    assert.deepEqual([kept.source, kept.unplacedTabs], ['kept-changes', 2]);

    // One of them gets a group from the person: it is neither taken out nor counted.
    const own = await chrome.tabs.group({ tabIds: [second.id], createProperties: { windowId: W } });
    const placed = await click();
    assert.deepEqual([placed.source, second.groupId, placed.unplacedTabs], ['stored-plan', own, 1]);
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('a tab the person took out of a group is not reported as one without a slot', async () => {
  const W = 806;
  const tabs = makeTabs(W, 80600, { count: 40 });
  installBrowser(tabs);
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    tabs[8].groupId = -1;
    addTab(tabs, 80690, 'React hooks testing guide');
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'plan-upkeep');
    const again = await executeTabGrouping(W, OPENAI);
    assert.deepEqual([again.source, again.unplacedTabs, tabs[8].groupId], ['stored-plan', 0, -1]);
  } finally {
    provider.restore();
  }
});
