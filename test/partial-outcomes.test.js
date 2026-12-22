import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore, WindowPlanStore } from '../src/cache-engine.js';
import { applyPlanOffer, changeOutcome, executeTabGrouping, ungroupAllTabs } from '../src/grouper.js';

import { installBrowser, makeTabs, OPENAI, installProvider, waitFor } from './plan-harness.js';

// Issue #4: a group, a title or an ungroup that Chrome only part-completes is
// reported as partial or failed, from the strip as Chrome holds it.

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };
const quiet = async fn => {
  const saved = { warn: console.warn, error: console.error, log: console.log };
  console.warn = console.error = console.log = () => {};
  try { return await fn(); } finally { Object.assign(console, saved); }
};

/** Group ids Chrome will refuse: any call whose tabs include one of these tabs. */
function refuseTabs(refused) {
  const original = chrome.tabs.group;
  chrome.tabs.group = async details => {
    if (details.tabIds?.some(id => refused.has(id))) throw new Error('Tabs cannot be edited right now');
    return original(details);
  };
}

const liveGroupIds = tabs => new Set(tabs.filter(tab => tab.groupId !== -1).map(tab => tab.groupId));

test('changeOutcome names the four outcomes', () => {
  assert.equal(changeOutcome({}), 'unchanged');
  assert.equal(changeOutcome({ attempted: 3, confirmed: 3 }), 'complete');
  assert.equal(changeOutcome({ attempted: 3, confirmed: 2, failed: 1 }), 'partial');
  assert.equal(changeOutcome({ attempted: 3, confirmed: 0, failed: 3 }), 'failed');
  assert.equal(changeOutcome({ attempted: 3, confirmed: 0, issues: 1 }), 'failed');
});

test('cleanup with one group refused is partial and counts only confirmed groups', async () => {
  const tabs = makeTabs(701, 70100);
  const { local } = installBrowser(tabs);
  const first = await quiet(() => executeTabGrouping(701, OFFLINE));
  assert.equal(first.outcome, 'complete');
  const total = first.groupsCreated;
  assert.ok(total >= 2, 'the synthetic window makes several groups');
  // Start again from an ungrouped window with one group's tabs refused.
  for (const tab of tabs) tab.groupId = -1;
  refuseTabs(new Set(first.groups[0].tabIds));
  const result = await quiet(() => executeTabGrouping(701, OFFLINE));
  assert.equal(result.outcome, 'partial');
  assert.equal(result.groupsAttempted, total);
  assert.equal(result.groupsFailed, 1);
  assert.equal(result.groupsCreated, total - 1);
  assert.equal(result.groups.length, total - 1, 'the register shows the live groups only');
  assert.ok(result.plannedGroups.length === total);
  assert.equal(liveGroupIds(tabs).size, total - 1);
  assert.match(result.message, /only part/);
  const record = local.foldnex_last_run;
  assert.equal(record.outcome, 'partial');
  assert.equal(record.groupsCreated, total - 1);
  assert.equal(record.tabsGrouped, tabs.filter(tab => tab.groupId !== -1).length, 'the record counts confirmed tabs');
  assert.equal(record.tabsAttempted, tabs.length);
});

test('cleanup with every group refused is failed', async () => {
  const tabs = makeTabs(702, 70200);
  const { local } = installBrowser(tabs);
  refuseTabs(new Set(tabs.map(tab => tab.id)));
  const result = await quiet(() => executeTabGrouping(702, OFFLINE));
  assert.equal(result.outcome, 'failed');
  assert.equal(result.groupsCreated, 0);
  assert.deepEqual(result.groups, []);
  assert.equal(local.foldnex_last_run.outcome, 'failed');
  assert.equal(local.foldnex_last_run.tabsGrouped, 0);
});

test('a refused title update is reported, not counted as a clean group', async () => {
  const tabs = makeTabs(703, 70300);
  const { local } = installBrowser(tabs);
  chrome.tabGroups.update = async () => { throw new Error('Cannot update the group'); };
  const result = await quiet(() => executeTabGrouping(703, OFFLINE));
  assert.notEqual(result.outcome, 'complete');
  assert.ok(result.titlesFailed > 0);
  assert.equal(local.foldnex_last_run.outcome, result.outcome);
});

test('a vanished tab is skipped, not failed', async () => {
  const tabs = makeTabs(704, 70400);
  const { local } = installBrowser(tabs);
  const first = await quiet(() => executeTabGrouping(704, OFFLINE));
  for (const tab of tabs) tab.groupId = -1;
  const doomed = new Set(first.groups[0].tabIds);
  const original = chrome.tabs.group;
  chrome.tabs.group = async details => {
    if (details.tabIds.some(id => doomed.has(id))) {
      // The tabs close as Chrome is asked.
      for (let i = tabs.length - 1; i >= 0; i--) if (doomed.has(tabs[i].id)) tabs.splice(i, 1);
      throw new Error('No tab with id');
    }
    return original(details);
  };
  const result = await quiet(() => executeTabGrouping(704, OFFLINE));
  assert.equal(result.groupsFailed, 0);
  assert.ok(result.groupsSkipped >= 1);
  assert.notEqual(result.outcome, 'failed');
  assert.notEqual(local.foldnex_last_run.outcome, 'failed');
});

test('a later failure keeps the confirmed duplicate closures on the error', async () => {
  const tabs = makeTabs(705, 70500, { count: 4 });
  tabs[1].url = tabs[2].url;
  tabs[1].title = tabs[2].title;
  installBrowser(tabs);
  chrome.tabs.remove = async id => { tabs.splice(tabs.findIndex(tab => tab.id === id), 1); };
  const query = chrome.tabs.query;
  let reads = 0;
  chrome.tabs.query = async q => { if (++reads > 2) throw new Error('Tabs unavailable'); return query(q); };
  await assert.rejects(quiet(() => executeTabGrouping(705, OFFLINE)), error => error.duplicateTabsClosed === 1);
});

test('duplicate-only cleanup reports a complete outcome with its closures', async () => {
  const tabs = makeTabs(706, 70600, { count: 2 });
  tabs[1].url = tabs[0].url;
  tabs[1].title = tabs[0].title;
  tabs[0].active = false;
  tabs[1].active = true;
  installBrowser(tabs);
  chrome.tabs.remove = async id => { tabs.splice(tabs.findIndex(tab => tab.id === id), 1); };
  const result = await quiet(() => executeTabGrouping(706, OFFLINE));
  assert.equal(result.duplicateTabsClosed, 1);
  assert.equal(result.outcome, 'complete');
});

test('a click after Chrome refused part of a model plan places the whole plan, with no request', async () => {
  const tabs = makeTabs(713, 71300, { count: 20 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  const group = chrome.tabs.group;
  try {
    refuseTabs(new Set([tabs[0].id]));
    const first = await quiet(() => executeTabGrouping(713, OPENAI));
    assert.equal(first.outcome, 'partial');
    assert.equal(liveGroupIds(tabs).size, 1);
    chrome.tabs.group = group;
    const retry = await quiet(() => executeTabGrouping(713, OPENAI));
    assert.equal(provider.requests.length, 1, 'the retry sends nothing');
    assert.equal(retry.outcome, 'complete');
    assert.equal(retry.groupsCreated, 2);
    assert.deepEqual([...liveGroupIds(tabs)].map(id => browser.groups.get(id).title).sort(), ['Japan Holiday', 'Side Project']);
    assert.ok(tabs.every(tab => tab.groupId !== -1));
    assert.ok((await WindowPlanStore.get(713)).applied, 'the whole plan is now the applied plan');
  } finally {
    provider.restore();
  }
});

test('a By site category cleanup ends the stored model plan', async () => {
  const tabs = makeTabs(714, 71400, { count: 20 });
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await quiet(() => executeTabGrouping(714, OPENAI));
    assert.ok((await WindowPlanStore.get(714)).base);
    await quiet(() => executeTabGrouping(714, { ...OPENAI, groupingStrategy: 'site' }));
    assert.equal(await WindowPlanStore.get(714), null);
    tabs[3].title = 'Kyoto ryokan with onsen';
    const again = await quiet(() => executeTabGrouping(714, OPENAI));
    assert.equal(again.source, 'cloud-plan', 'the site groups are not kept as if they were the plan');
    assert.equal(provider.requests.length, 2);
  } finally {
    provider.restore();
  }
});

test('a partly applied late grouping reports what exists and is not recorded as applied', async () => {
  const tabs = makeTabs(707, 70700);
  const { local } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 250 });
  const offers = [];
  try {
    const run = await executeTabGrouping(707, OPENAI, { budgetMs: 80, onPlanOffer: id => offers.push(id) });
    assert.equal(run.source, 'plan-pending');
    assert.ok(await waitFor(async () => offers.length > 0 && Boolean(await PlanOfferStore.get(707))));
    const offer = await PlanOfferStore.get(707);
    refuseTabs(new Set(offer.groups[0].tabIds));
    const result = await quiet(() => applyPlanOffer(707, OPENAI));
    assert.equal(result.success, false);
    assert.equal(result.reason, 'failed');
    assert.equal(result.outcome, 'partial');
    assert.equal(result.groupsCreated, offer.groups.length - 1);
    assert.match(result.message, new RegExp(`${result.groupsCreated} of ${offer.groups.length} groups created`));
    assert.equal(result.groups.length, result.groupsCreated);
    assert.equal(await PlanOfferStore.get(707), null, 'a part-applied offer is spent');
    const stored = await WindowPlanStore.get(707);
    assert.equal(stored?.applied ?? null, null, 'never recorded as the applied plan');
    assert.notEqual(local.foldnex_last_run?.source, 'plan-offer');
  } finally {
    provider.restore();
  }
});

test('a late grouping refused entirely keeps its offer', async () => {
  const tabs = makeTabs(708, 70800);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 250 });
  const offers = [];
  try {
    await executeTabGrouping(708, OPENAI, { budgetMs: 80, onPlanOffer: id => offers.push(id) });
    assert.ok(await waitFor(async () => offers.length > 0 && Boolean(await PlanOfferStore.get(708))));
    refuseTabs(new Set(tabs.map(tab => tab.id)));
    const result = await quiet(() => applyPlanOffer(708, OPENAI));
    assert.equal(result.outcome, 'failed');
    assert.ok(await PlanOfferStore.get(708), 'nothing changed, so the offer stays');
  } finally {
    provider.restore();
  }
});

function groupedWindow(windowId, startId) {
  const tabs = makeTabs(windowId, startId, { count: 6 });
  tabs.forEach((tab, index) => { tab.groupId = index < 3 ? 1 : 2; });
  installBrowser(tabs);
  return tabs;
}

test('ungroup with part refused reports the groups that remain', async () => {
  const tabs = groupedWindow(709, 70900);
  chrome.tabs.ungroup = async ids => {
    const list = [].concat(ids);
    if (list.length > 1 || list.includes(70904)) throw new Error('Refused');
    tabs.find(tab => tab.id === list[0]).groupId = -1;
  };
  const result = await quiet(() => ungroupAllTabs(709));
  assert.equal(result.outcome, 'partial');
  assert.equal(result.ungroupedCount, 5);
  assert.equal(result.failed, 1);
  assert.equal(result.remainingGroups, 1);
});

test('ungroup refused for everything is failed; a closed tab is skipped', async () => {
  let tabs = groupedWindow(710, 71000);
  chrome.tabs.ungroup = async () => { throw new Error('Refused'); };
  const failed = await quiet(() => ungroupAllTabs(710));
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.ungroupedCount, 0);
  assert.equal(failed.remainingGroups, 2);

  tabs = groupedWindow(711, 71100);
  chrome.tabs.ungroup = async ids => {
    const list = [].concat(ids);
    if (list.length > 1) throw new Error('Batch refused');
    const index = tabs.findIndex(tab => tab.id === list[0]);
    if (list[0] === 71100) { tabs.splice(index, 1); throw new Error('No tab with id'); }
    tabs[index].groupId = -1;
  };
  const skipped = await quiet(() => ungroupAllTabs(711));
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.failed, 0);
  assert.equal(skipped.outcome, 'complete');
  assert.equal(skipped.ungroupedCount, 5);
});

test('ungroup of a clean window keeps its count and reports complete', async () => {
  groupedWindow(712, 71200);
  const result = await ungroupAllTabs(712);
  assert.equal(result.ungroupedCount, 6);
  assert.equal(result.outcome, 'complete');
  assert.equal(result.remainingGroups, 0);
});
