import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache, PlanMemory, PlanOfferStore, readResetEpoch, tabSetSignature, WindowPlanStore } from '../src/cache-engine.js';
import {
  buildLockedGroups, executeTabGrouping, getGroupableTabs, getRunScope, loadGroupingSettings, lockedPartitionKey
} from '../src/grouper.js';
import { markProgrammaticGroupUpdate } from '../src/group-state.js';
import {
  attachNewTab,
  createBackgroundClassifier,
  createNewTabTracker,
  isLocalOllama
} from '../src/background-classifier.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs = 3000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await check()) return true;
    await sleep(10);
  }
  return false;
}

function makeArea(store) {
  return {
    async get(keys) {
      if (keys === undefined || keys === null) return { ...store };
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter(key => key in store).map(key => [key, store[key]]));
    },
    async set(values) {
      Object.assign(store, values);
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }
  };
}

/** Deterministic category per title, standing in for a model. */
function keyForTitle(title) {
  const text = String(title).toLowerCase();
  if (/recipe|ramen|kitchen/.test(text)) return 'food';
  if (/flight|hotel|trip/.test(text)) return 'travel';
  if (/react|rust|issue|pull request/.test(text)) return 'dev';
  return 'learn';
}

const TOPIC_TITLES = {
  food: 'Easy ramen recipe',
  travel: 'Cheap flights to Tokyo',
  dev: 'React hooks reference'
};

function makeTopicTabs(windowId, startId, counts) {
  const tabs = [];
  for (const [topic, count] of Object.entries(counts)) {
    for (let i = 0; i < count; i++) {
      const index = tabs.length;
      tabs.push({
        id: startId + index,
        windowId,
        index,
        active: index === 0,
        pinned: false,
        incognito: false,
        status: 'complete',
        groupId: -1,
        title: `${TOPIC_TITLES[topic]} ${i}`,
        url: `https://www.${topic}-site-${startId + index}.com/page/${i}`
      });
    }
  }
  return tabs;
}

/**
 * Chrome for the tabs given: storage areas, tabs filtered by window and
 * group, and tab groups. With `liveGroups`, titled groups exist while they
 * have members, as in Chrome.
 */
function installBrowser(tabs, { sync = {}, chromeGroups = [], liveGroups = false } = {}) {
  const local = {};
  const session = {};
  const calls = { group: [], update: [] };
  let nextGroupId = 3000;
  const groups = chromeGroups.map(group => ({ ...group }));
  globalThis.chrome = {
    storage: {
      local: makeArea(local),
      session: makeArea(session),
      sync: makeArea(sync)
    },
    tabs: {
      async query(query = {}) {
        return tabs
          .filter(tab => query.windowId === undefined || tab.windowId === query.windowId)
          .filter(tab => query.groupId === undefined || tab.groupId === query.groupId)
          .map(tab => ({ ...tab }));
      },
      async get(id) {
        const tab = tabs.find(item => item.id === id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return { ...tab };
      },
      async group(details) {
        calls.group.push(JSON.parse(JSON.stringify(details)));
        const groupId = details.groupId ?? nextGroupId++;
        for (const id of details.tabIds) {
          const tab = tabs.find(item => item.id === id);
          if (tab) tab.groupId = groupId;
        }
        return groupId;
      },
      async ungroup(ids) {
        for (const id of [].concat(ids)) {
          const tab = tabs.find(item => item.id === id);
          if (tab) tab.groupId = -1;
        }
      },
      async remove() {}
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      async query(query = {}) {
        return groups
          .filter(group => query.windowId === undefined || group.windowId === query.windowId)
          .filter(group => !liveGroups || tabs.some(tab => tab.groupId === group.id))
          .map(group => ({ ...group }));
      },
      async update(id, details) {
        calls.update.push({ id, ...details });
        const group = groups.find(item => item.id === id);
        if (group) Object.assign(group, details);
        else groups.push({ id, windowId: tabs.find(tab => tab.groupId === id)?.windowId, ...details });
      }
    }
  };
  return { local, session, sync, calls, groups };
}

/** An OpenAI-compatible endpoint that labels every row and tracks concurrency. */
function installCloudFetch({ delayMs = 0, failFirst = false } = {}) {
  const original = globalThis.fetch;
  const requests = [];
  let inFlight = 0;
  let peak = 0;
  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    const content = payload.messages.at(-1).content;
    const rows = content.includes('{"tabs":')
      ? JSON.parse(content.slice(content.lastIndexOf('{"tabs":'))).tabs
      : [];
    requests.push({ url, rows, signal: options.signal });
    if (failFirst && requests.length === 1) return { ok: false, status: 503, async text() { return 'temporarily unavailable'; } };
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      if (delayMs > 0) await sleep(delayMs);
    } finally {
      inFlight--;
    }
    const answer = Object.fromEntries(rows.map(([id, title]) => [String(id), keyForTitle(title)]));
    return {
      ok: true,
      async json() {
        return { model: payload.model, choices: [{ message: { content: JSON.stringify(answer) } }], usage: null };
      }
    };
  };
  return {
    requests,
    peak: () => peak,
    titles: () => requests.flatMap(request => request.rows.map(row => row[1])),
    restore() { globalThis.fetch = original; }
  };
}

/* ------------------------------------------------------------------------ */
/* Auto-group candidates                                                    */
/* ------------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------------ */
/* Ollama on this device                                                    */
/* ------------------------------------------------------------------------ */

test('only Ollama on a loopback address is local', async () => {
  assert.equal(isLocalOllama({ provider: 'ollama' }), true);
  for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1']) {
    assert.equal(isLocalOllama({ provider: 'ollama', ollamaBaseUrl: url }), true, url);
  }
  assert.equal(isLocalOllama({ provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' }), false);
  assert.equal(isLocalOllama({ provider: 'ollama', ollamaBaseUrl: 'http://localhost.example.com/v1' }), false);
  for (const provider of [undefined, 'gemini_nano', 'openai', 'offline']) assert.equal(isLocalOllama({ provider }), false, provider);
});

/* ------------------------------------------------------------------------ */
/* Pause                                                                    */
/* ------------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------------ */
/* Auto-group consent: an attach in flight                                  */
/* ------------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------------ */
/* Cleanup on a strip that already has groups                               */
/* ------------------------------------------------------------------------ */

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
  assert.deepEqual(calls, { group: [], update: [] }, 'groups that are already right are not touched');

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

/* ------------------------------------------------------------------------ */
/* Service worker wiring                                                    */
/* ------------------------------------------------------------------------ */

/** The service worker's event sources on the installed Chrome mock; returns the listeners it registers. */
function installWorkerEvents() {
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  chrome.storage.local.setAccessLevel = async () => {};
  chrome.storage.onChanged = event('storageChanged');
  chrome.action = { onClicked: event('actionClicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setPopup() {} };
  chrome.commands = { onCommand: event('command') };
  chrome.runtime = { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'), openOptionsPage() {} };
  chrome.tabs.onCreated = event('tabCreated');
  chrome.tabs.onUpdated = event('tabUpdated');
  chrome.tabs.onRemoved = event('tabRemoved');
  chrome.tabs.onActivated = event('tabActivated');
  chrome.tabGroups.onCreated = event('groupCreated');
  chrome.tabGroups.onUpdated = event('groupUpdated');
  chrome.tabGroups.onRemoved = event('groupRemoved');
  chrome.windows = {
    onRemoved: event('windowRemoved'),
    async getAll() {
      const tabs = await chrome.tabs.query({});
      return [...new Set(tabs.map(tab => tab.windowId))].map(id => ({ id, type: 'normal', incognito: tabs.some(tab => tab.windowId === id && tab.incognito) }));
    }
  };
  chrome.management = { async getSelf() { return { installType: 'normal' }; } };
  return listeners;
}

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

test('the worker resolves private group members before reading or writing group-title state', async () => {
  const W = 237;
  const group = { id: 237, windowId: W, title: 'Private research', color: 'blue' };
  const tabs = makeTopicTabs(W, 23700, { dev: 2 }).map(tab => ({ ...tab, incognito: true, groupId: group.id }));
  const { local, session } = installBrowser(tabs, { chromeGroups: [group] });
  const listeners = installWorkerEvents();
  await import('../background.js?private-group-event-boundary');
  await listeners.groupUpdated(group);
  await listeners.groupUpdated({ ...group, title: 'Private changed name' });
  assert.deepEqual(Object.keys(session).filter(key => /^foldnex_(expected_group_update|group_title_baseline)_/.test(key)), []);
  assert.ok(!(PlanMemory.STORAGE_KEY in local));
  assert.deepEqual(local[LearningCache.STORAGE_KEY] || [], []);
});

test('a colour picked after naming a group is learned and survives the next cleanup; one on an automatic name is not', async () => {
  const W = 322;
  const tabs = makeTopicTabs(W, 32200, { food: 3 }).map(tab => ({ ...tab, groupId: 71 }));
  const group = { id: 71, windowId: W, title: 'Food & Recipes', color: 'orange' };
  const { session } = installBrowser(tabs, { chromeGroups: [group] });
  const listeners = installWorkerEvents();
  await import('../background.js?colour-after-name');
  assert.ok(await waitFor(() => session.foldnex_group_title_baseline_71 === 'Food & Recipes'));
  const learned = async () => (await PlanMemory.read()).names.map(record => [record.n, record.c]);

  await listeners.groupUpdated({ ...group, color: 'cyan' });
  await listeners.groupUpdated({ ...group, color: 'red' });
  assert.deepEqual(await learned(), [], 'a colour does not turn an automatic name into the user\'s');

  const named = { ...group, title: 'Weeknight Dinners', color: 'red' };
  await listeners.groupUpdated(named);
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'red']]);
  await listeners.groupUpdated({ ...named, color: 'purple' });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'purple']]);

  const result = await executeTabGrouping(W, { provider: 'offline', groupingStrategy: 'task' });
  assert.deepEqual(result.groups.map(item => [item.name, item.color]), [['Weeknight Dinners', 'purple']]);

  // Foldnex's own update is not a choice, and the colour picked after it is.
  await listeners.groupUpdated({ ...named, color: 'purple' });
  await listeners.groupUpdated({ ...named, color: 'green' });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'green']]);

  // Both listeners can run at once: a pick during Foldnex's own update is still the user's.
  await markProgrammaticGroupUpdate(71, named.title, { color: 'blue', shownTitle: named.title });
  await Promise.all([listeners.groupUpdated({ ...named, color: 'yellow' }), listeners.groupUpdated({ ...named, color: 'blue' })]);
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'yellow']]);

  // A new browser session may not know the colour yet: a collapse then teaches nothing, a later pick does.
  delete session.foldnex_group_color_baseline_71;
  await listeners.groupUpdated({ ...named, color: 'pink', collapsed: true });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'yellow']]);
  await listeners.groupUpdated({ ...named, color: 'cyan' });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'cyan']]);
  listeners.groupRemoved({ id: 71 });
  assert.ok(await waitFor(() => !Object.keys(session).some(key => key.endsWith('_71'))), 'a closed group leaves no state');
});

test('an event from just before Foldnex\'s own title change, or after a refused one, is not a rename', async () => {
  const W = 323;
  const tabs = makeTopicTabs(W, 32300, { food: 3 }).map(tab => ({ ...tab, groupId: 72 }));
  const group = { id: 72, windowId: W, title: 'Old automatic name', color: 'orange', collapsed: true };
  const { session } = installBrowser(tabs, { chromeGroups: [group] });
  const listeners = installWorkerEvents();
  await import('../background.js?event-before-own-update');
  assert.ok(await waitFor(() => session.foldnex_group_color_baseline_72 === 'orange'));
  const learned = async () => (await PlanMemory.read()).names.map(record => [record.n, record.c]);
  const mark = () => markProgrammaticGroupUpdate(72, 'Recipes', { color: 'blue', shownTitle: group.title });

  // The active tab joins, so Chrome opens the group before the new title is set.
  await mark();
  await Promise.all([
    listeners.groupUpdated({ ...group, collapsed: false }),
    listeners.groupUpdated({ ...group, collapsed: false, title: 'Recipes', color: 'blue' })
  ]);
  await listeners.groupUpdated({ ...group, title: 'Recipes', color: 'blue' });
  assert.deepEqual(await learned(), []);
  assert.equal(session.foldnex_expected_group_update_72, undefined);
  // The old name typed again is the person's choice.
  await listeners.groupUpdated({ ...group, collapsed: false });
  assert.deepEqual(await learned(), [['Old automatic name', 'orange']]);

  // Chrome refused the title: the group still shows the old one, also when the record has expired.
  const before = await learned();
  await mark();
  await listeners.groupUpdated(group);
  session.foldnex_expected_group_update_72.expiresAt = 0;
  await listeners.groupUpdated({ ...group, collapsed: false });
  assert.deepEqual(await learned(), before);
  assert.equal(session.foldnex_group_title_baseline_72, group.title);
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
    const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
      await sleep(1800);
      assert.deepEqual(fetches, []);
      assert.equal(promptApi, 0);
      assert.equal(Object.keys(local).some(key => /label/i.test(key)), false, 'no label is stored');
    } finally {
      globalThis.fetch = original;
      delete globalThis.LanguageModel;
      // The worker's pending work must not reach later tests.
      sync.groupingStrategy = 'site';
    }
  });
}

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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
  await import('../background.js?no-target-window');
  for (const type of ['TRIGGER_GROUPING', 'UNGROUP_ALL', 'APPLY_PLAN_OFFER']) {
    for (const windowId of [undefined, -2]) {
      assert.deepEqual(await message({ type, windowId }), { success: false, code: 'window-closed' });
    }
  }
  assert.equal(removes, 0);
  assert.equal(ungroups, 0);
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

/* ------------------------------------------------------------------------ */
/* Operation state (getOperationState)                                      */
/* ------------------------------------------------------------------------ */

/** A held OpenAI plan reply: the request is dispatched, then answers when released. */
function installHeldPlanFetch() {
  const original = globalThis.fetch;
  let release = () => {};
  let held = new Promise(resolve => { release = resolve; });
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push(String(url));
    await held;
    const user = JSON.parse(options.body).messages.at(-1).content;
    const rows = JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs;
    const content = JSON.stringify({ folders: [{ name: 'Ramen Nights', ids: rows.slice(0, 3).map(row => row[0]) },
      { name: 'Tokyo Getaway', ids: rows.slice(3).map(row => row[0]) }] });
    return { ok: true, async json() { return { choices: [{ message: { content } }] }; } };
  };
  return {
    requests,
    release: () => release(),
    rearm: () => { held = new Promise(resolve => { release = resolve; }); },
    restore: () => { globalThis.fetch = original; }
  };
}

test('getOperationState shows the phase of a running cleanup; a dispatched request alone names the provider', async () => {
  const W = 301;
  const tabs = makeTopicTabs(W, 30100, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const told = [];
  chrome.runtime.sendMessage = async message => { told.push(message.type); };
  const plan = installHeldPlanFetch();
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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

test('a failed offer lookup is reported as a failure, never as no offer, and a dismissal waits for a running operation', async () => {
  const W = 242;
  const tabs = makeTopicTabs(W, 24200, { food: 3 });
  const { session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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

/* ------------------------------------------------------------------------ */
/* Toolbar badges and titles (#13)                                          */
/* ------------------------------------------------------------------------ */

/** Records the badge, colour and title each tab last received, and every text set in order. */
function recordToolbar() {
  const shown = new Map();
  const texts = [];
  const set = (tabId, field, value) => {
    assert.ok(Number.isInteger(tabId), `${field} is set for a tab, never globally`);
    shown.set(tabId, { ...(shown.get(tabId) || {}), [field]: value });
  };
  chrome.action.setBadgeText = async ({ tabId, text }) => {
    if (tabId === undefined) return; // the worker's one-off clear at start-up
    set(tabId, 'text', text);
    texts.push([tabId, text]);
  };
  chrome.action.setBadgeBackgroundColor = async ({ tabId, color }) => { set(tabId, 'colour', color); };
  chrome.action.setTitle = async ({ tabId, title }) => { set(tabId, 'title', title); };
  return { shown, texts };
}

test('toolbar feedback reaches only the window that did the work, for a direct click, both commands and Apply', async () => {
  const W = 260;
  const OTHER = 261;
  const tabs = [...makeTopicTabs(W, 26000, { food: 3, travel: 3 }), ...makeTopicTabs(OTHER, 26100, { dev: 3 })];
  const { sync, session } = installBrowser(tabs, { sync: { groupingStrategy: 'site', setupChoice: 'offline', provider: 'offline', oneClickIconMode: true } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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

/** Stores an offer that fits the window as it now is. */
async function storeFittingOffer(windowId) {
  const groupable = getGroupableTabs(await chrome.tabs.query({ windowId }));
  await PlanOfferStore.put(windowId, {
    signature: await tabSetSignature(groupable),
    scope: getRunScope(await loadGroupingSettings()).cacheScope,
    locked: lockedPartitionKey((await buildLockedGroups(groupable)).locked),
    membership: groupable.map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1]).sort((a, b) => a[0] - b[0]),
    groups: [{ name: 'Food Plan', color: 'red', tabIds: groupable.slice(0, 3).map(tab => tab.id), kind: 'folder' },
      { name: 'Trip Plan', color: 'blue', tabIds: groupable.slice(3).map(tab => tab.id), kind: 'folder' }]
  }, { epoch: await readResetEpoch() });
}

test('in popup mode the plan cue goes once the offer is kept or applied', async () => {
  const W = 265;
  const tabs = makeTopicTabs(W, 26500, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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

test('WAIT goes when Ungroup or a new cleanup cancels the late request', async () => {
  const W = 266;
  const tabs = makeTopicTabs(W, 26600, { food: 3, travel: 3 });
  const { sync, session } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  const toolbar = recordToolbar();
  chrome.runtime.sendMessage = async () => {};
  const plan = installHeldPlanFetch();
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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

test('a cleanup that fails after closing a duplicate says so to a popup that opens later, without the raw error', async () => {
  const W = 277;
  const tabs = makeTopicTabs(W, 27700, { food: 4 });
  Object.assign(tabs[2], { url: tabs[1].url, title: tabs[1].title });
  const { session } = installBrowser(tabs, { sync: { provider: 'offline', setupChoice: 'offline', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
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

/** A window with one group of food tabs, and what the worker has learned about names. */
async function startNamingWorker(name, W, group, { quiet = false } = {}) {
  const tabs = makeTopicTabs(W, W * 100, { food: 3, travel: 2 }).map((tab, index) => ({ ...tab, groupId: index < 3 ? group.id : -1 }));
  const { session, sync } = installBrowser(tabs, { sync: { provider: 'offline', setupChoice: 'offline', groupingStrategy: 'task' }, chromeGroups: [{ windowId: W, color: 'grey', ...group }] });
  if (!quiet) session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  await import(`../background.js?naming-${name}`);
  await sleep(20);
  const retitle = title => listeners.groupUpdated({ windowId: W, color: 'grey', ...group, title });
  /** One title after another, as the group editor reports them; resolves once the last one is settled. */
  const type = async titles => {
    const events = [];
    for (const title of titles) {
      events.push(retitle(title));
      await sleep(15);
    }
    await Promise.all(events);
  };
  const learned = async () => (await PlanMemory.read()).names.filter(record => record.s === 'user').map(record => record.n);
  return { listeners, session, sync, retitle, type, learned };
}

test('only a name that stands is learned: not the letters on the way, nor what is left of a cleared one', async () => {
  const { retitle, type, learned } = await startNamingWorker('typing', 278, { id: 78, title: 'Side Project' });
  await type(['Side Projec', 'Side Pro', 'Side', 'S', '']);
  assert.deepEqual(await learned(), [], 'a cleared name teaches nothing');

  await type(['W', 'We', 'Weeknight Dinners']);
  assert.deepEqual(await learned(), ['Weeknight Dinners']);

  await type(['Weeknight', 'Weeknight Dinners']);
  assert.deepEqual(await learned(), ['Weeknight Dinners'], 'a name put back changes nothing');

  // Events so close together that they are handled side by side: the last one counts.
  await Promise.all(['Weeknight', 'W', ''].map(title => retitle(title)));
  assert.deepEqual(await learned(), ['Weeknight Dinners']);
});

test('a name typed just before the click is learned before the cleanup starts', async () => {
  const W = 279;
  const { listeners, sync, retitle, learned } = await startNamingWorker('before-click', W, { id: 79, title: 'Food & Recipes' });
  retitle('Weeknight Dinners');
  await sleep(50);
  assert.deepEqual(await learned(), []);
  const answer = await new Promise(resolve => listeners.message({ type: 'TRIGGER_GROUPING', windowId: W }, {}, resolve));
  assert.equal(answer.success, true);
  assert.deepEqual(await learned(), ['Weeknight Dinners']);
  assert.ok(answer.result.groups.some(group => group.name === 'Weeknight Dinners'), 'and this cleanup already uses it');
  sync.groupingStrategy = 'site';
});

test('a half-typed name is not learned when Foldnex removes its group, whenever Chrome reports the removal', async () => {
  for (const [W, reported] of [[285, 'during'], [286, 'after']]) {
    const { listeners, sync, retitle, learned } = await startNamingWorker(`removed-${reported}`, W, { id: W, title: 'Food & Recipes' });
    const group = { id: W, windowId: W, title: 'Wee', color: 'grey' };
    const { ungroup } = chrome.tabs;
    const { query } = chrome.tabGroups;
    let removed = null;
    chrome.tabs.ungroup = async ids => {
      retitle('Wee');
      await sleep(20);
      await ungroup(ids);
      chrome.tabGroups.query = async details => (await query(details)).filter(item => item.id !== W);
      if (reported === 'during') removed = listeners.groupRemoved(group);
      await sleep(20);
    };
    const answer = await new Promise(resolve => listeners.message({ type: 'UNGROUP_ALL', windowId: W }, {}, resolve));
    assert.equal(answer.success, true);
    if (reported === 'after') removed = listeners.groupRemoved(group);
    await removed;
    await sleep(50);
    assert.deepEqual(await learned(), [], reported);
    sync.groupingStrategy = 'site';
  }
});

test('a rename that wakes the worker is learned although the start reads the new title', async () => {
  const W = 280;
  const { session, sync } = await startNamingWorker('first-start', W, { id: 80, title: 'Shopping' });
  assert.equal(session.foldnex_group_title_baseline_80, 'Shopping');
  // The worker stops; the person pastes a name, which starts the next one.
  const [group] = await chrome.tabGroups.query({});
  await chrome.tabGroups.update(80, { title: 'Invoices' });
  const next = installWorkerEvents();
  await import('../background.js?naming-woken');
  await sleep(20);
  await next.groupUpdated({ ...group, title: 'Invoices' });
  assert.deepEqual((await PlanMemory.read()).names.map(record => record.n), ['Invoices']);
  sync.groupingStrategy = 'site';
});

test('the first name of a person\'s own new group is learned in one step; Foldnex\'s and restored ones are not', async () => {
  const own = await startNamingWorker('own-group', 281, { id: 81, title: '' });
  await own.listeners.groupCreated({ id: 81, windowId: 281, title: '', color: 'grey' });
  await sleep(550);
  await own.retitle('Weeknight Dinners');
  assert.deepEqual(await own.learned(), ['Weeknight Dinners']);

  const made = await startNamingWorker('foldnex-group', 282, { id: 82, title: '' });
  await made.listeners.groupCreated({ id: 82, windowId: 282, title: '', color: 'grey' });
  await sleep(550);
  await markProgrammaticGroupUpdate(82, 'Food & Recipes', { color: 'grey' });
  await made.retitle('Food & Recipes');
  await made.retitle('Food & Recipes');
  assert.deepEqual(await made.learned(), []);

  // Chrome titles a group it reopens at once.
  const reopened = await startNamingWorker('reopened-group', 283, { id: 83, title: 'Food & Recipes' });
  delete reopened.session.foldnex_group_title_baseline_83;
  await reopened.listeners.groupCreated({ id: 83, windowId: 283, title: '', color: 'grey' });
  await reopened.retitle('Food & Recipes');
  assert.deepEqual(await reopened.learned(), []);

  // Just after a browser start nothing is noted, however late the title comes.
  const restored = await startNamingWorker('restored-group', 284, { id: 84, title: '' }, { quiet: true });
  await restored.listeners.groupCreated({ id: 84, windowId: 284, title: '', color: 'grey' });
  await sleep(550);
  await restored.retitle('Food & Recipes');
  assert.deepEqual(await restored.learned(), []);
  assert.equal(restored.session.foldnex_group_title_baseline_84, 'Food & Recipes');
});
