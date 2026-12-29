// Auto-group in the service worker: which tabs count as new, pauses, an attach in
// flight, and that nothing is sent or prepared in the background.
import assert from 'node:assert/strict';
import test from 'node:test';

import { WindowPlanStore } from '../src/cache-engine.js';
import { attachNewTab, createBackgroundClassifier, createNewTabTracker } from '../src/background-classifier.js';

import {
  installBrowser, installCloudFetch, installWorkerEvents, keyForTitle, makeArea, makeTopicTabs, sendMessage, sleep, waitFor
} from './background-harness.js';
import { controlTimers } from './plan-harness.js';

function recordingClassifier({ tracker = createNewTabTracker(), ...options } = {}) {
  const attached = [];
  const classifier = createBackgroundClassifier({
    attach: async id => {
      attached.push(id);
      return { placed: false };
    },
    tracker,
    ...options
  });
  return { classifier, tracker, attached };
}

test('only a tab opened or navigated with Auto-group on becomes a candidate, until it is grouped or taken out', async () => {
  const W = 206;
  const tabs = makeTopicTabs(W, 20600, { food: 4 });
  installBrowser(tabs);
  const { classifier, attached, tracker } = recordingClassifier();
  const on = { autoGroup: true };
  const [a, b, c, d] = tabs;
  try {
    // Opened while Auto-group was on, then loaded: it is attached locally.
    await classifier.noteTabCreated({ ...a, status: 'loading', url: '', pendingUrl: a.url }, on);
    await classifier.noteTabUpdated(a.id, { status: 'complete' }, a, on);
    assert.deepEqual(attached, [a.id]);

    // Grouped, then taken out by the user: no longer a candidate.
    await classifier.noteTabUpdated(a.id, { groupId: 7 }, { ...a, groupId: 7 }, on);
    assert.deepEqual(await tracker.candidateIds(), []);
    await tracker.markNew(a.id);
    await classifier.noteTabUpdated(a.id, { groupId: -1 }, a, on);
    assert.deepEqual(await tracker.candidateIds(), []);

    // A fragment change is not a new page; an old tab's reload or title change is not new either.
    await classifier.noteTabUpdated(a.id, { url: `${a.url}#comments` }, { ...a, url: `${a.url}#comments` }, on);
    await classifier.noteTabUpdated(b.id, { status: 'complete' }, b, on);
    await classifier.noteTabUpdated(c.id, { title: 'Kitchen notes' }, { ...c, title: 'Kitchen notes' }, on);
    await classifier.noteTabUpdated(c.id, { url: 'https://www.food-site-20602.com/other' }, { ...c, url: 'https://www.food-site-20602.com/other' }, on);
    await sleep(60);
    assert.equal(attached.length, 1);
    assert.deepEqual(await tracker.candidateIds(), []);

    // Opening a new page makes the taken-out tab a candidate again.
    const next = 'https://www.food-site-20600.com/another';
    await classifier.noteTabUpdated(a.id, { status: 'loading', url: next }, { ...a, status: 'loading', url: next }, on);
    await classifier.noteTabUpdated(a.id, { status: 'complete' }, { ...a, url: next }, on);
    assert.deepEqual(attached, [a.id, a.id]);

    // Ungroup all: the window's tabs stop being candidates.
    await classifier.noteWindowUngrouped(W);
    assert.deepEqual(await tracker.candidateIds(), []);

    // Opened while Auto-group was off: not a candidate.
    await classifier.noteTabCreated({ ...d, status: 'loading' }, { autoGroup: false });
    await classifier.noteTabUpdated(d.id, { status: 'complete' }, d, { autoGroup: false });
    await sleep(60);
    assert.equal(attached.length, 2);

    // Turning Auto-group off forgets new tabs; closing a tab forgets it.
    await classifier.noteTabCreated({ ...d, id: 20699, status: 'loading' }, on);
    await classifier.noteTabCreated({ ...d, id: 20698, status: 'loading' }, on);
    await classifier.noteTabRemoved(20698);
    assert.deepEqual(await tracker.candidateIds(), [20699]);
    await classifier.setAutoGroup(false);
    assert.deepEqual(await tracker.candidateIds(), []);
    assert.deepEqual(await tracker.freshIds(), []);
  } finally {
    classifier.pause();
  }
});

test('an address the page rewrites itself is not a new page', async () => {
  const W = 223;
  const maps = {
    id: 22300, windowId: W, index: 0, pinned: false, incognito: false, status: 'complete', groupId: -1,
    title: 'Google Maps', url: 'https://www.google.com/maps/@51.50,-0.12,15z'
  };
  const other = { ...makeTopicTabs(W, 22301, { travel: 1 })[0], index: 1 };
  installBrowser([maps, other], { sync: { provider: 'openai', openaiApiKey: 'test-only', autoGroupNewTabs: true } });
  const cloud = installCloudFetch();
  const tracker = createNewTabTracker();
  const cloudQueue = createBackgroundClassifier({ tracker });
  const on = { autoGroup: true };
  try {
    // An old map tab the user took out of a group, panned eight times.
    await cloudQueue.noteTabUpdated(maps.id, { groupId: -1 }, maps, on);
    for (let i = 1; i <= 8; i++) {
      maps.url = `https://www.google.com/maps/@51.${50 + i},-0.12,15z`;
      // Chrome may or may not report the status with a same-document change.
      const changeInfo = i % 2 ? { url: maps.url } : { status: 'complete', url: maps.url };
      await cloudQueue.noteTabUpdated(maps.id, changeInfo, { ...maps }, on);
      await sleep(40);
    }
    await sleep(100);
    assert.deepEqual(await tracker.candidateIds(), [], 'a taken-out tab stays out');
    assert.deepEqual(await tracker.freshIds(), [], 'an old tab does not become new');
    assert.equal(cloud.requests.length, 0);
  } finally {
    cloudQueue.pause();
    cloud.restore();
  }
});

test('the new-tab tracker survives a service-worker restart through session storage', async () => {
  const store = {};
  const first = createNewTabTracker({ area: () => makeArea(store) });
  await first.markNew(1);
  await first.markNew(2, { grouped: true });
  await first.markTakenOut([[3, 'key-3']]);
  await first.flushed();

  const second = createNewTabTracker({ area: () => makeArea(store) });
  assert.deepEqual(await second.candidateIds(), [1]);
  assert.deepEqual((await second.freshIds()).sort(), [1, 2]);
  assert.equal(await second.outKey(3), 'key-3');
});

test('after Ungroup all, opening the popup regroups nothing and a removed tab stays out', async () => {
  const W = 207;
  const tabs = makeTopicTabs(W, 20700, { food: 5, travel: 5, dev: 5 });
  const { calls } = installBrowser(tabs, {
    sync: { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true },
    chromeGroups: [{ id: 71, windowId: W, title: 'Food & Recipes' }],
    liveGroups: true
  });
  const classifier = createBackgroundClassifier();
  const on = { autoGroup: true };
  try {
    // Every tab is ungrouped, as Ungroup all leaves them.
    assert.deepEqual(calls.group, []);

    // The food tabs are grouped again; the user takes one out.
    const food = tabs.filter(tab => keyForTitle(tab.title) === 'food');
    for (const tab of food) tab.groupId = 71;
    const removed = food[0];
    removed.groupId = -1;
    await classifier.noteTabUpdated(removed.id, { groupId: -1 }, removed, on);

    // A new food tab loads: it joins the food group, the removed tab does not.
    const fresh = { ...makeTopicTabs(W, 20790, { food: 1 })[0], index: tabs.length, title: 'Easy ramen recipe with miso', status: 'loading' };
    tabs.push(fresh);
    await classifier.noteTabCreated(fresh, on);
    fresh.status = 'complete';
    await classifier.noteTabUpdated(fresh.id, { status: 'complete' }, fresh, on);
    assert.ok(await waitFor(() => calls.group.length > 0, 2000));
    await sleep(50);
    assert.deepEqual(calls.group, [{ groupId: 71, tabIds: [fresh.id] }]);
    assert.equal(removed.groupId, -1);
  } finally {
    classifier.pause();
  }
});

test('nested pauses hold Auto-group until the last resume, and a settings change keeps the hold', async () => {
  const W = 219;
  const tabs = makeTopicTabs(W, 21900, { food: 2 });
  installBrowser(tabs);
  const { classifier, tracker, attached } = recordingClassifier();
  const on = { autoGroup: true };
  const [tab] = tabs;
  const load = () => classifier.noteTabUpdated(tab.id, { status: 'complete' }, tab, on);
  try {
    await tracker.markNew(tab.id);
    classifier.pause();
    classifier.pause();
    await load();
    classifier.resume();
    await load();
    assert.deepEqual(attached, [], 'still paused');
    classifier.resume();
    assert.ok(await waitFor(() => attached.length > 0), 'the skipped load is tried without a second event');
    assert.deepEqual(attached, [tab.id]);

    // A settings change retires old admissions and leaves a cleanup hold in force.
    classifier.pause();
    classifier.invalidate();
    await classifier.whenIdle();
    await tracker.markNew(tab.id);
    await load();
    assert.deepEqual(attached, [tab.id], 'an existing cleanup hold remains in force');
    classifier.resume();
    assert.ok(await waitFor(() => attached.length > 1));
    assert.deepEqual(attached, [tab.id, tab.id]);
  } finally {
    classifier.pause();
  }
});

test('an attach that was overtaken or refused gets one more try without a new event, and a taken-out tab none', async () => {
  const W = 220;
  const tabs = makeTopicTabs(W, 22000, { food: 4 });
  installBrowser(tabs);
  const [retitled, refused, busy, ungrouped] = tabs;
  const on = { autoGroup: true };
  const tries = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const { classifier, tracker } = recordingClassifier({
    retryMs: 20,
    attach: async id => {
      tries.push(id);
      const count = tries.filter(item => item === id).length;
      if (id === refused.id) throw new Error('Tabs cannot be edited right now');
      if (id === busy.id && count === 1) await held;
      return count === 1 ? { placed: false, reason: 'moved' } : { placed: true };
    }
  });
  const triesOf = tab => tries.filter(id => id === tab.id).length;
  const load = tab => classifier.noteTabUpdated(tab.id, { status: 'complete' }, { ...tab }, on);
  try {
    for (const tab of tabs) await tracker.markNew(tab.id);
    await load(retitled);
    await load(refused);
    // A title that arrives while the attempt runs is refused as an event.
    const running = load(busy);
    assert.ok(await waitFor(() => triesOf(busy) === 1));
    await classifier.noteTabUpdated(busy.id, { title: 'Kitchen notes' }, { ...busy, title: 'Kitchen notes' }, on);
    release();
    await running;
    assert.ok(await waitFor(() => [retitled, refused, busy].every(tab => triesOf(tab) === 2)));

    // Skipped during an Ungroup: its tabs stay out after the pause.
    classifier.pause();
    await load(ungrouped);
    await classifier.noteWindowUngrouped(W);
    classifier.resume();
    await sleep(100);
    assert.equal(triesOf(ungrouped), 0);
    assert.deepEqual([retitled, refused, busy].map(triesOf), [2, 2, 2], 'one more try, not a loop');
  } finally {
    classifier.pause();
  }
});

test('a second try cut short by a pause is tried again, even when it settles after the pause has ended', async () => {
  const W = 224;
  const [tab] = makeTopicTabs(W, 22400, { food: 1 });
  installBrowser([tab]);
  let tries = 0;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const { classifier, tracker } = recordingClassifier({
    retryMs: 20,
    attach: async (id, { signal }) => {
      const count = ++tries;
      if (count === 1) return { placed: false, reason: 'moved' };
      if (count > 2) return { placed: true };
      await held;
      return { placed: false, reason: signal.aborted ? 'cancelled' : 'no_match' };
    }
  });
  try {
    await tracker.markNew(tab.id);
    await classifier.noteTabUpdated(tab.id, { status: 'complete' }, { ...tab }, { autoGroup: true });
    assert.ok(await waitFor(() => tries === 2), 'the second try runs');

    // A cleanup that stopped waiting for the attach: it ends while the try is still out.
    classifier.pause();
    classifier.resume();
    await sleep(60);
    assert.equal(tries, 2, 'nothing starts while the try is still out');
    release();
    assert.ok(await waitFor(() => tries === 3), 'the cancelled try is made up for');
    await classifier.whenIdle();
    assert.deepEqual(await tracker.candidateIds(), [], 'the tab is placed');
    await sleep(60);
    assert.equal(tries, 3, 'and not tried again');
  } finally {
    classifier.pause();
  }
});

test('an event refused during a tab\'s own attach still gets its try when another tab\'s retry comes first', async () => {
  const W = 225;
  const tabs = makeTopicTabs(W, 22500, { food: 2 });
  installBrowser(tabs);
  const [slow, other] = tabs;
  const on = { autoGroup: true };
  const tries = [];
  const triesOf = tab => tries.filter(id => id === tab.id).length;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const { classifier, tracker } = recordingClassifier({
    retryMs: 20,
    attach: async id => {
      tries.push(id);
      if (id === other.id) return { placed: false, reason: triesOf(other) === 1 ? 'moved' : 'no_match' };
      if (triesOf(slow) > 1) return { placed: true };
      await held;
      return { placed: false, reason: 'no_match' };
    }
  });
  try {
    await tracker.markNew(slow.id);
    await tracker.markNew(other.id);
    const running = classifier.noteTabUpdated(slow.id, { status: 'complete' }, { ...slow }, on);
    assert.ok(await waitFor(() => triesOf(slow) === 1));
    // A new title arrives while the attempt still decides on the old one.
    await classifier.noteTabUpdated(slow.id, { title: 'Kitchen notes' }, { ...slow, title: 'Kitchen notes' }, on);
    await classifier.noteTabUpdated(other.id, { status: 'complete' }, { ...other }, on);
    assert.ok(await waitFor(() => triesOf(other) === 2), 'the other tab is retried while the first attempt is out');
    assert.equal(triesOf(slow), 1, 'no second attempt beside the running one');
    release();
    await running;
    assert.ok(await waitFor(() => triesOf(slow) === 2), 'the refused event is made up for');
    await classifier.whenIdle();
    await sleep(60);
    assert.deepEqual([slow, other].map(triesOf), [2, 2], 'one more try each, not a loop');
  } finally {
    classifier.pause();
  }
});

/**
 * A window with a Coding group of three React tabs and one new React tab
 * whose attach stops at its first tabGroups.query until released. `during`
 * runs while it waits. Returns the tabs.group calls made.
 */
async function attachInFlight(W, during, { gateAt = 1 } = {}) {
  const tabs = makeTopicTabs(W, W * 100, { dev: 4 });
  tabs.slice(0, 3).forEach(item => { item.groupId = 81; });
  const fresh = tabs[3];
  const sync = { autoGroupNewTabs: true, groupingStrategy: 'task' };
  const browser = installBrowser(tabs, { sync, chromeGroups: [{ id: 81, windowId: W, title: 'Coding' }] });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let reached;
  const atGate = new Promise(resolve => { reached = resolve; });
  const query = chrome.tabGroups.query;
  let calls = 0;
  chrome.tabGroups.query = async details => {
    if (++calls < gateAt) return query(details);
    chrome.tabGroups.query = query;
    reached();
    await gate;
    return query(details);
  };
  const { classifier, tracker } = recordingClassifier({ attach: attachNewTab });
  try {
    await tracker.markNew(fresh.id);
    const event = classifier.noteTabUpdated(fresh.id, { status: 'complete' }, { ...fresh }, { autoGroup: true });
    await atGate;
    await during({ classifier, tabs, fresh, sync, browser });
    release();
    await event;
    await classifier.whenIdle();
    await sleep(20);
  } finally {
    classifier.pause();
  }
  return browser.calls.group;
}

test('a cleanup pause or a settings change cancels an Auto-group attach in flight, and whenIdle waits for it', async () => {
  assert.deepEqual(await attachInFlight(240, async () => {}), [{ groupId: 81, tabIds: [24003] }], 'control: an undisturbed attach groups');

  let idle = false;
  const paused = await attachInFlight(241, async ({ classifier }) => {
    classifier.pause();
    classifier.whenIdle().then(() => { idle = true; });
    await sleep(20);
    assert.equal(idle, false, 'whenIdle waits for the attach in flight');
  });
  assert.equal(idle, true);
  assert.deepEqual(paused, [], 'nothing grouped after a cleanup pause');

  const off = await attachInFlight(242, async ({ classifier, sync }) => {
    sync.autoGroupNewTabs = false;
    classifier.invalidate();
  });
  assert.deepEqual(off, [], 'nothing grouped once Auto-group is turned off');

  const offOnly = await attachInFlight(243, async ({ sync }) => { sync.autoGroupNewTabs = false; });
  assert.deepEqual(offOnly, [], 'the setting is re-read before the move');
});

test('an Auto-group attach in flight rechecks the live tab and target group before it moves the tab', async () => {
  const cases = {
    'grouped and dragged out by hand': async ({ classifier, fresh }) => {
      fresh.groupId = 77;
      await classifier.noteTabUpdated(fresh.id, { groupId: 77 }, { ...fresh }, { autoGroup: true });
      fresh.groupId = -1;
      await classifier.noteTabUpdated(fresh.id, { groupId: -1 }, { ...fresh }, { autoGroup: true });
    },
    'navigated to another page': async ({ fresh }) => {
      Object.assign(fresh, { url: 'https://www.elsewhere.com/sourdough', title: 'Sourdough starter' });
    },
    'retitled': async ({ fresh }) => { fresh.title = 'Sourdough starter'; },
    'target group closed': async ({ tabs, browser }) => {
      browser.groups.splice(0, 1);
      tabs.slice(0, 3).forEach(item => { item.groupId = -1; });
    },
    'moved to another window': async ({ fresh }) => { fresh.windowId += 1000; },
    'pinned': async ({ fresh }) => { fresh.pinned = true; },
    'closed': async ({ tabs, fresh }) => { tabs.splice(tabs.indexOf(fresh), 1); }
  };
  let W = 244;
  for (const [label, during] of Object.entries(cases)) {
    assert.deepEqual(await attachInFlight(W++, during), [], label);
  }
});

test('a target group that changes while Auto-group decides is judged again, and a tab that still fits joins it', async () => {
  // At the first query of the groups nothing is decided yet; at the second the target is.
  assert.deepEqual(await attachInFlight(183, async ({ browser }) => { browser.groups[0].title = 'Review Later'; }, { gateAt: 2 }), [], 'renamed to Review Later');
  assert.deepEqual(await attachInFlight(184, async ({ tabs }) => {
    // Its pages are now a rule's or Socials': no group for this tab.
    tabs.slice(0, 2).forEach((item, i) => Object.assign(item, { url: `https://x.com/home/${i}`, title: 'Home / X' }));
  }, { gateAt: 2 }), [], 'mostly Socials');
  assert.deepEqual(await attachInFlight(185, async ({ tabs, browser }) => {
    browser.groups[0].windowId += 1000;
    tabs.slice(0, 3).forEach(item => { item.windowId += 1000; });
  }, { gateAt: 2 }), [], 'moved to another window');
});

test('an attach refused because its group changed is tried once more, and joins the group if it still fits', async () => {
  const W = 186;
  const tabs = makeTopicTabs(W, W * 100, { dev: 4 });
  tabs.slice(0, 3).forEach(item => { item.groupId = 81; });
  const fresh = tabs[3];
  const browser = installBrowser(tabs, { sync: { autoGroupNewTabs: true, groupingStrategy: 'task' }, chromeGroups: [{ id: 81, windowId: W, title: 'Coding' }] });
  const results = [];
  const { classifier, tracker } = recordingClassifier({ retryMs: 10, attach: async (id, options) => {
    if (results.length === 0) {
      const { query } = chrome.tabGroups;
      let reads = 0;
      chrome.tabGroups.query = async details => {
        // A page of the group moves on once the decision is made.
        if (++reads === 2) tabs[0].url = 'https://www.dev-site-0.com/next';
        return query(details);
      };
    }
    const result = await attachNewTab(id, options);
    results.push(result.reason ?? 'placed');
    return result;
  } });
  await tracker.markNew(fresh.id, { windowId: W });
  await classifier.noteTabUpdated(fresh.id, { status: 'complete' }, { ...fresh }, { autoGroup: true });
  assert.ok(await waitFor(() => results.length === 2));
  await sleep(40);
  assert.deepEqual(results, ['moved', 'placed']);
  assert.deepEqual(browser.calls.group, [{ groupId: 81, tabIds: [fresh.id] }]);
});

test('new tabs that load together all join their group, also while a title in it keeps changing', async () => {
  const W = 191;
  const tabs = makeTopicTabs(W, W * 100, { dev: 9 });
  tabs.slice(0, 3).forEach(item => { item.groupId = 81; });
  const fresh = tabs.slice(3);
  const browser = installBrowser(tabs, { sync: { autoGroupNewTabs: true, groupingStrategy: 'task' }, chromeGroups: [{ id: 81, windowId: W, title: 'Coding' }] });
  const { query } = chrome.tabGroups;
  const { title } = tabs[0];
  let reads = 0;
  chrome.tabGroups.query = async details => {
    tabs[0].title = `(${++reads}) ${title}`;
    await sleep(1);
    return query(details);
  };
  const { classifier, tracker } = recordingClassifier({ attach: attachNewTab, retryMs: 10_000 });
  try {
    for (const item of fresh) await tracker.markNew(item.id, { windowId: W });
    await Promise.all(fresh.map(item => classifier.noteTabUpdated(item.id, { status: 'complete' }, { ...item }, { autoGroup: true })));
    assert.deepEqual(browser.calls.group.map(call => call.tabIds[0]).sort(), fresh.map(item => item.id), 'at the first try');
    assert.ok(browser.calls.group.every(call => call.groupId === 81));
  } finally {
    classifier.pause();
  }
});

/** One new tab whose first load is being recorded; `during` runs while the write to session storage is held. */
async function whileFirstLoadIsRecorded(during) {
  const W = 187;
  const page = { ...makeTopicTabs(W, W * 100, { dev: 1 })[0], groupId: -1 };
  const store = {};
  const area = makeArea(store);
  let held = null;
  let reached;
  const writing = new Promise(resolve => { reached = resolve; });
  const tracker = createNewTabTracker({ area: () => ({ ...area, async set(values) { if (held) { reached(); await held; } return area.set(values); } }) });
  const tabs = [page];
  installBrowser(tabs, { sync: { autoGroupNewTabs: true, groupingStrategy: 'task' } });
  const attached = [];
  const classifier = createBackgroundClassifier({
    tracker, retryMs: 10, attach: async (id, { windowId }) => { attached.push([id, windowId]); return { placed: false, reason: 'no_match' }; }
  });
  await tracker.markNew(page.id, { windowId: W });
  let release;
  held = new Promise(resolve => { release = resolve; });
  const event = classifier.noteTabUpdated(page.id, { status: 'complete' }, { ...page }, { autoGroup: true });
  await writing;
  const others = during({ classifier, page });
  await sleep(10);
  release();
  await Promise.all([event, others]);
  await sleep(40);
  return attached.map(([id, windowId]) => [id - page.id, windowId - W]);
}

test('a tab placed, taken out, sent on or under new settings while its first load is recorded is not attached', async () => {
  const on = { autoGroup: true };
  assert.deepEqual(await whileFirstLoadIsRecorded(() => {}), [[0, 0]], 'control: attached once, in its own window');
  assert.deepEqual(await whileFirstLoadIsRecorded(async ({ classifier, page }) => {
    await classifier.noteTabUpdated(page.id, { groupId: 7 }, { ...page, groupId: 7 }, on);
    await classifier.noteTabUpdated(page.id, { groupId: -1 }, { ...page }, on);
  }), [], 'taken out of a group');
  assert.deepEqual(await whileFirstLoadIsRecorded(({ classifier, page }) => {
    const url = 'https://www.elsewhere.example/next';
    return classifier.noteTabUpdated(page.id, { url, status: 'loading' }, { ...page, url, status: 'loading' }, on);
  }), [], 'another page is loading');
  assert.deepEqual(await whileFirstLoadIsRecorded(({ classifier }) => classifier.clear()), [], 'the settings changed');
});

test('a tab moved to another window before Auto-group reads it joins no group there', async () => {
  const [W, OTHER] = [188, 189];
  const tabs = makeTopicTabs(W, W * 100, { dev: 1 });
  const there = makeTopicTabs(OTHER, OTHER * 100, { dev: 3 });
  there.forEach(item => { item.groupId = 82; });
  tabs.push(...there);
  const browser = installBrowser(tabs, { sync: { autoGroupNewTabs: true, groupingStrategy: 'task' }, chromeGroups: [{ id: 82, windowId: OTHER, title: 'Coding' }] });
  const { get } = chrome.storage.sync;
  let moved = false;
  chrome.storage.sync.get = async keys => {
    // The settings are read before the tab.
    if (!moved) { moved = true; tabs[0].windowId = OTHER; }
    return get(keys);
  };
  const { classifier, tracker } = recordingClassifier({ attach: attachNewTab });
  await tracker.markNew(tabs[0].id, { windowId: W });
  await classifier.noteTabUpdated(tabs[0].id, { status: 'complete' }, { ...tabs[0] }, { autoGroup: true });
  assert.equal(moved, true);
  assert.deepEqual(browser.calls.group, []);
});

test('one change of settings retires the noted new tabs once', async () => {
  const W = 190;
  const tabs = makeTopicTabs(W, W * 100, { dev: 1 });
  const { session, sync } = installBrowser(tabs, { sync: { provider: 'openai', groupingStrategy: 'task', autoGroupNewTabs: true, setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  await import('../background.js?retire-once');
  await listeners.tabCreated({ ...tabs[0] });
  assert.deepEqual(session.foldnex_new_tabs_v1.fresh, [tabs[0].id]);
  const writes = [];
  const { set } = chrome.storage.session;
  chrome.storage.session.set = async values => {
    if ('foldnex_new_tabs_v1' in values) writes.push(structuredClone(values.foldnex_new_tabs_v1.fresh));
    return set(values);
  };
  sync.provider = 'offline';
  listeners.storageChanged({ provider: { oldValue: 'openai', newValue: 'offline' }, openaiModel: { newValue: 'gpt-6' } }, 'sync');
  await sleep(50);
  assert.deepEqual(writes, [[]]);
  sync.groupingStrategy = 'site';
});

test('a retitle or navigation delivered while Auto-group queries its target group stops the move', async () => {
  assert.deepEqual(await attachInFlight(180, async () => {}, { gateAt: 2 }), [{ groupId: 81, tabIds: [18003] }], 'control');
  assert.deepEqual(await attachInFlight(181, async ({ fresh }) => { fresh.title = 'Sourdough starter'; }, { gateAt: 2 }), [], 'retitled');
  assert.deepEqual(await attachInFlight(182, async ({ fresh }) => {
    Object.assign(fresh, { url: 'https://www.elsewhere.com/sourdough', title: 'Sourdough starter' });
  }, { gateAt: 2 }), [], 'navigated');
});

test('Auto-group knows a Socials, rules or Review Later group by its members and stored plan, never by its title', async () => {
  const W = 260;
  const page = (id, title, url, groupId = -1) => ({
    id, windowId: W, index: id - 26000, active: false, pinned: false, incognito: false, status: 'complete', groupId, title, url
  });
  const tabs = [
    // The real Socials group, renamed by the user.
    page(26000, 'Kyoto hotel tips | Facebook', 'https://www.facebook.com/groups/kyoto', 61),
    page(26001, 'Kyoto hotel reviews | Facebook', 'https://www.facebook.com/groups/ryokan', 61),
    // A hand-made group that carries the name Socials, with no social member.
    page(26002, 'Garden shed plans', 'https://www.sheds.com/plans', 62),
    page(26003, 'Garden shed roofing', 'https://www.sheds.com/roof', 62),
    // Review Later, renamed by the user; the stored plan knows its members.
    page(26004, 'Sourdough starter hydration', 'https://www.bread.com/a', 63),
    page(26005, 'Sourdough starter feeding', 'https://www.bread.com/b', 63)
  ];
  const browser = installBrowser(tabs, {
    sync: { autoGroupNewTabs: true, groupingStrategy: 'task' },
    chromeGroups: [
      { id: 61, windowId: W, title: 'My Feeds' },
      { id: 62, windowId: W, title: 'Socials' },
      { id: 63, windowId: W, title: 'My Reading Queue' }
    ]
  });
  await WindowPlanStore.put(W, { groups: [{ name: 'Review Later', kind: 'review', tabIds: [26004, 26005] }] });
  const attachLoose = async (id, title, url) => {
    tabs.push(page(id, title, url));
    return (await attachNewTab(id)).groupId ?? null;
  };

  assert.equal(await attachLoose(26010, 'Kyoto hotel deals', 'https://www.travel.com/kyoto'), null,
    'an ordinary tab never joins the renamed Socials group');
  assert.equal(await attachLoose(26011, 'Garden shed tour | Facebook', 'https://www.facebook.com/watch/shed'), 61,
    'a social tab joins the group of social tabs, never a hand-made group that is only called Socials');
  assert.equal(await attachLoose(26012, 'Kyoto hotel offers | Facebook', 'https://www.facebook.com/groups/offers'), 61,
    'a social tab joins the group its social members are in, whatever its name');
  assert.equal(await attachLoose(26013, 'Garden shed foundations', 'https://www.sheds.com/base'), 62,
    'the hand-made group called Socials is an ordinary group');
  assert.equal(await attachLoose(26014, 'Sourdough starter rye', 'https://www.bread.com/c'), null,
    'a renamed Review Later receives no lexical attach');

  // Mixed: a social tab and an ordinary tab together in one hand-made group.
  tabs.push(page(26006, 'Chess openings | Facebook', 'https://www.facebook.com/groups/chess', 64),
    page(26007, 'Chess openings repertoire', 'https://www.chess.com/openings', 64));
  browser.groups.push({ id: 64, windowId: W, title: 'Chess' });
  assert.equal(await attachLoose(26015, 'Chess openings for black', 'https://www.chess.com/black'), null,
    'an even split: closed to ordinary tabs');
  assert.equal(await attachLoose(26016, 'Chess club | Facebook', 'https://www.facebook.com/groups/club'), 61,
    'the group that is mostly social and holds most social tabs, not the evenly split one');
  assert.deepEqual(browser.calls.group, [{ groupId: 61, tabIds: [26011] }, { groupId: 61, tabIds: [26012] }, { groupId: 62, tabIds: [26013] }, { groupId: 61, tabIds: [26016] }]);
});

test('retiring configuration admissions preserves explicit ungroup choices and accepts later fresh pages', async () => {
  installBrowser([]);
  const tracker = createNewTabTracker();
  await tracker.markNew(23801);
  await tracker.markTakenOut([[23801, 'synthetic-page-key']]);
  await tracker.markNew(23802);
  await tracker.retireAdmissions();
  assert.deepEqual(await tracker.freshIds(), []);
  assert.deepEqual(await tracker.candidateIds(), []);
  assert.equal(await tracker.outKey(23801), 'synthetic-page-key');
  await tracker.markNew(23803);
  assert.deepEqual(await tracker.freshIds(), [23803]);
  assert.deepEqual(await tracker.candidateIds(), [23803]);
  await tracker.markNew(23804, { isCurrent: () => false });
  assert.deepEqual(await tracker.freshIds(), [23803], 'delayed stale admissions are rejected inside the tracker');
});

test('the first worker run of a browser session marks the session as started', async () => {
  const W = 221;
  const tabs = makeTopicTabs(W, 22100, { food: 2 });
  const { session } = installBrowser(tabs, { sync: { provider: 'openai', openaiApiKey: 'test-only', autoGroupNewTabs: true } });
  const listeners = installWorkerEvents();
  const cloud = installCloudFetch();
  try {
    await import('../background.js?first-run-of-session');
    // A restored tab's events reach the worker before onStartup does.
    const restored = { ...makeTopicTabs(W, 22190, { dev: 1 })[0], index: tabs.length };
    tabs.push(restored);
    await listeners.tabCreated({ ...restored, status: 'loading' });
    await listeners.tabUpdated(restored.id, { status: 'complete' }, restored);
    await listeners.startup();
    assert.equal(session.foldnex_session_started_v1, true);
    assert.equal(cloud.requests.length, 0);
  } finally {
    cloud.restore();
  }
});

const QUIET_ENGINES = [
  ['a profile still saved on Gemini Nano', { provider: 'gemini_nano', setupChoice: 'nano', backgroundPrep: true }, true],
  ['Offline smart mode', { provider: 'offline', setupChoice: 'offline', backgroundPrep: true }, true],
  ['Ollama on this device', { provider: 'ollama', setupChoice: 'offline', backgroundPrep: true }, false],
  ['a cloud engine with a key', { provider: 'openai', openaiApiKey: 'test-only', setupChoice: 'cloud', backgroundPrep: true }, false]
];

for (const [label, saved, click] of QUIET_ENGINES) {
  test(`the worker sends and prepares nothing in the background on ${label}`, async () => {
    const W = 226;
    const time = controlTimers();
    const tabs = makeTopicTabs(W, 22600, { food: 3, travel: 3 });
    const { sync, session, local } = installBrowser(tabs, { sync: { groupingStrategy: 'task', autoGroupNewTabs: true, ...saved } });
    session.foldnex_session_started_v1 = true;
    const listeners = installWorkerEvents();
    const original = globalThis.fetch;
    const fetches = [];
    globalThis.fetch = async url => {
      fetches.push(String(url));
      throw new Error('No request may be sent');
    };
    let promptApi = 0;
    Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, get() { promptApi++; return {}; } });
    const message = body => sendMessage(listeners, body);
    try {
      await import(`../background.js?quiet-${saved.provider}`);
      await listeners.installed({ reason: 'update' });
      await listeners.startup();
      const opened = { ...makeTopicTabs(W, 22680, { travel: 1 })[0], index: tabs.length };
      tabs.push(opened);
      await listeners.tabCreated(opened);
      await listeners.tabUpdated(opened.id, { status: 'complete' }, opened);
      await listeners.tabUpdated(tabs[0].id, { title: 'Ramen recipe, updated' }, { ...tabs[0], title: 'Ramen recipe, updated' });
      // An older popup's preparation request finds no handler and starts nothing.
      assert.equal(listeners.message({ type: 'PREPARE_GROUPING', windowId: W }, {}, () => {}), undefined);
      listeners.storageChanged({ backgroundPrep: { oldValue: false, newValue: true }, autoGroupNewTabs: { oldValue: false, newValue: true } }, 'sync');
      if (click) {
        const result = await message({ type: 'TRIGGER_GROUPING', windowId: W });
        assert.equal(result.success, true);
        assert.equal(result.result.source, 'offline');
        assert.equal(Object.hasOwn(result.result, 'provisionalTabs'), false);
        assert.equal(Object.hasOwn(result.result, 'provisionalInBackground'), false);
      }
      await time.advance(5000);
      assert.deepEqual(fetches, []);
      assert.equal(promptApi, 0);
      assert.equal(Object.keys(local).some(key => /label/i.test(key)), false, 'no label is stored');
    } finally {
      time.restore();
      globalThis.fetch = original;
      delete globalThis.LanguageModel;
      // The worker's pending work must not reach later tests.
      sync.groupingStrategy = 'site';
    }
  });
}
