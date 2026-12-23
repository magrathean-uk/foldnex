// Cleanup, Apply and Ungroup in the service worker: one at a time, what they do to a
// strip that has groups, and the state they report.
import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore, readResetEpoch, tabSetSignature } from '../src/cache-engine.js';
import {
  buildLockedGroups, executeTabGrouping, getGroupableTabs, getRunScope, loadGroupingSettings, lockedPartitionKey
} from '../src/grouper.js';

import {
  installBrowser, installHeldPlanFetch, installWorkerEvents, makeTopicTabs, sendMessage, sleep, waitFor
} from './background-harness.js';

test('a repeat cleanup keeps the live groups, leaves a collapsed one collapsed and moves only a new tab', async () => {
  const W = 320;
  const settings = { provider: 'offline', groupingStrategy: 'task' };
  const tabs = makeTopicTabs(W, 32000, { food: 3, travel: 3 });
  const { calls, groups } = installBrowser(tabs, { liveGroups: true });
  await executeTabGrouping(W, settings);
  const food = tabs[0].groupId;
  const travel = tabs[3].groupId;
  assert.ok(food !== -1 && travel !== -1 && food !== travel);
  assert.deepEqual(calls.group.map(call => call.groupId), [undefined, undefined], 'an ungrouped strip gets new groups');
  groups.find(group => group.id === food).collapsed = true;
  groups.find(group => group.id === travel).collapsed = true;
  calls.group.length = 0;
  calls.update.length = 0;

  const repeat = await executeTabGrouping(W, settings);
  assert.equal(repeat.groupsCreated, 2);
  assert.equal(repeat.outcome, 'complete');
  assert.deepEqual(calls, { group: [], update: [], remove: [] }, 'groups that are already right are not touched');

  tabs.push({ ...makeTopicTabs(W, 32050, { food: 4 })[3], index: tabs.length });
  await executeTabGrouping(W, settings);
  assert.deepEqual(calls.group, [{ groupId: food, tabIds: [32053] }], 'only the new tab joins its live group');
  assert.ok(calls.update.every(call => !('collapsed' in call)));
  assert.deepEqual(groups.map(group => group.collapsed), [true, true]);
});

test('one live group is kept for one planned group only, and it takes the planned name', async () => {
  const W = 321;
  const tabs = makeTopicTabs(W, 32100, { food: 3, travel: 2 }).map(tab => ({ ...tab, groupId: 90 }));
  const { calls, groups, session } = installBrowser(tabs, {
    liveGroups: true, chromeGroups: [{ id: 90, windowId: W, title: 'Everything', color: 'grey', collapsed: true }]
  });
  const result = await executeTabGrouping(W, { provider: 'offline', groupingStrategy: 'task' });
  const nameOf = id => result.groups.find(group => group.tabIds.includes(id)).name;
  assert.ok(tabs.slice(0, 3).every(tab => tab.groupId === 90), 'the larger part keeps the live group');
  assert.equal(groups.find(group => group.id === 90).title, nameOf(32100));
  assert.equal(groups.find(group => group.id === 90).collapsed, true);
  assert.equal(calls.group.length, 1);
  assert.deepEqual([...calls.group[0].tabIds].sort(), [32103, 32104]);
  assert.equal('groupId' in calls.group[0], false, 'the other part gets a group of its own');
  assert.equal(groups.find(group => group.id === tabs[3].groupId).title, nameOf(32103));
  assert.equal(session.foldnex_group_title_baseline_90, 'Everything', 'the shown title counts until Chrome reports the new one');
});

test('a cleanup that fails after closing a duplicate says so to a popup that opens later, without the raw error', async () => {
  const W = 277;
  const tabs = makeTopicTabs(W, 27700, { food: 4 });
  Object.assign(tabs[2], { url: tabs[1].url, title: tabs[1].title });
  const { session } = installBrowser(tabs, { sync: { provider: 'offline', setupChoice: 'offline', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  const message = body => sendMessage(listeners, body);
  await import('../background.js?failure-after-closure');
  const query = chrome.tabs.query;
  let closed = false;
  chrome.tabs.remove = async id => {
    tabs.splice(tabs.findIndex(tab => tab.id === id), 1);
    closed = true;
  };
  chrome.tabs.query = async details => {
    if (closed) throw new Error('Synthetic tab failure');
    return query(details);
  };
  const answer = await message({ type: 'TRIGGER_GROUPING', windowId: W });
  chrome.tabs.query = query;
  const { recent } = (await message({ type: 'getOperationState', windowId: W, incognito: false })).state;
  assert.deepEqual(answer, { success: false, code: 'unexpected', operationId: recent.operationId, duplicateTabsClosed: 1 });
  assert.equal(recent.outcome, 'failed');
  assert.equal(recent.code, 'unexpected');
  assert.equal(recent.summary.duplicateTabsClosed, 1);
});

test('the worker refuses a second cleanup as an error and serves and applies a stored plan offer', async () => {
  const W = 228;
  const tabs = makeTopicTabs(W, 22800, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const announced = [];
  chrome.runtime.sendMessage = async message => { announced.push(message); };
  const original = globalThis.fetch;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async (url, options) => {
    await held;
    const user = JSON.parse(options.body).messages.at(-1).content;
    const rows = JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs;
    const content = JSON.stringify({ folders: [{ name: 'Ramen Nights', ids: rows.slice(0, 3).map(row => row[0]) },
      { name: 'Tokyo Getaway', ids: rows.slice(3).map(row => row[0]) }] });
    return { ok: true, async json() { return { choices: [{ message: { content } }] }; } };
  };
  const message = body => sendMessage(listeners, body);
  try {
    await import('../background.js?plan-offer-messages');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });

    // A cleanup already running: the second is refused as an error.
    const first = message({ type: 'TRIGGER_GROUPING', windowId: W });
    await sleep(20);
    assert.deepEqual(await message({ type: 'TRIGGER_GROUPING', windowId: W }), { success: false, code: 'busy' });
    release();
    const done = await first;
    assert.equal(done.success, true);
    assert.equal(done.dispatched, true);
    assert.equal(done.result.source, 'cloud-plan');

    // A stored offer for the unchanged window is served and applied once.
    const groupable = getGroupableTabs(await chrome.tabs.query({ windowId: W }));
    const groups = [{ name: 'Food Plan', color: 'red', tabIds: groupable.slice(0, 3).map(tab => tab.id), kind: 'folder' },
      { name: 'Trip Plan', color: 'blue', tabIds: groupable.slice(3).map(tab => tab.id), kind: 'folder' }];
    // An offer bound to the window as the worker sees it: tab set, engine scope, locked partition and membership.
    const binding = {
      signature: await tabSetSignature(groupable),
      scope: getRunScope(await loadGroupingSettings()).cacheScope,
      locked: lockedPartitionKey((await buildLockedGroups(groupable)).locked),
      membership: groupable.map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1]).sort((a, b) => a[0] - b[0])
    };
    await PlanOfferStore.put(W, { ...binding, groups }, { epoch: await readResetEpoch() });
    const offered = await message({ type: 'GET_PLAN_OFFER', windowId: W });
    assert.equal(offered.offer.windowId, W);
    const applied = await message({ type: 'APPLY_PLAN_OFFER', windowId: W });
    assert.equal(applied.success, true);
    assert.ok(applied.operationId && applied.operationId !== done.operationId);
    assert.equal(applied.result.success, true);
    assert.deepEqual(applied.result.groups.map(group => group.name), ['Food Plan', 'Trip Plan']);
    assert.deepEqual(await message({ type: 'GET_PLAN_OFFER', windowId: W }), { ok: true, offer: null });

    // A changed window: the offer is not served.
    await PlanOfferStore.put(W, { ...binding, signature: 'stale', groups }, { epoch: await readResetEpoch() });
    assert.deepEqual(await message({ type: 'GET_PLAN_OFFER', windowId: W }), { ok: true, offer: null });
    assert.equal(await PlanOfferStore.get(W), null);
  } finally {
    globalThis.fetch = original;
    sync.groupingStrategy = 'site';
  }
});

test('the worker serialises Ungroup with cleanup and Apply, cancels a closed window\'s late plan and reports a failed one', async () => {
  const W = 229;
  const tabs = makeTopicTabs(W, 22900, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const announced = [];
  chrome.runtime.sendMessage = async message => { announced.push(message); };
  const original = globalThis.fetch;
  let release;
  let fail = false;
  globalThis.fetch = async (url, options) => {
    await new Promise(resolve => { release = resolve; });
    if (fail) return { ok: false, status: 500, async json() { return { error: { message: 'Upstream failure' } }; } };
    const user = JSON.parse(options.body).messages.at(-1).content;
    const rows = JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs;
    const content = JSON.stringify({ folders: [{ name: 'Ramen Nights', ids: rows.slice(0, 3).map(row => row[0]) },
      { name: 'Tokyo Getaway', ids: rows.slice(3).map(row => row[0]) }] });
    return { ok: true, async json() { return { choices: [{ message: { content } }] }; } };
  };
  const message = body => sendMessage(listeners, body);
  try {
    await import('../background.js?plan-offer-lock');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });

    // Ungroup waits its turn: refused while a cleanup holds the lock.
    const cleanup = message({ type: 'TRIGGER_GROUPING', windowId: W });
    await sleep(20);
    assert.deepEqual(await message({ type: 'UNGROUP_ALL', windowId: W }), { success: false, code: 'busy' });
    // The cleanup misses its deadline (6 s); the plan is still out when the window closes.
    const done = await cleanup;
    assert.equal(done.result.source, 'plan-pending');
    listeners.windowRemoved(W);
    release();
    await sleep(50);
    assert.ok(!announced.some(item => item.type === 'PLAN_OFFER_READY'), 'a closed window gets no offer');
    assert.equal(await PlanOfferStore.get(W), null);

    // A late plan that fails is reported, so the popup stops promising it.
    fail = true;
    tabs.forEach(tab => { tab.title += ' again'; });
    const second = await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal(second.result.source, 'plan-pending');
    release();
    assert.ok(await waitFor(() => announced.some(item => item.type === 'PLAN_OFFER_FAILED' && item.windowId === W)));
    // A popup that opens later is still told which cleanup the missing answer belongs to.
    const { state } = await message({ type: 'getOperationState', windowId: W, incognito: false });
    assert.equal(state.lateReply, false);
    assert.equal(state.lateFailure.operationId, second.operationId);
  } finally {
    globalThis.fetch = original;
    sync.groupingStrategy = 'site';
  }
});

test('popup requests without a target window cannot mutate another window', async () => {
  const tabs = makeTopicTabs(241, 24100, { food: 2 });
  installBrowser(tabs);
  const listeners = installWorkerEvents();
  let removes = 0;
  let ungroups = 0;
  chrome.tabs.remove = async () => { removes++; };
  chrome.tabs.ungroup = async () => { ungroups++; };
  const message = body => sendMessage(listeners, body);
  await import('../background.js?no-target-window');
  for (const type of ['TRIGGER_GROUPING', 'UNGROUP_ALL', 'APPLY_PLAN_OFFER']) {
    for (const windowId of [undefined, -2]) {
      assert.deepEqual(await message({ type, windowId }), { success: false, code: 'window-closed' });
    }
  }
  assert.equal(removes, 0);
  assert.equal(ungroups, 0);
});

test('getOperationState shows the phase of a running cleanup; a dispatched request alone names the provider', async () => {
  const W = 301;
  const tabs = makeTopicTabs(W, 30100, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const told = [];
  chrome.runtime.sendMessage = async message => { told.push(message.type); };
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  const state = async () => (await message({ type: 'getOperationState', windowId: W, incognito: false })).state;
  try {
    await import('../background.js?operation-state-running');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    const idle = await state();
    assert.ok(Number.isFinite(idle.now));
    assert.deepEqual(idle, { windowId: W, active: null, other: null, recent: null, lateReply: false, lateFailure: null, now: idle.now });

    const cleanup = message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.ok(await waitFor(async () => (await state()).active?.phase === 'requesting'), 'the request is dispatched');
    const running = await state();
    assert.equal(running.active.kind, 'cleanup');
    assert.equal(running.active.dispatched, true);
    assert.equal(running.active.provider, 'openai');
    assert.ok(running.active.operationId);
    assert.equal(plan.requests.length, 1);
    assert.ok(told.includes('OPERATION_STATE_CHANGED'), 'open popups are told');

    // Another window's popup sees work elsewhere, not this window's detail.
    const elsewhere = (await message({ type: 'getOperationState', windowId: 999, incognito: false })).state;
    assert.equal(elsewhere.active, null);
    assert.equal(elsewhere.other.kind, 'cleanup');

    // Cleanup, Apply and Ungroup are each refused and cannot replace the running operation.
    for (const type of ['TRIGGER_GROUPING', 'APPLY_PLAN_OFFER', 'UNGROUP_ALL']) {
      assert.deepEqual(await message({ type, windowId: W }), { success: false, code: 'busy' });
    }
    assert.equal((await state()).active.operationId, running.active.operationId);

    plan.release();
    const done = await cleanup;
    assert.equal(done.success, true);
    const after = await state();
    assert.equal(after.active, null);
    assert.equal(after.recent.operationId, running.active.operationId);
    assert.equal(done.operationId, running.active.operationId, 'the answer names the operation');
    assert.equal(after.recent.outcome, 'complete');
    assert.equal(after.recent.provider, 'openai');
    assert.equal(after.recent.summary.source, 'cloud-plan');
    assert.equal(after.recent.summary.groupsCreated, 2);
    assert.doesNotMatch(JSON.stringify(after), /Ramen|Tokyo|site-/, 'no group names or addresses are carried');
    assert.equal(plan.requests.length, 1, 'reading the state restarted nothing');

    // Once a popup has shown the result, the next popup is not given it as news.
    assert.deepEqual(await message({ type: 'OPERATION_SHOWN', operationId: done.operationId }), { ok: true });
    assert.equal((await state()).recent, null);
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});

test('reusing an earlier result or working locally is reported with no provider named', async () => {
  const W = 302;
  const tabs = makeTopicTabs(W, 30200, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  const recent = async windowId => (await message({ type: 'getOperationState', windowId, incognito: false })).state.recent;
  try {
    await import('../background.js?operation-state-reuse');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    plan.release();
    await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal((await recent(W)).provider, 'openai');

    // The same window again: the result is reused and nothing is dispatched.
    const requestsBefore = plan.requests.length;
    const second = await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal(second.success, true);
    const reused = await recent(W);
    assert.equal(plan.requests.length, requestsBefore);
    assert.equal(reused.dispatched, false);
    assert.equal(reused.provider, undefined);
    assert.match(reused.summary.source, /^(exact-cache|stored-plan)$/);

    // Offline smart mode never dispatches.
    sync.provider = 'offline';
    sync.setupChoice = 'offline';
    tabs.forEach(tab => { tab.title += ' again'; });
    await message({ type: 'TRIGGER_GROUPING', windowId: W });
    const local = await recent(W);
    assert.equal(local.dispatched, false);
    assert.equal(local.provider, undefined);
    assert.equal(plan.requests.length, requestsBefore);
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});

test('a reply that missed the deadline is reported as a distinct pending late reply until it settles', async () => {
  const W = 303;
  const tabs = makeTopicTabs(W, 30300, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  const state = async () => (await message({ type: 'getOperationState', windowId: W, incognito: false })).state;
  try {
    await import('../background.js?operation-state-late');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    const done = await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal(done.result.source, 'plan-pending');
    const pending = await state();
    assert.equal(pending.active, null, 'the click is over');
    assert.equal(pending.lateReply, true);
    assert.equal(pending.recent.summary.source, 'plan-pending');
    plan.release();
    assert.ok(await waitFor(async () => (await state()).lateReply === false), 'the reply landing ends the promise');
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});

test('a private window\'s operation state is never written to storage nor shown to a regular window', async () => {
  const W = 304;
  const tabs = makeTopicTabs(W, 30400, { food: 3, travel: 3 }).map(tab => ({ ...tab, incognito: true }));
  const { session, local, sync } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const message = body => sendMessage(listeners, body);
  await import('../background.js?operation-state-private');
  await chrome.storage.local.set({ openaiApiKey: 'test-only' });
  const done = await message({ type: 'TRIGGER_GROUPING', windowId: W });
  assert.equal(done.success, true);
  await sleep(20);
  const asPrivate = (await message({ type: 'getOperationState', windowId: W, incognito: true })).state;
  assert.equal(asPrivate.recent.outcome, 'complete');
  assert.equal(asPrivate.recent.dispatched, false, 'a private window sends nothing');
  const asRegular = (await message({ type: 'getOperationState', windowId: W, incognito: false })).state;
  assert.equal(asRegular.recent, null);
  assert.deepEqual(session.foldnex_operation_state_v1?.recent ?? [], []);
  assert.ok(!('foldnex_operation_state_v1' in local));
  sync.groupingStrategy = 'site';
});

test('after a worker restart an in-flight operation is reported as interrupted and is not restarted', async () => {
  const W = 305;
  const tabs = makeTopicTabs(W, 30500, { food: 3, travel: 3 });
  const { session, calls } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  session.foldnex_operation_state_v1 = {
    active: { operationId: 'op-lost', kind: 'cleanup', windowId: W, incognito: false, phase: 'requesting', startedAt: Date.now() - 4000, updatedAt: Date.now() - 3000, dispatched: true, provider: 'openai' },
    recent: []
  };
  const listeners = installWorkerEvents();
  const original = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; throw new Error('Nothing may be restarted'); };
  const message = body => sendMessage(listeners, body);
  try {
    await import('../background.js?operation-state-restart');
    const { state } = await message({ type: 'getOperationState', windowId: W, incognito: false });
    assert.equal(state.active, null);
    assert.equal(state.other, null);
    assert.equal(state.recent.outcome, 'interrupted');
    assert.equal(state.recent.operationId, 'op-lost');
    await sleep(30);
    assert.equal(fetches, 0);
    assert.deepEqual(calls.group, []);
  } finally {
    globalThis.fetch = original;
  }
});
