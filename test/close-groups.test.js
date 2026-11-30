import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore } from '../src/cache-engine.js';
import { closeAllGroups, executeTabGrouping } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, OPENAI, sleep, waitFor } from './plan-harness.js';

// Close all groups: the popup's counted groups in one window close with their
// tabs; nothing else does.

function tab(id, windowId, groupId = -1, extra = {}) {
  return { id, windowId, groupId, pinned: false, incognito: false, ...extra };
}

/** Chrome tabs for closeAllGroups: query by window, remove (batch or one), create and get. */
function installTabs(tabs, { failBatch = false, refuse = new Set() } = {}) {
  installBrowser([]);
  const calls = { remove: [], create: [] };
  let nextId = 900;
  chrome.tabs.query = async (query = {}) => tabs
    .filter(item => query.windowId === undefined || item.windowId === query.windowId)
    .map(item => ({ ...item }));
  chrome.tabs.get = async id => {
    const found = tabs.find(item => item.id === id);
    if (!found) throw new Error(`No tab with id: ${id}`);
    return { ...found };
  };
  chrome.tabs.create = async details => {
    calls.create.push(details);
    const made = tab(nextId++, details.windowId);
    tabs.push(made);
    return { ...made };
  };
  chrome.tabs.remove = async ids => {
    calls.remove.push(ids);
    const list = [].concat(ids);
    if (Array.isArray(ids) && failBatch) {
      // Chrome closes the batch in order and stops at the first id it cannot close.
      for (const id of list) {
        const index = tabs.findIndex(item => item.id === id);
        if (index < 0 || refuse.has(id)) break;
        tabs.splice(index, 1);
      }
      throw new Error('No tab with id');
    }
    for (const id of list) {
      const index = tabs.findIndex(item => item.id === id);
      if (index < 0 || refuse.has(id)) throw new Error(`No tab with id: ${id}`);
    }
    for (const id of list) tabs.splice(tabs.findIndex(item => item.id === id), 1);
  };
  return calls;
}

test('closeAllGroups closes exactly the counted groups\' tabs in the window and keeps the rest', async () => {
  const tabs = [
    tab(1, 10, -1, { pinned: true }),
    tab(2, 10, 51),
    tab(3, 10, 51),
    tab(4, 10, 52),
    tab(5, 10),
    tab(6, 10, 53), // a group made after the confirm
    tab(7, 20, 61) // another window
  ];
  const calls = installTabs(tabs);
  const result = await closeAllGroups(10, [51, 52]);
  assert.deepEqual(result, { closedGroups: 2, closedTabs: 3 });
  assert.deepEqual(calls.remove, [[2, 3, 4]], 'one batched remove');
  assert.deepEqual(calls.create, [], 'tabs remain, so no new tab');
  assert.deepEqual(tabs.map(item => item.id), [1, 5, 6, 7]);
});

test('closeAllGroups opens one tab first only when the window would be left empty', async () => {
  const tabs = [tab(1, 10, 51), tab(2, 10, 52)];
  const order = [];
  const calls = installTabs(tabs);
  const create = chrome.tabs.create;
  const remove = chrome.tabs.remove;
  chrome.tabs.create = async details => { order.push('create'); return create(details); };
  chrome.tabs.remove = async ids => { order.push('remove'); return remove(ids); };
  const result = await closeAllGroups(10, [51, 52]);
  assert.deepEqual(result, { closedGroups: 2, closedTabs: 2 });
  assert.deepEqual(calls.create, [{ windowId: 10, active: true }]);
  assert.deepEqual(order, ['create', 'remove']);
  assert.deepEqual(tabs.map(item => item.windowId), [10], 'the window keeps its new tab');
});

test('closeAllGroups retries per tab after a refused batch and counts the tabs that are gone', async () => {
  const tabs = [tab(2, 10, 51), tab(3, 10, 51), tab(4, 10, 52), tab(5, 10)];
  const calls = installTabs(tabs, { failBatch: true });
  // Tab 3 closes between the count and the close.
  const query = chrome.tabs.query;
  chrome.tabs.query = async q => {
    const found = await query(q);
    tabs.splice(tabs.findIndex(item => item.id === 3), 1);
    return found;
  };
  const result = await closeAllGroups(10, [51, 52]);
  assert.deepEqual(calls.remove, [[2, 3, 4], 2, 3, 4]);
  // The batch closed tab 2 before stopping at the missing tab 3: every counted tab is gone.
  assert.deepEqual(result, { closedGroups: 2, closedTabs: 3 });
  assert.deepEqual(tabs.map(item => item.id), [5]);
});

test('closeAllGroups does not count a group whose tab Chrome refused to close', async () => {
  const tabs = [tab(2, 10, 51), tab(3, 10, 52), tab(5, 10)];
  installTabs(tabs, { failBatch: true, refuse: new Set([3]) });
  assert.deepEqual(await closeAllGroups(10, [51, 52]), { closedGroups: 1, closedTabs: 1 });
});

test('closeAllGroups with nothing counted or no window closes nothing', async () => {
  const tabs = [tab(2, 10, 51)];
  const calls = installTabs(tabs);
  assert.deepEqual(await closeAllGroups(10, []), { closedGroups: 0, closedTabs: 0 });
  assert.deepEqual(await closeAllGroups(10, [-1]), { closedGroups: 0, closedTabs: 0 });
  await assert.rejects(closeAllGroups(undefined, [51]), /No window/);
  assert.deepEqual(calls.remove, []);
});

test('closeAllGroups ends the window\'s late plan: one in flight offers nothing and a waiting offer goes', async () => {
  const groupAll = (tabs, groupId) => tabs.forEach(item => { item.groupId = groupId; });
  // In flight.
  const flying = makeTabs(701, 70100);
  installBrowser(flying);
  const inFlight = installProvider({ delayMs: 300 });
  const offers = [];
  try {
    const click = await executeTabGrouping(701, OPENAI, { budgetMs: 100, onPlanOffer: id => offers.push(id) });
    assert.equal(click.source, 'plan-pending');
    groupAll(flying, 77);
    chrome.tabs.create = async () => ({ id: 1 });
    await closeAllGroups(701, [77]);
    await sleep(400);
    assert.deepEqual(offers, []);
    assert.equal(await PlanOfferStore.get(701), null);
  } finally {
    inFlight.restore();
  }

  // Waiting.
  const offered = makeTabs(702, 70200);
  installBrowser(offered);
  const late = installProvider({ delayMs: 400 });
  try {
    const click = await executeTabGrouping(702, OPENAI, { budgetMs: 300, onPlanOffer: id => offers.push(id) });
    assert.equal(click.source, 'plan-pending');
    assert.ok(await waitFor(async () => Boolean(await PlanOfferStore.get(702))), 'the late plan is offered');
    groupAll(offered, 78);
    chrome.tabs.create = async () => ({ id: 1 });
    await closeAllGroups(702, [78]);
    assert.equal(await PlanOfferStore.get(702), null);
  } finally {
    late.restore();
  }
});
