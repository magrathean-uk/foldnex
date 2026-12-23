// The toolbar: whether a click cleans up or opens the popup, and the badge and title.
import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore, readResetEpoch, tabSetSignature } from '../src/cache-engine.js';
import { buildLockedGroups, getGroupableTabs, getRunScope, loadGroupingSettings, lockedPartitionKey } from '../src/grouper.js';

import {
  installBrowser, installHeldPlanFetch, installWorkerEvents, makeTopicTabs, recordToolbar, sendMessage, sleep, waitFor
} from './background-harness.js';

test('Run from toolbar keeps the popup until the setup card is answered', async () => {
  const tabs = makeTopicTabs(227, 22700, { food: 1 });
  const { sync } = installBrowser(tabs, { sync: { oneClickIconMode: true, groupingStrategy: 'site' } });
  const listeners = installWorkerEvents();
  const popups = [];
  chrome.action.setPopup = async ({ popup }) => { popups.push(popup); };
  await import('../background.js?toolbar-setup');
  assert.ok(await waitFor(() => popups.length > 0));
  assert.equal(popups.at(-1), 'popup.html');

  sync.setupChoice = 'cloud';
  listeners.storageChanged({ setupChoice: { newValue: 'cloud' } }, 'sync');
  assert.ok(await waitFor(() => popups.at(-1) === ''));
});

test('the Ungroup shortcut shows no success badge when Chrome ungroups only part', async () => {
  const tabs = makeTopicTabs(251, 25100, { food: 3, dev: 3 }).map((tab, index) => ({ ...tab, groupId: index < 3 ? 1 : 2 }));
  installBrowser(tabs);
  const listeners = installWorkerEvents();
  const badge = [];
  chrome.action.setBadgeText = async details => { badge.push(['text', details.text]); };
  chrome.action.setBadgeBackgroundColor = async details => { badge.push(['colour', details.color]); };
  chrome.tabs.ungroup = async ids => {
    const list = [].concat(ids);
    if (list.length > 1 || list[0] === 25104) throw new Error('Refused');
    tabs.find(tab => tab.id === list[0]).groupId = -1;
  };
  await import('../background.js?partial-ungroup-badge');
  badge.length = 0;
  await listeners.command('ungroup-tabs', { windowId: 251 });
  await sleep(40); // the worker does not wait for the toolbar to paint
  assert.ok(!badge.some(([kind, value]) => kind === 'colour' && value === '#10b981'), 'no green success badge');
  assert.deepEqual(badge.filter(([kind]) => kind === 'text').at(-1), ['text', '5!']);
});

test('toolbar feedback reaches only the window that did the work, for a direct click, both commands and Apply', async () => {
  const W = 260;
  const OTHER = 261;
  const tabs = [...makeTopicTabs(W, 26000, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 26100, { dev: 3 })];
  const { sync, session } = installBrowser(tabs, { sync: { groupingStrategy: 'site', setupChoice: 'offline', provider: 'offline', oneClickIconMode: true } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const message = body => sendMessage(listeners, body);
  const wTabs = tabs.filter(tab => tab.windowId === W).map(tab => tab.id);
  const otherTabs = tabs.filter(tab => tab.windowId === OTHER).map(tab => tab.id);
  const textOf = id => toolbar.shown.get(id)?.text;
  try {
    await import('../background.js?toolbar-feedback');

    // Direct toolbar click.
    await listeners.actionClicked({ windowId: W });
    await sleep(40); // the worker does not wait for the toolbar to paint
    assert.match(textOf(wTabs[0]), /^\d+G$/, 'groups, not tabs');
    assert.match(toolbar.shown.get(wTabs[0]).title, /^Foldnex cleanup: placed \d+ groups?/);
    for (const id of wTabs.slice(1)) assert.equal(toolbar.shown.get(id), undefined, 'only the tab in view is painted');
    for (const id of otherTabs) assert.ok(!textOf(id), 'another window shows nothing');
    assert.ok(toolbar.texts.some(([, text]) => text === '...'), 'loading was shown');
    assert.ok(toolbar.texts.every(([, text]) => text.length <= 4));

    // The shortcut that ungroups shows tabs ungrouped, in its window only.
    await listeners.command('ungroup-tabs', { windowId: W });
    await sleep(40); // the worker does not wait for the toolbar to paint
    assert.match(textOf(wTabs[0]), /^6U$/);
    assert.match(toolbar.shown.get(wTabs[0]).title, /^Foldnex ungroup: ungrouped 6 tabs/);
    for (const id of otherTabs) assert.ok(!textOf(id));

    // Ungrouping again changes nothing, and says so.
    await listeners.command('ungroup-tabs', { windowId: W });
    await sleep(40); // the worker does not wait for the toolbar to paint
    assert.equal(textOf(wTabs[0]), '=');
    assert.match(toolbar.shown.get(wTabs[0]).title, /nothing changed/);

    // The shortcut that groups, in the other window: the first window keeps its own state.
    await listeners.command('group-tabs', { windowId: OTHER });
    await sleep(40); // the worker does not wait for the toolbar to paint
    assert.match(textOf(otherTabs[0]), /^\d+G$/);
    assert.equal(textOf(wTabs[0]), '=', 'the result for the other window is not shown here');

    // Apply: a stored offer is applied and reported as groups placed.
    Object.assign(sync, { provider: 'openai', groupingStrategy: 'task' });
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    const groupable = getGroupableTabs(await chrome.tabs.query({ windowId: W }));
    await PlanOfferStore.put(W, {
      signature: await tabSetSignature(groupable),
      scope: getRunScope(await loadGroupingSettings()).cacheScope,
      locked: lockedPartitionKey((await buildLockedGroups(groupable)).locked),
      membership: groupable.map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1]).sort((a, b) => a[0] - b[0]),
      groups: [{ name: 'Food Plan', color: 'red', tabIds: groupable.slice(0, 3).map(tab => tab.id), kind: 'folder' },
        { name: 'Trip Plan', color: 'blue', tabIds: groupable.slice(3).map(tab => tab.id), kind: 'folder' }]
    }, { epoch: await readResetEpoch() });
    const applied = await message({ type: 'APPLY_PLAN_OFFER', windowId: W });
    await sleep(40); // the worker does not wait for the toolbar to paint
    assert.equal(applied.result.success, true);
    assert.equal(textOf(wTabs[0]), '2G');
    assert.match(toolbar.shown.get(wTabs[0]).title, /^Foldnex late grouping: placed 2 groups/);
    assert.match(textOf(otherTabs[0]), /^\d+G$/, 'the other window still shows its own result');

    // Applying an offer that no longer exists is a neutral "nothing changed", not a success.
    await message({ type: 'APPLY_PLAN_OFFER', windowId: W });
    await sleep(40); // the worker does not wait for the toolbar to paint
    assert.equal(textOf(wTabs[0]), '=');
    assert.match(toolbar.shown.get(wTabs[0]).title, /^Foldnex late grouping: nothing changed/);
  } finally {
    sync.groupingStrategy = 'site';
  }
});

test('a refused second operation leaves the running operation\'s badge alone', async () => {
  const W = 262;
  const tabs = makeTopicTabs(W, 26200, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  try {
    await import('../background.js?toolbar-refused');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    const first = message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.ok(await waitFor(() => toolbar.shown.get(26200)?.text === '...'));
    await message({ type: 'UNGROUP_ALL', windowId: W });
    await listeners.command('ungroup-tabs', { windowId: W });
    await sleep(40); // the worker does not wait for the toolbar to paint
    assert.equal(toolbar.shown.get(26200).text, '...', 'a refused Ungroup does not replace loading');
    plan.release();
    await first;
    assert.ok(await waitFor(() => /^\d+G$/.test(toolbar.shown.get(26200).text)), 'the result replaces loading');
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});

test('every open tab follows Run from toolbar when it is switched, also after a worker restart', async () => {
  const W = 267;
  const OTHER = 268;
  const tabs = [...makeTopicTabs(W, 26700, { food: 2 }), ...makeTopicTabs(OTHER, 26800, { dev: 2 })];
  const { sync, session, calls } = installBrowser(tabs, { sync: { provider: 'offline', setupChoice: 'offline', oneClickIconMode: true, groupingStrategy: 'site' } });
  session.foldnex_session_started_v1 = true;
  // Chrome keeps these values over a worker restart; a tab's own value wins over the global one.
  const perTab = new Map();
  let global = 'popup.html';
  const install = () => {
    const listeners = installWorkerEvents();
    chrome.action.setPopup = async ({ tabId, popup }) => {
      if (tabId === undefined) global = popup;
      else perTab.set(tabId, popup);
    };
    chrome.runtime.sendMessage = async () => {};
    return listeners;
  };
  const opens = id => perTab.get(id) ?? global;
  const allOpen = popup => waitFor(() => global === popup && tabs.every(tab => opens(tab.id) === popup));
  const switchTo = (listeners, on) => {
    sync.oneClickIconMode = on;
    listeners.storageChanged({ oneClickIconMode: { oldValue: !on, newValue: on } }, 'sync');
  };

  install();
  await import('../background.js?mode-first-worker');
  assert.ok(await allOpen(''));
  const listeners = install();
  await import('../background.js?mode-second-worker');
  await sleep(40);
  assert.ok(await allOpen(''));
  assert.equal(perTab.size, 0, 'a worker start sets nothing on the tabs');

  switchTo(listeners, false);
  assert.ok(await allOpen('popup.html'), 'switched off, every tab opens the popup');
  switchTo(listeners, true);
  assert.ok(await allOpen(''), 'switched on again, no tab keeps the popup');

  // Switched off during an operation: the tabs are set once it ends.
  const message = body => sendMessage(listeners, body);
  const ungroup = chrome.tabs.ungroup;
  let release;
  chrome.tabs.ungroup = async ids => {
    await new Promise(resolve => { release = resolve; });
    return ungroup(ids);
  };
  tabs[0].groupId = 5;
  const running = message({ type: 'UNGROUP_ALL', windowId: W });
  assert.ok(await waitFor(() => Boolean(release)));
  switchTo(listeners, false);
  assert.ok(await waitFor(() => global === 'popup.html'));
  await sleep(40);
  release();
  assert.equal((await running).success, true);
  assert.ok(await allOpen('popup.html'), 'the check held back by the operation still sets every tab');

  // A click that still reaches the worker cleans up nothing and repairs the tab.
  perTab.set(26700, '');
  await listeners.actionClicked({ id: 26700, windowId: W });
  assert.deepEqual(calls.group, []);
  assert.equal(opens(26700), 'popup.html');
});

test('a pass over the tabs that a stopped worker left unfinished is repeated by the next one', async () => {
  const tabs = makeTopicTabs(273, 27300, { food: 3 });
  const { session } = installBrowser(tabs, { sync: { provider: 'offline', setupChoice: 'offline', oneClickIconMode: true, groupingStrategy: 'site' } });
  session.foldnex_session_started_v1 = true;
  session.foldnex_toolbar_mode_v1 = 'changing';
  installWorkerEvents();
  const perTab = new Map([[27301, 'popup.html']]);
  chrome.action.setPopup = async ({ tabId, popup }) => { if (tabId !== undefined) perTab.set(tabId, popup); };
  await import('../background.js?mode-pass-cut-short');
  assert.ok(await waitFor(() => tabs.every(tab => perTab.get(tab.id) === '')));
  assert.ok(await waitFor(() => session.foldnex_toolbar_mode_v1 === 'direct'));
});

test('a shortcut refused because another window is being tidied says so in its own window', async () => {
  const W = 274;
  const OTHER = 275;
  const tabs = [...makeTopicTabs(W, 27400, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 27500, { dev: 3 })];
  const { sync, session, calls } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  const textOf = id => toolbar.shown.get(id)?.text;
  try {
    await import('../background.js?toolbar-busy-elsewhere');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    const first = message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.ok(await waitFor(() => textOf(27400) === '...'));
    for (const command of ['group-tabs', 'ungroup-tabs']) {
      await listeners.command(command, { windowId: OTHER });
      assert.ok(await waitFor(() => textOf(27500) === 'BUSY'), command);
      assert.match(toolbar.shown.get(27500).title, /busy in another window/);
    }
    assert.equal(textOf(27400), '...', 'the running window keeps its badge');
    assert.deepEqual(calls.group, []);
    plan.release();
    assert.equal((await first).success, true);
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});

test('a direct click whose engine rejects the key shows a local result, and opens Settings once', async () => {
  const W = 276;
  const tabs = makeTopicTabs(W, 27600, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', oneClickIconMode: true, groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  let opened = 0;
  chrome.runtime.openOptionsPage = async () => { opened++; };
  chrome.runtime.sendMessage = async () => {};
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 401, statusText: 'Unauthorized', async json() { return { error: { message: 'Invalid key' } }; } });
  try {
    await import('../background.js?toolbar-engine-rejected');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    for (const round of [1, 2]) {
      await listeners.actionClicked({ id: 27600, windowId: W });
      assert.ok(await waitFor(() => /^\d+L$/.test(toolbar.shown.get(27600)?.text)), `click ${round}`);
      // The title is painted after the letter.
      assert.ok(await waitFor(() => /on this device; the API key is missing or was rejected/.test(toolbar.shown.get(27600).title)));
      assert.equal(opened, 1, 'Settings opens for the first click only');
    }
  } finally {
    globalThis.fetch = original;
    sync.groupingStrategy = 'site';
  }
});

test('WAIT goes when Ungroup or a new cleanup cancels the late request', async () => {
  const W = 266;
  const tabs = makeTopicTabs(W, 26600, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const plan = installHeldPlanFetch();
  const message = body => sendMessage(listeners, body);
  const textOf = id => toolbar.shown.get(id)?.text;
  const lateClick = async () => {
    const done = await message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.equal(done.result.source, 'plan-pending');
    assert.ok(await waitFor(() => textOf(26600) === 'WAIT'));
  };
  try {
    await import('../background.js?toolbar-late-cancelled');
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });

    await lateClick();
    assert.equal((await message({ type: 'UNGROUP_ALL', windowId: W })).success, true);
    assert.ok(await waitFor(() => textOf(26600) === '', 4000), 'nothing is being prepared after Ungroup');

    tabs.forEach(tab => { tab.title += ' again'; });
    await lateClick();
    // A title that changes by itself keeps the late request; another page does not.
    tabs.forEach(tab => { tab.url += '/next'; });
    const sent = plan.requests.length;
    const second = message({ type: 'TRIGGER_GROUPING', windowId: W });
    assert.ok(await waitFor(() => plan.requests.length > sent));
    plan.release();
    assert.equal((await second).result.source, 'cloud-plan');
    assert.ok(await waitFor(() => textOf(26600) === '2G'));
    assert.ok(await waitFor(() => textOf(26600) === '', 4000), 'nothing is being prepared after the new cleanup');
  } finally {
    plan.restore();
    sync.groupingStrategy = 'site';
  }
});
