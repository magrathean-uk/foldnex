// A late grouping that waits in a window, and how the toolbar leads to it.
import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore, readResetEpoch, tabSetSignature } from '../src/cache-engine.js';
import { buildLockedGroups, getGroupableTabs, getRunScope, loadGroupingSettings, lockedPartitionKey } from '../src/grouper.js';

import {
  installBrowser, installHeldPlanFetch, installWorkerEvents, makeTopicTabs, recordToolbar, sendMessage, sleep, storeFittingOffer, waitFor
} from './background-harness.js';

test('direct toolbar mode opens the popup only for the window with a verified late grouping, and hands the click back when it clears', async () => {
  const W = 240;
  const OTHER = 241;
  const tabs = [...makeTopicTabs(W, 24000, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 24100, { dev: 3 })];
  const { sync, session, calls } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', oneClickIconMode: true, groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const popups = [];
  chrome.action.setPopup = async details => { popups.push(details); };
  const tabPopup = id => popups.filter(details => details.tabId === id).at(-1)?.popup;
  chrome.runtime.sendMessage = async () => {};
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  const groupCalls = () => calls.group.length;
  try {
    await import('../background.js?late-offer-direct-mode');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    assert.ok(await waitFor(() => popups.some(details => details.tabId === undefined && details.popup === '')), 'direct mode is on');

    // The click's answer misses the deadline; the late answer then lands.
    const done = await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal(done.result.source, 'plan-pending');
    assert.notEqual(tabPopup(24000), 'popup.html', 'nothing waits yet');
    const groupedBefore = groupCalls();
    plan.release();
    assert.ok(await waitFor(() => tabPopup(24000) === 'popup.html'), 'the window with the offer opens the popup');
    assert.notEqual(tabPopup(24100), 'popup.html', 'another window keeps the direct click');
    assert.ok(popups.filter(details => details.popup === 'popup.html' && details.tabId !== undefined).every(details => details.tabId < 24100));
    assert.equal(groupCalls(), groupedBefore, 'a late answer never changes the strip by itself');

    // Reopening finds the same offer and starts no cleanup.
    const found = await message({ type: 'GET_PLAN_OFFER', windowId: W });
    assert.equal(found.ok, true);
    assert.ok(found.offer.groups >= 1);
    assert.equal(groupCalls(), groupedBefore);
    assert.equal((await message({ type: 'GET_PLAN_OFFER', windowId: OTHER })).offer, null, 'another window sees nothing');

    // Keep the current grouping: the offer is gone and the direct click returns.
    assert.deepEqual(await message({ type: 'DISMISS_PLAN_OFFER', windowId: W }), { success: true });
    assert.equal(await PlanOfferStore.get(W), null);
    assert.equal(tabPopup(24000), '');
    assert.equal(groupCalls(), groupedBefore, 'keeping applies nothing');

    // Changed membership: a tab event re-checks the offer and takes the popup back.
    const offerAgain = async () => {
      const groupable = getGroupableTabs(await chrome.tabs.query({ windowId: W }));
      await PlanOfferStore.put(W, {
        signature: await tabSetSignature(groupable),
        scope: getRunScope(await loadGroupingSettings()).cacheScope,
        locked: lockedPartitionKey((await buildLockedGroups(groupable)).locked),
        membership: groupable.map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1]).sort((a, b) => a[0] - b[0]),
        groups: [{ name: 'Food Plan', color: 'red', tabIds: groupable.slice(0, 3).map(tab => tab.id), kind: 'folder' },
          { name: 'Trip Plan', color: 'blue', tabIds: groupable.slice(3).map(tab => tab.id), kind: 'folder' }]
      }, { epoch: await readResetEpoch() });
      await message({ type: 'GET_PLAN_OFFER', windowId: W });
    };
    await offerAgain();
    assert.ok(await waitFor(() => tabPopup(24000) === 'popup.html'));
    tabs.push({ ...makeTopicTabs(W, 24050, { dev: 1 })[0], index: 6 });
    await listeners.tabCreated(tabs.at(-1));
    assert.ok(await waitFor(() => tabPopup(24000) === ''), 'a changed window hands the click back');
    assert.equal(await PlanOfferStore.get(W), null, 'a changed window drops the offer');
    tabs.pop();

    // Another engine keeps the offer: the popup says which engine made it, so it stays in reach.
    await offerAgain();
    assert.ok(await waitFor(() => tabPopup(24000) === 'popup.html'));
    sync.provider = 'offline';
    listeners.storageChanged({ provider: { newValue: 'offline' } }, 'sync');
    const other = await message({ type: 'GET_PLAN_OFFER', windowId: W });
    assert.equal(other.offer.settingsChanged, true);
    assert.deepEqual(other.offer.madeWith, { provider: 'openai', strategy: 'task' });
    assert.equal(tabPopup(24000), 'popup.html', 'the popup still leads to the offer');
    assert.ok(await PlanOfferStore.get(W));
    sync.provider = 'openai';

    // The tab the person switches to takes the popup as well.
    assert.equal(tabPopup(24001), undefined, 'a tab that was not in view was not touched');
    listeners.tabActivated({ windowId: W, tabId: 24001 });
    assert.ok(await waitFor(() => tabPopup(24001) === 'popup.html'));

    // Ungroup clears the offer and the popup with it.
    await offerAgain();
    assert.ok(await waitFor(() => tabPopup(24000) === 'popup.html'));
    assert.equal((await message({ type: 'UNGROUP_ALL', windowId: W })).success, true);
    assert.ok(await waitFor(() => tabPopup(24000) === '' && tabPopup(24001) === ''), 'Ungroup hands the click back');
    assert.equal(await PlanOfferStore.get(W), null);

    // A window closing clears the offer and the popup is never set again for it.
    await offerAgain();
    assert.ok(await waitFor(() => tabPopup(24000) === 'popup.html'));
    listeners.windowRemoved(W);
    assert.ok(await waitFor(async () => (await PlanOfferStore.get(W)) === null));
    const afterClose = popups.length;
    await sleep(60);
    assert.equal(popups.length, afterClose, 'a closed window is not touched again');

    // Leaving direct mode returns the normal popup for everyone.
    sync.oneClickIconMode = false;
    listeners.storageChanged({ oneClickIconMode: { newValue: false } }, 'sync');
    assert.ok(await waitFor(() => popups.filter(details => details.tabId === undefined).at(-1).popup === 'popup.html'));
    assert.ok(await waitFor(() => tabs.every(tab => tabPopup(tab.id) === 'popup.html')), 'no tab keeps the direct click');
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});

test('a tab event looks up the offer of its own window only, and a changed setting looks up every one', async () => {
  const W = 243;
  const OTHER = 244;
  const tabs = [...makeTopicTabs(W, 24300, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 24400, { food: 3, travel: 3 })];
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', oneClickIconMode: true, groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  await chrome.storage.local.set({ openaiApiKey: 'test-only' });
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.action.setPopup = async () => {};
  chrome.runtime.sendMessage = async () => {};
  const textOf = id => toolbar.shown.get(id)?.text;
  try {
    await storeFittingOffer(W);
    await storeFittingOffer(OTHER);
    await import('../background.js?offer-scope');
    assert.ok(await waitFor(() => textOf(24300) === 'PLAN' && textOf(24400) === 'PLAN'));
    await sleep(50);
    const reads = [];
    const { get } = chrome.storage.session;
    chrome.storage.session.get = async keys => { reads.push(...[].concat(keys)); return get(keys); };
    const looked = () => [W, OTHER].filter(id => reads.includes(PlanOfferStore.keyFor(id)));

    // The window is as it was, so the offer stays.
    await listeners.tabUpdated(24301, { title: 'Bread, again' }, { ...tabs[1], title: 'Bread, again' });
    await sleep(300);
    assert.deepEqual(looked(), [W]);
    assert.deepEqual([textOf(24300), textOf(24400)], ['PLAN', 'PLAN']);

    // A tab that joins a group makes the offer of its window stale.
    reads.length = 0;
    tabs[7].groupId = 5;
    await listeners.tabUpdated(24401, { groupId: 5 }, { ...tabs[7] });
    assert.ok(await waitFor(() => textOf(24400) === ''));
    assert.deepEqual(looked(), [OTHER]);
    assert.equal(await PlanOfferStore.get(OTHER), null);
    assert.equal(textOf(24300), 'PLAN');

    tabs[7].groupId = -1;
    await storeFittingOffer(OTHER);
    assert.equal((await sendMessage(listeners, { type: 'GET_PLAN_OFFER', windowId: OTHER })).ok, true);
    assert.ok(await waitFor(() => textOf(24400) === 'PLAN'));
    await sleep(50);
    reads.length = 0;
    listeners.storageChanged({ openaiModel: { newValue: 'gpt-6' } }, 'sync');
    await sleep(100);
    assert.deepEqual(looked(), [W, OTHER]);
  } finally {
    sync.groupingStrategy = 'site';
  }
});

test('a failed offer lookup is reported as a failure, never as no offer, and a dismissal waits for a running operation', async () => {
  const W = 242;
  const tabs = makeTopicTabs(W, 24200, { food: 3 });
  const { session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  const message = body => sendMessage(listeners, body);
  await import('../background.js?late-offer-lookup-failure');
  const query = chrome.tabs.query;
  chrome.tabs.query = async () => { throw new Error('synthetic lookup failure'); };
  const failed = await message({ type: 'GET_PLAN_OFFER', windowId: W });
  chrome.tabs.query = query;
  assert.equal(failed.ok, false);
  assert.equal(failed.offer, null);
  assert.deepEqual(await message({ type: 'GET_PLAN_OFFER', windowId: W }), { ok: true, offer: null });
  assert.deepEqual(await message({ type: 'DISMISS_PLAN_OFFER' }), { success: false, code: 'window-closed' });
});

test('a late answer shows waiting on its window, then a plan cue in direct mode that clears with the offer', async () => {
  const W = 263;
  const OTHER = 264;
  const tabs = [...makeTopicTabs(W, 26300, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 26400, { dev: 3 })];
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', oneClickIconMode: true, groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.action.setPopup = async () => {};
  chrome.runtime.sendMessage = async () => {};
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  const textOf = id => toolbar.shown.get(id)?.text;
  try {
    await import('../background.js?toolbar-late-offer');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    const done = await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal(done.result.source, 'plan-pending');
    await sleep(40);
    assert.equal(textOf(26300), 'WAIT');
    assert.match(toolbar.shown.get(26300).title, /late grouping is being prepared for this window/);
    assert.ok(!textOf(26400));

    plan.release();
    assert.ok(await waitFor(() => textOf(26300) === 'PLAN' && /waiting/.test(toolbar.shown.get(26300).title)), 'the waiting offer is visible on the window\'s tabs');
    assert.match(toolbar.shown.get(26300).title, /late grouping is waiting/);
    assert.ok(!textOf(26400), 'another window shows no cue');

    // A tab opened meanwhile shows the cue too, until the check finds that it makes the offer stale.
    tabs.push({ ...makeTopicTabs(W, 26350, { dev: 1 })[0], index: 6 });
    listeners.tabActivated({ windowId: W, tabId: 26350 });
    assert.ok(await waitFor(() => textOf(26350) === 'PLAN'), 'the new tab carries the badge');
    await listeners.tabCreated(tabs.at(-1));
    assert.ok(await waitFor(() => textOf(26300) === '' && textOf(26350) === '', 1500), 'a stale offer no longer shows its cue');
    assert.equal(toolbar.shown.get(26350).title, 'Foldnex - Clean up and group tabs');
    assert.equal(await PlanOfferStore.get(W), null);

    // Keeping the current grouping also drops a waiting offer, and the cue reverts to idle.
    const groupable = getGroupableTabs(await chrome.tabs.query({ windowId: W }));
    await PlanOfferStore.put(W, {
      signature: await tabSetSignature(groupable),
      scope: getRunScope(await loadGroupingSettings()).cacheScope,
      locked: lockedPartitionKey((await buildLockedGroups(groupable)).locked),
      membership: groupable.map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1]).sort((a, b) => a[0] - b[0]),
      groups: [{ name: 'Food Plan', color: 'red', tabIds: groupable.slice(0, 3).map(tab => tab.id), kind: 'folder' },
        { name: 'Trip Plan', color: 'blue', tabIds: groupable.slice(3).map(tab => tab.id), kind: 'folder' }]
    }, { epoch: await readResetEpoch() });
    await message({ type: 'GET_PLAN_OFFER', windowId: W });
    assert.ok(await waitFor(() => textOf(26300) === 'PLAN', 1500));
    assert.deepEqual(await message({ type: 'DISMISS_PLAN_OFFER', windowId: W }), { success: true });
    await sleep(40);
    assert.equal(textOf(26300), '');
    assert.equal(toolbar.shown.get(26300).title, 'Foldnex - Clean up and group tabs');
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});

test('in popup mode the plan cue goes once the offer is kept or applied', async () => {
  const W = 265;
  const tabs = makeTopicTabs(W, 26500, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const message = body => sendMessage(listeners, body);
  const textOf = id => toolbar.shown.get(id)?.text;
  try {
    await import('../background.js?toolbar-popup-mode-offer');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });

    // A cleanup of the unchanged window points to the offer; the user keeps the current grouping.
    await storeFittingOffer(W);
    const pointed = await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal(pointed.result.source, 'plan-offer-pending');
    assert.ok(await waitFor(() => textOf(26500) === 'PLAN'));
    assert.deepEqual(await message({ type: 'DISMISS_PLAN_OFFER', windowId: W }), { success: true });
    assert.ok(await waitFor(() => textOf(26500) === '', 4000), 'nothing waits after Keep current');

    await storeFittingOffer(W);
    await message({ type: 'GET_PLAN_OFFER', windowId: W });
    assert.ok(await waitFor(() => textOf(26500) === 'PLAN'), 'a waiting offer shows its cue in popup mode too');
    assert.equal((await message({ type: 'APPLY_PLAN_OFFER', windowId: W })).result.success, true);
    assert.ok(await waitFor(() => textOf(26500) === '2G'));
    assert.ok(await waitFor(() => textOf(26500) === '', 4000), 'nothing waits after Apply');
  } finally {
    sync.groupingStrategy = 'site';
  }
});

test('a worker restarted in popup mode shows the plan cue only for an offer that still fits its window', async () => {
  const W = 269;
  const OTHER = 270;
  const tabs = [...makeTopicTabs(W, 26900, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 27000, { food: 3, travel: 3 })];
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  // The earlier worker had painted the tab in view of the first window.
  session.foldnex_toolbar_tabs_v1 = { [W]: [26900] };
  await chrome.storage.local.set({ openaiApiKey: 'test-only' });
  installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const textOf = id => toolbar.shown.get(id)?.text;
  try {
    // Both offers were stored by the earlier worker; one window has gained a tab since.
    await storeFittingOffer(W);
    await storeFittingOffer(OTHER);
    tabs.push({ ...makeTopicTabs(W, 26950, { dev: 1 })[0], index: 6 });

    await import('../background.js?toolbar-popup-mode-restart');
    assert.ok(await waitFor(() => textOf(27000) === 'PLAN'), 'an offer that still fits shows its cue again');
    assert.ok(await waitFor(() => textOf(26900) === ''), 'the changed window shows none');
    assert.ok(!textOf(26950));
    assert.ok(!toolbar.texts.some(([id, text]) => id < 27000 && text === 'PLAN'), 'not even for a moment');
    assert.equal(await PlanOfferStore.get(W), null, 'the stale offer is dropped');
    assert.ok(await PlanOfferStore.get(OTHER), 'the fitting offer is kept');
  } finally {
    sync.groupingStrategy = 'site';
  }
});

test('a tab moved out of a window with a waiting offer takes the click of its new window', async () => {
  const W = 271;
  const OTHER = 272;
  const tabs = [...makeTopicTabs(W, 27100, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 27200, { dev: 2 })];
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', oneClickIconMode: true, groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  await chrome.storage.local.set({ openaiApiKey: 'test-only' });
  const listeners = installWorkerEvents();
  chrome.tabs.onAttached = { addListener(listener) { listeners.tabAttached = listener; } };
  chrome.tabs.onDetached = { addListener(listener) { listeners.tabDetached = listener; } };
  chrome.runtime.sendMessage = async () => {};
  const perTab = new Map();
  chrome.action.setPopup = async ({ tabId, popup }) => { if (tabId !== undefined) perTab.set(tabId, popup); };
  try {
    await storeFittingOffer(W);
    await import('../background.js?moved-tab-popup');
    const moved = tabs.find(tab => tab.id === 27100);
    assert.ok(await waitFor(() => perTab.get(moved.id) === 'popup.html'));
    assert.deepEqual([...perTab.keys()], [moved.id], 'only the tab in view of the window with the offer is set');

    moved.windowId = OTHER;
    moved.index = 2;
    listeners.tabDetached(moved.id, { oldWindowId: W, oldPosition: 0 });
    listeners.tabAttached(moved.id, { newWindowId: OTHER, newPosition: 2 });
    assert.ok(await waitFor(() => perTab.get(moved.id) === ''), 'the moved tab has the direct click of its new window');
    assert.ok(await waitFor(async () => await PlanOfferStore.get(W) === null), 'the changed window drops its offer');
  } finally {
    sync.groupingStrategy = 'site';
  }
});
