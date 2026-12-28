import assert from 'node:assert/strict';
import test from 'node:test';

import { ExactResultCache, LearningCache, PlanOfferStore, WindowPlanStore } from '../src/cache-engine.js';
import { applyPlanOffer, changeOutcome, executeTabGrouping, getPlanOffer, ungroupAllTabs } from '../src/grouper.js';
import { createOperationTracker } from '../src/operation-state.js';
import { describeResult } from '../src/result-text.js';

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
  assert.match(describeResult('cleanup', result).text, new RegExp(`^${total - 1} of ${total} groups placed\\.`));
  const ungrouped = tabs.filter(tab => tab.groupId === -1).length;
  assert.equal(result.unplacedTabs, ungrouped);
  assert.match(describeResult('cleanup', result).text, new RegExp(` ${ungrouped} tabs? left ungrouped\\.`));
  const record = local.foldnex_last_run;
  assert.equal(record.outcome, 'partial');
  assert.equal(record.groupsCreated, total - 1);
  assert.equal(record.tabsGrouped, tabs.filter(tab => tab.groupId !== -1).length, 'the record counts confirmed tabs');
  assert.equal(record.tabsUnplaced, tabs.filter(tab => tab.groupId === -1).length, 'and those left without a group');
  assert.equal(record.tabsGrouped + record.tabsUnplaced, tabs.length);
  assert.equal(result.tabsConfirmed, record.tabsGrouped);
});

test('a refused tab that is still in its earlier group is not counted as ungrouped', async () => {
  const tabs = makeTabs(722, 72200);
  const { local } = installBrowser(tabs);
  await chrome.tabs.group({ tabIds: tabs.map(tab => tab.id), createProperties: { windowId: 722 } });
  chrome.tabs.group = async () => { throw new Error('Tabs cannot be edited right now'); };
  const result = await quiet(() => executeTabGrouping(722, OFFLINE));
  assert.ok(result.groupsFailed > 0);
  assert.ok(tabs.every(tab => tab.groupId !== -1));
  assert.deepEqual([result.unplacedTabs, local.foldnex_last_run.tabsUnplaced], [0, 0]);
  assert.doesNotMatch(describeResult('cleanup', result).text, /left ungrouped/);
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
  assert.equal(local.foldnex_last_run.tabsUnplaced, tabs.length);
  assert.deepEqual(describeResult('cleanup', result),
    { type: 'error', text: `Chrome refused the grouping, so no groups were created. ${tabs.length} tabs left ungrouped. Try again.` });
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

test('one refused update is told apart: a new group has no name, one that was there keeps its earlier name', async () => {
  const W = 719;
  const tabs = makeTabs(W, 71900);
  const browser = installBrowser(tabs);
  const { update } = chrome.tabGroups;
  const refuseFirst = () => {
    let refused = null;
    chrome.tabGroups.update = async (id, details) => {
      refused ??= id;
      if (id === refused) throw new Error('Cannot update the group');
      return update(id, details);
    };
  };
  const unnamed = () => [...liveGroupIds(tabs)].filter(id => !browser.groups.get(id).title).length;

  refuseFirst();
  const made = await quiet(() => executeTabGrouping(W, OFFLINE));
  assert.deepEqual([made.outcome, made.titlesFailed, made.titlesKept, unnamed()], ['partial', 1, 0, 1]);
  assert.match(describeResult('cleanup', made).text, /^\d+ groups placed\. 1 group has no name yet\. Try again\.$/);

  // The same groups under older names, and one of them cannot be renamed.
  for (const id of liveGroupIds(tabs)) await update(id, { title: `Earlier ${id}` });
  refuseFirst();
  const kept = await quiet(() => executeTabGrouping(W, OFFLINE));
  assert.deepEqual([kept.outcome, kept.titlesFailed, kept.titlesKept, unnamed()], ['partial', 1, 1, 0]);
  assert.equal([...liveGroupIds(tabs)].filter(id => browser.groups.get(id).title === `Earlier ${id}`).length, 1);
  assert.match(describeResult('cleanup', kept).text, /^\d+ groups placed\. 1 group could not be updated\. Try again\.$/);
  chrome.tabGroups.update = update;
});

test('a rule group whose new name Chrome refuses is not reported as one without a name', async () => {
  const W = 720;
  const tabs = makeTabs(W, 72000, { count: 20 });
  const browser = installBrowser(tabs);
  const provider = installProvider();
  const rule = category => [{ pattern: `${new URL(tabs[0].url).hostname.replace(/^www\./, '')}/*`, category, color: 'red', source: 'manual_rule', confidence: 1, userOverride: true }];
  try {
    await LearningCache.ensureSchema();
    browser.local[LearningCache.STORAGE_KEY] = rule('Acme');
    await executeTabGrouping(W, OPENAI);
    browser.local[LearningCache.STORAGE_KEY] = rule('Beta');
    chrome.tabGroups.update = async () => { throw new Error('Cannot update the group'); };
    const result = await quiet(() => executeTabGrouping(W, OPENAI));
    assert.deepEqual([result.source, result.outcome], ['plan-upkeep', 'partial']);
    assert.equal(browser.groups.get(tabs[0].groupId).title, 'Acme', 'it keeps its name');
    const line = 'Kept the groups; no request sent. 1 group could not be updated. Try again.';
    assert.equal(describeResult('cleanup', result).text, line);

    // A popup opened later reads the worker's summary and says the same.
    const state = createOperationTracker({ isPrivate: async () => false });
    state.begin('cleanup', W).finish(result);
    const { recent } = await state.snapshot(W);
    assert.equal(describeResult('cleanup', { ...recent.summary, outcome: recent.outcome }).text, line);

    // The person cleared the name, and Chrome refuses the rule's new colour: the group has none.
    browser.groups.get(tabs[0].groupId).title = '';
    browser.local[LearningCache.STORAGE_KEY] = [{ ...rule('Beta')[0], color: 'green' }];
    const cleared = await quiet(() => executeTabGrouping(W, OPENAI));
    assert.match(describeResult('cleanup', cleared).text, / 1 group has no name yet\. Try again\.$/);
  } finally {
    provider.restore();
  }
});

test('a vanished tab is skipped, not failed, and not counted', async () => {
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
  assert.ok(tabs.every(tab => tab.groupId !== -1));
  assert.equal(local.foldnex_last_run.tabsGrouped, tabs.length, 'only the tabs that are still there');
  assert.equal(local.foldnex_last_run.tabsUnplaced, 0);
  assert.deepEqual(result.groups.flatMap(group => group.tabIds).sort(), tabs.map(tab => tab.id).sort());
});

test('a later failure keeps the confirmed duplicate closures on the error', async () => {
  const tabs = makeTabs(705, 70500, { count: 4 });
  tabs[1].url = tabs[2].url;
  tabs[1].title = tabs[2].title;
  installBrowser(tabs);
  const query = chrome.tabs.query;
  let reads = 0;
  chrome.tabs.query = async q => { if (++reads > 2) throw new Error('Tabs unavailable'); return query(q); };
  await assert.rejects(quiet(() => executeTabGrouping(705, OFFLINE)), error => error.duplicateTabsClosed === 1);
});

test('duplicate-only cleanup reports and records its closures, but not from a private window', async () => {
  for (const incognito of [false, true]) {
    const tabs = makeTabs(706, 70600, { count: 2, incognito });
    tabs[1].url = tabs[0].url;
    tabs[1].title = tabs[0].title;
    tabs[0].active = false;
    tabs[1].active = true;
    const { local } = installBrowser(tabs);
    const result = await quiet(() => executeTabGrouping(706, OFFLINE));
    assert.equal(result.duplicateTabsClosed, 1);
    assert.equal(result.outcome, 'complete');
    const run = local.foldnex_last_run;
    if (incognito) assert.equal(run, undefined);
    else assert.deepEqual([run.source, run.outcome, run.duplicateTabsClosed, run.groupsCreated, run.tabsGrouped], ['duplicates-only', 'complete', 1, 0, 0]);

    // Nothing closed and nothing grouped is no run to remember.
    if (!incognito) {
      delete local.foldnex_last_run;
      await executeTabGrouping(706, OFFLINE);
      assert.equal(local.foldnex_last_run, undefined);
    }
  }
});

test('closing duplicates while a late plan is still out leaves a record', async () => {
  const tabs = makeTabs(715, 71500);
  const { local } = installBrowser(tabs);
  let release;
  const provider = installProvider({ gate: new Promise(resolve => { release = resolve; }) });
  try {
    assert.equal((await executeTabGrouping(715, OPENAI, { budgetMs: 80 })).source, 'plan-pending');
    tabs.push({ ...tabs[1], id: 71590, index: 8, groupId: -1 });
    const click = await executeTabGrouping(715, OPENAI);
    assert.equal(click.source, 'plan-pending');
    assert.equal(click.duplicateTabsClosed, 1);
    const run = local.foldnex_last_run;
    assert.deepEqual([run.source, run.duplicateTabsClosed, run.groupsCreated], ['duplicates-only', 1, 0]);
  } finally {
    release();
    provider.restore();
  }
});

/** Storage that refuses the exact result and the run record, as on a full disk. */
function fillDisk() {
  const { set } = chrome.storage.local;
  chrome.storage.local.set = async values => {
    if (ExactResultCache.STORAGE_KEY in values || 'foldnex_last_run' in values) throw new Error('Synthetic full disk');
    return set(values);
  };
}

test('a result that cannot be stored does not turn a finished cleanup or Apply into a failure', async () => {
  const tabs = makeTabs(716, 71600);
  installBrowser(tabs);
  fillDisk();
  const result = await quiet(() => executeTabGrouping(716, OFFLINE));
  assert.equal(result.success, true);
  assert.equal(result.outcome, 'complete');
  assert.equal(result.notRemembered, true);
  assert.ok(tabs.every(tab => tab.groupId !== -1));
  assert.ok(await WindowPlanStore.get(716), 'what can be stored still is');

  const late = makeTabs(717, 71700);
  installBrowser(late);
  const provider = installProvider({ delayMs: 250 });
  const offers = [];
  try {
    await executeTabGrouping(717, OPENAI, { budgetMs: 80, onPlanOffer: id => offers.push(id) });
    assert.ok(await waitFor(() => offers.length > 0));
    fillDisk();
    const applied = await quiet(() => applyPlanOffer(717, OPENAI));
    assert.equal(applied.success, true);
    assert.equal(applied.outcome, 'complete');
    assert.equal(applied.notRemembered, true);
    assert.equal(await PlanOfferStore.get(717), null);
    assert.ok((await WindowPlanStore.get(717)).applied);
  } finally {
    provider.restore();
  }
});

test('a click after Chrome refused part of a model plan places the whole plan, with no request', async () => {
  const tabs = makeTabs(713, 71300, { count: 20 });
  const browser = installBrowser(tabs);
  const provider = installProvider();
  const group = chrome.tabs.group;
  try {
    refuseTabs(new Set([tabs[0].id]));
    const first = await quiet(() => executeTabGrouping(713, OPENAI));
    assert.equal(first.outcome, 'partial');
    assert.equal(liveGroupIds(tabs).size, 1);
    // Refused again, the cleanup counts the same tabs again.
    const loose = tabs.filter(tab => tab.groupId === -1).length;
    const line = `1 of 2 groups placed. ${loose} tabs left ungrouped. Try again.`;
    assert.equal(describeResult('cleanup', first).text, line);
    const again = await quiet(() => executeTabGrouping(713, OPENAI));
    assert.equal(again.source, 'plan-upkeep');
    assert.equal(describeResult('cleanup', again).text, line);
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
  installBrowser(tabs);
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

test('a partly applied late grouping reports what exists, is not recorded as applied, and a second Apply finishes it', async () => {
  const tabs = makeTabs(707, 70700);
  const { local } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 250 });
  const offers = [];
  try {
    const run = await executeTabGrouping(707, OPENAI, { budgetMs: 80, onPlanOffer: id => offers.push(id) });
    assert.equal(run.source, 'plan-pending');
    assert.ok(await waitFor(async () => offers.length > 0 && Boolean(await PlanOfferStore.get(707))));
    const offer = await PlanOfferStore.get(707);
    const group = chrome.tabs.group;
    refuseTabs(new Set(offer.groups[0].tabIds));
    const result = await quiet(() => applyPlanOffer(707, OPENAI));
    assert.equal(result.success, false);
    assert.equal(result.reason, 'failed');
    assert.equal(result.outcome, 'partial');
    assert.equal(result.groupsCreated, offer.groups.length - 1);
    assert.equal(result.groupsAttempted, offer.groups.length);
    assert.match(describeResult('apply', result).text, new RegExp(`${result.groupsCreated} of ${offer.groups.length} groups placed\\. .*Apply again to finish`));
    // The refused tabs are still in the groups of the local result.
    const loose = tabs.filter(tab => tab.groupId === -1).length;
    assert.equal(result.unplacedTabs, loose);
    assert.equal(result.groups.length, result.groupsCreated);
    assert.equal(result.offerKept, true);
    const waiting = await PlanOfferStore.get(707);
    assert.equal(waiting.createdAt, offer.createdAt, 'the same answer still waits');
    assert.deepEqual(waiting.membership, tabs.map(tab => [tab.id, tab.groupId]), 'for the strip as it now is');
    const stored = await WindowPlanStore.get(707);
    assert.equal(stored?.applied ?? null, null, 'never recorded as the applied plan');
    const partial = local.foldnex_last_run;
    assert.deepEqual([partial.source, partial.outcome, partial.groupsCreated, partial.groupsAttempted],
      ['plan-offer', 'partial', offer.groups.length - 1, offer.groups.length]);
    assert.equal(partial.tabsUnplaced, loose);
    assert.equal(partial.tabsGrouped, tabs.length - offer.groups[0].tabIds.length);

    const cleanup = await quiet(() => executeTabGrouping(707, OPENAI));
    assert.equal(cleanup.source, 'plan-offer-pending', 'a cleanup points to the offer');
    chrome.tabs.group = group;
    const finished = await quiet(() => applyPlanOffer(707, OPENAI));
    assert.equal(finished.success, true);
    assert.equal(finished.groupsCreated, offer.groups.length);
    assert.equal(local.foldnex_last_run.outcome, 'complete');
    assert.equal(local.foldnex_last_run.tabsGrouped, tabs.length);
    for (const { tabIds } of offer.groups) {
      assert.equal(new Set(tabs.filter(tab => tabIds.includes(tab.id)).map(tab => tab.groupId)).size, 1);
    }
    assert.equal(await getPlanOffer(707), null);
    assert.equal(provider.requests.length, 1, 'the paid answer is not asked for again');
  } finally {
    provider.restore();
  }
});

test('a late grouping refused in part counts the loose tabs and the groups that keep their name', async () => {
  const W = 721;
  const tabs = makeTabs(W, 72100);
  const { local } = installBrowser(tabs);
  const { group: placeTabs } = chrome.tabs;
  const { update } = chrome.tabGroups;
  const provider = installProvider({ delayMs: 250 });
  try {
    // The local groups are refused, so the offer is for a window without groups.
    refuseTabs(new Set(tabs.map(tab => tab.id)));
    await quiet(() => executeTabGrouping(W, OPENAI, { budgetMs: 80 }));
    assert.ok(await waitFor(async () => Boolean(await PlanOfferStore.get(W))));
    const offer = await PlanOfferStore.get(W);
    chrome.tabs.group = placeTabs;
    refuseTabs(new Set(offer.groups[0].tabIds));
    const first = await quiet(() => applyPlanOffer(W, OPENAI));
    const loose = offer.groups[0].tabIds.length;
    assert.equal(tabs.filter(tab => tab.groupId === -1).length, loose);
    assert.equal(describeResult('apply', first).text, `1 of 2 groups placed. ${loose} tabs left ungrouped. Apply again to finish.`);
    assert.equal(local.foldnex_last_run.tabsUnplaced, loose);

    // The other group has another name now, and Chrome does not change it.
    chrome.tabs.group = placeTabs;
    const live = tabs.find(tab => tab.groupId !== -1).groupId;
    await update(live, { title: 'Earlier' });
    chrome.tabGroups.update = async (id, details) => {
      if (id === live) throw new Error('Cannot update the group');
      return update(id, details);
    };
    const second = await quiet(() => applyPlanOffer(W, OPENAI));
    assert.equal(describeResult('apply', second).text, '2 groups placed. 1 group could not be updated. Apply again to finish.');
  } finally {
    chrome.tabGroups.update = update;
    provider.restore();
  }
});

test('a late grouping refused entirely keeps its offer', async () => {
  const tabs = makeTabs(708, 70800);
  const { local } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 250 });
  const offers = [];
  try {
    await executeTabGrouping(708, OPENAI, { budgetMs: 80, onPlanOffer: id => offers.push(id) });
    assert.ok(await waitFor(async () => offers.length > 0 && Boolean(await PlanOfferStore.get(708))));
    refuseTabs(new Set(tabs.map(tab => tab.id)));
    const result = await quiet(() => applyPlanOffer(708, OPENAI));
    assert.equal(result.outcome, 'failed');
    assert.equal(result.offerKept, true);
    assert.ok(await PlanOfferStore.get(708), 'nothing changed, so the offer stays');
    const run = local.foldnex_last_run;
    assert.deepEqual([run.source, run.outcome, run.groupsCreated, run.tabsGrouped], ['plan-offer', 'failed', 0, 0]);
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

test('ungroup without a window touches no tab', async () => {
  const tabs = groupedWindow(718, 71800);
  await assert.rejects(ungroupAllTabs(), /No target window/);
  assert.ok(tabs.every(tab => tab.groupId !== -1));
});
