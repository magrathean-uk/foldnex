// Auto-group places new tabs by the local attach on every engine, through the
// service worker's tab events, and plan engines send nothing in the background.
import assert from 'node:assert/strict';
import test from 'node:test';

import { attachNewTab, createBackgroundClassifier, createNewTabTracker, NEW_TABS_KEY } from '../src/background-classifier.js';
import { WindowPlanStore } from '../src/cache-engine.js';
import { controlTimers, makeArea, sleep } from './plan-harness.js';

const CODING = 9001;
const TRAVEL = 9002;

function tab(id, windowId, index, title, groupId = -1) {
  return { id, windowId, index, title, groupId, url: `https://www.site-${id}.com/page`, active: false, pinned: false, incognito: false, status: 'complete' };
}

/** What Chrome gives as the title of a page that has none: its address without the scheme. */
const untitled = url => url.replace(/^https:\/\//, '');

/** Two titled groups in one window, plus Chrome's worker events. `firstRun`: the browser has only just started. */
function installWorker(windowId, sync, { firstRun = false } = {}) {
  const time = controlTimers();
  const tabs = [
    tab(windowId * 100 + 1, windowId, 0, 'React hooks reference', CODING),
    tab(windowId * 100 + 2, windowId, 1, 'React hooks rules of hooks', CODING),
    tab(windowId * 100 + 3, windowId, 2, 'React hooks custom hook examples', CODING),
    tab(windowId * 100 + 4, windowId, 3, 'Kyoto hotel deals', TRAVEL),
    tab(windowId * 100 + 5, windowId, 4, 'Kyoto hotel reviews ryokan', TRAVEL),
    tab(windowId * 100 + 6, windowId, 5, 'Kyoto hotel near station', TRAVEL)
  ];
  const groups = [
    { id: CODING, windowId, title: 'Side Project', color: 'blue' },
    { id: TRAVEL, windowId, title: 'Japan Holiday', color: 'green' }
  ];
  const session = firstRun ? {} : { foldnex_session_started_v1: true };
  const calls = { group: [], update: [], remove: [] };
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  globalThis.chrome = {
    storage: {
      local: { ...makeArea({}), async setAccessLevel() {} },
      session: makeArea(session),
      sync: makeArea(sync),
      onChanged: event('storageChanged')
    },
    tabs: {
      async query(query = {}) {
        return tabs
          .filter(item => query.windowId === undefined || item.windowId === query.windowId)
          .filter(item => query.groupId === undefined || item.groupId === query.groupId)
          .map(item => ({ ...item }));
      },
      async get(id) {
        const found = tabs.find(item => item.id === id);
        if (!found) throw new Error(`No tab with id: ${id}`);
        return { ...found };
      },
      async group(details) {
        calls.group.push(JSON.parse(JSON.stringify(details)));
        for (const id of details.tabIds) tabs.find(item => item.id === id).groupId = details.groupId ?? 9999;
        return details.groupId ?? 9999;
      },
      async ungroup() {},
      async remove(ids) {
        calls.remove.push(...[].concat(ids));
        for (const id of [].concat(ids)) tabs.splice(tabs.findIndex(item => item.id === id), 1);
      },
      onCreated: event('tabCreated'),
      onUpdated: event('tabUpdated'),
      onRemoved: event('tabRemoved')
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      async query(query = {}) {
        return groups.filter(group => query.windowId === undefined || group.windowId === query.windowId).map(group => ({ ...group }));
      },
      async update(id, details) { calls.update.push({ id, ...details }); },
      onUpdated: event('groupUpdated'),
      onRemoved: event('groupRemoved')
    },
    action: { onClicked: event('actionClicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setPopup() {} },
    commands: { onCommand: event('command') },
    runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'), openOptionsPage() {} },
    windows: { onRemoved: event('windowRemoved') },
    management: { async getSelf() { return { installType: 'normal' }; } }
  };
  const requests = [];
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    requests.push(String(url));
    return { ok: false, status: 503, statusText: 'unavailable', async json() { return {}; }, async text() { return ''; } };
  };
  /** A tab opened now: created loading without a title of its own, then complete with one. */
  const open = async (id, title) => {
    const opened = tab(id, windowId, tabs.length, '', -1);
    Object.assign(opened, { status: 'loading', title: untitled(opened.url) });
    tabs.push(opened);
    await listeners.tabCreated({ ...opened });
    Object.assign(opened, { status: 'complete', title });
    await listeners.tabUpdated(id, { status: 'complete', title }, { ...opened });
    return opened;
  };
  return { tabs, groups, calls, listeners, requests, open, time, restore() { globalThis.fetch = original; time.restore(); } };
}

/** Lets every timer the worker has set run out, so that work it put off is seen, then stops it. */
async function settle(worker, sync) {
  await worker.time.advance(5000);
  sync.groupingStrategy = 'site';
  worker.restore();
}

for (const [label, engine] of [
  ['a cloud engine', { provider: 'openai', openaiApiKey: 'test-only' }],
  ['Ollama', { provider: 'ollama' }],
  ['Offline smart mode', { provider: 'offline' }]
]) {
  test(`Auto-group on ${label} attaches a new tab locally or leaves it alone, and sends nothing`, async () => {
    const sync = { ...engine, groupingStrategy: 'task', autoGroupNewTabs: true, setupChoice: 'cloud' };
    const worker = installWorker({ Ollama: 61, 'a cloud engine': 62, 'Offline smart mode': 65 }[label], sync);
    try {
      await import(`../background.js?auto-group-${engine.provider}`);

      const coding = await worker.open(worker.tabs[0].id + 50, 'React hooks testing library guide');
      assert.equal(coding.groupId, CODING);
      const stranger = await worker.open(worker.tabs[0].id + 51, 'Sourdough starter hydration');
      assert.equal(stranger.groupId, -1, 'nothing reaches the threshold: left ungrouped');
      assert.ok(worker.calls.group.every(call => Number.isInteger(call.groupId)), 'no group created');
      assert.deepEqual(worker.calls.update, []);
    } finally {
      await settle(worker, sync);
    }
    assert.deepEqual(worker.requests, [], 'no provider request on a plan engine');
  });
}

test('Auto-group on a profile still saved on Gemini Nano places by the same local attach and never touches the Prompt API', async () => {
  const sync = { provider: 'gemini_nano', groupingStrategy: 'task', autoGroupNewTabs: true, setupChoice: 'nano' };
  const worker = installWorker(63, sync);
  let promptApi = 0;
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, get() { promptApi++; return {}; } });
  try {
    await import('../background.js?auto-group-nano');
    const travel = await worker.open(6350, 'Kyoto hotel cheap rooms');
    assert.equal(travel.groupId, TRAVEL);
    const stranger = await worker.open(6351, 'Sourdough starter hydration');
    assert.equal(stranger.groupId, -1);
  } finally {
    await settle(worker, sync);
    delete globalThis.LanguageModel;
  }
  assert.deepEqual(worker.requests, []);
  assert.equal(promptApi, 0);
});

test('a badge that cannot be shown keeps neither the operation lock nor the Auto-group pause', async () => {
  const sync = { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true, setupChoice: 'offline' };
  const worker = installWorker(64, sync);
  const original = globalThis.setTimeout;
  let refused = 0;
  // The badge's expiry timers alone throw, as Chrome's setTimeout does when it is called on another object.
  globalThis.setTimeout = (callback, ms, ...args) => {
    if ([2200, 3000, 3500].includes(ms)) {
      refused++;
      throw new TypeError('Illegal invocation');
    }
    return original(callback, ms, ...args);
  };
  const message = body => new Promise(resolve => worker.listeners.message(body, {}, resolve));
  const strip = worker.tabs.map(item => [item, item.groupId]);
  try {
    await import('../background.js?auto-group-badge-error');
    let id = 6450;
    for (const type of ['TRIGGER_GROUPING', 'UNGROUP_ALL', 'APPLY_PLAN_OFFER']) {
      const before = refused;
      assert.equal((await message({ type, windowId: 64 })).success, true, `${type} is answered and not refused as busy`);
      await worker.time.advance(50);
      assert.ok(refused > before, `${type} met the badge error`);
      // The groups as they were, so that the next tab has one to join.
      for (const [item, groupId] of strip) item.groupId = groupId;
      await WindowPlanStore.remove(64);
      const opened = await worker.open(id++, 'React hooks testing library guide');
      assert.equal(opened.groupId, CODING, `Auto-group works again after ${type}`);
    }
  } finally {
    globalThis.setTimeout = original;
    await settle(worker, sync);
  }
});

test('a page that has loaded without a title waits for its title and is not judged by its address', async () => {
  const sync = { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true, setupChoice: 'offline' };
  const worker = installWorker(66, sync);
  try {
    await import('../background.js?auto-group-late-title');
    // The words of these addresses fit the travel group, those of the titles the coding group.
    const addresses = [
      ['https://app.example.com/kyoto-hotel-deals?ref=1', 'app.example.com/kyoto-hotel-deals?ref=1'],
      ['https://www.example.com/kyoto/hotel/', 'example.com/kyoto/hotel'],
      ['https://example.com/kyoto%20hotel', 'https://example.com/kyoto hotel']
    ];
    let id = 6650;
    for (const [url, shown] of addresses) {
      const opened = { ...tab(id++, 66, worker.tabs.length, shown), url, status: 'loading' };
      worker.tabs.push(opened);
      await worker.listeners.tabCreated({ ...opened });
      opened.status = 'complete';
      await worker.listeners.tabUpdated(opened.id, { status: 'complete' }, { ...opened });
      assert.equal(opened.groupId, -1, `${shown} is no title`);
      opened.title = 'React hooks testing library guide';
      await worker.listeners.tabUpdated(opened.id, { title: opened.title }, { ...opened });
      assert.equal(opened.groupId, CODING, 'placed by the title that arrived later');
    }
  } finally {
    await settle(worker, sync);
  }
});

test('restored tabs are not new: not in the first seconds of a browser session, and not when a sleeping one is opened later', async () => {
  const W = 67;
  const sync = { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true, setupChoice: 'offline' };
  const worker = installWorker(W, sync, { firstRun: true });
  const realNow = Date.now;
  let ahead = 0;
  Date.now = () => realNow() + ahead;
  const title = 'React hooks testing library guide';
  try {
    await import('../background.js?auto-group-restored');
    const { tabCreated, tabUpdated, startup } = worker.listeners;
    const before = await worker.open(6750, title);
    await startup();
    const after = await worker.open(6751, title);
    assert.deepEqual([before.groupId, after.groupId], [-1, -1], 'left alone before and after the startup event');

    ahead = 21_000;
    assert.equal((await worker.open(6752, title)).groupId, CODING, 'the same kind of tab is placed once the quiet seconds are over');

    let id = 6760;
    for (const asleep of [{ status: 'unloaded' }, { status: 'complete', discarded: true }]) {
      const restored = { ...tab(id++, W, worker.tabs.length, title), ...asleep };
      worker.tabs.push(restored);
      await tabCreated({ ...restored });
      // Opened by the person: Chrome reports the address with the first load.
      Object.assign(restored, { status: 'loading', discarded: false });
      await tabUpdated(restored.id, { status: 'loading', url: restored.url }, { ...restored });
      restored.status = 'complete';
      await tabUpdated(restored.id, { status: 'complete' }, { ...restored });
      assert.equal(restored.groupId, -1, `${JSON.stringify(asleep)}: its own page is not new`);

      Object.assign(restored, { status: 'loading', url: `https://www.site-${restored.id}.com/next` });
      await tabUpdated(restored.id, { status: 'loading', url: restored.url }, { ...restored });
      restored.status = 'complete';
      await tabUpdated(restored.id, { status: 'complete' }, { ...restored });
      assert.equal(restored.groupId, CODING, 'the next page is new');
    }
    assert.deepEqual([before.groupId, after.groupId], [-1, -1]);
  } finally {
    Date.now = realNow;
    await settle(worker, sync);
  }
});

const ON = { autoGroup: true };

/** A classifier that records its attaches, with session storage and a clock that outlive a worker restart. */
function recorder({ store = {}, clock = { at: 1_000_000 }, open = [] } = {}) {
  globalThis.chrome = {
    tabs: {
      async query() { return open.map(item => ({ ...item })); },
      async get(id) { return { ...open.find(item => item.id === id) }; }
    }
  };
  const attached = [];
  const tracker = createNewTabTracker({ area: () => makeArea(store) });
  const classifier = createBackgroundClassifier({
    tracker, now: () => clock.at, retryMs: 10, attach: async id => { attached.push(id); return { placed: false, reason: 'no_match' }; }
  });
  return { store, clock, open, attached, tracker, classifier };
}

/** Loads a page in a tab, as Chrome reports it. */
async function load(classifier, item, url = item.url) {
  await classifier.noteTabUpdated(item.id, { status: 'loading', url }, Object.assign(item, { url, status: 'loading' }), ON);
  await classifier.noteTabUpdated(item.id, { status: 'complete' }, Object.assign(item, { status: 'complete' }), ON);
}

test('a tab left ungrouped is not moved by a title that changes long after its page has loaded', async () => {
  const video = { ...tab(6801, 68, 0, 'Morning news'), status: 'loading' };
  const { store, clock, attached, tracker, classifier } = recorder();
  const retitle = (on, item, title) => on.noteTabUpdated(item.id, { title }, Object.assign(item, { title }), ON);
  await classifier.noteTabCreated({ ...video }, ON);
  await load(classifier, video);
  clock.at += 9_000;
  await retitle(classifier, video, 'Morning news live');
  assert.deepEqual(attached, [6801, 6801], 'the title may settle');
  await tracker.flushed();

  // A restarted worker does not start the clock again.
  clock.at += 2_000;
  const restarted = recorder({ store, clock });
  await retitle(restarted.classifier, video, 'Kyoto hotel reviews');
  assert.deepEqual(restarted.attached, []);
  assert.deepEqual(await restarted.tracker.candidateIds(), []);

  // A new page in the same tab has its own chance.
  await load(restarted.classifier, video, 'https://www.site-6801.com/next');
  assert.deepEqual(restarted.attached, [6801]);
});

test('the time Auto-group is paused does not use up a new tab\'s chance', async () => {
  const page = { ...tab(6802, 68, 0, 'Morning news'), status: 'loading' };
  const { clock, attached, classifier } = recorder({ open: [page] });
  await classifier.noteTabCreated({ ...page }, ON);
  classifier.pause();
  await load(classifier, page);
  clock.at += 60_000;
  assert.deepEqual(attached, []);
  classifier.resume();
  await sleep(30);
  assert.deepEqual(attached, [6802], 'tried once the pause has ended');
  await classifier.noteTabUpdated(page.id, { title: 'Evening news' }, Object.assign(page, { title: 'Evening news' }), ON);
  assert.deepEqual(attached, [6802, 6802], 'and its title may still settle');
});

test('a new tab moved to another window stays where the person put it', async () => {
  const page = { ...tab(6803, 68, 0, 'Morning news'), status: 'loading' };
  const { attached, tracker, classifier } = recorder();
  await classifier.noteTabCreated({ ...page }, ON);
  page.windowId = 69;
  await load(classifier, page);
  assert.deepEqual(attached, []);
  assert.deepEqual(await tracker.candidateIds(), []);
});

test('a restarted worker still knows the page of each tab, so a first report of it is a reload', async () => {
  const known = tab(6804, 68, 0, 'Kyoto hotel deals');
  const already = tab(6805, 68, 1, 'Kyoto hotel reviews');
  const first = recorder({ open: [already] });
  await first.classifier.noteTabCreated({ ...known, status: 'unloaded' }, ON);
  await sleep(5);
  await first.tracker.flushed();
  const { pages } = first.store[NEW_TABS_KEY];
  assert.deepEqual(Object.keys(pages), ['6804', '6805'], 'tabs that were open before the session started are noted as well');
  assert.ok(Object.values(pages).every(key => /^[0-9a-f]{8}$/.test(key)), 'a digest each, no address');

  const { attached, classifier, store, tracker } = recorder({ store: first.store });
  const unseen = tab(6806, 68, 2, 'Kyoto hotel near station');
  for (const item of [known, already, unseen]) await load(classifier, item);
  assert.deepEqual(attached, [], 'the page a tab already had, or the first one of a tab never seen, is not new');
  for (const item of [known, already, unseen]) await load(classifier, item, `https://www.site-${item.id}.com/next`);
  assert.deepEqual(attached, [6804, 6805, 6806], 'the next page is');

  await classifier.noteTabRemoved(6804);
  await tracker.flushed();
  assert.deepEqual(Object.keys(store[NEW_TABS_KEY].pages), ['6805', '6806'], 'a closed tab is forgotten');
});

test('a tab taken out of its group while its page is loading stays out when the page arrives', async () => {
  const target = 'https://www.example.com/kyoto';
  const cases = {
    'no address yet': [{ url: '', pendingUrl: target }, target],
    'still on the previous page': [{ url: 'https://www.example.com/start', pendingUrl: target }, target],
    'a redirect to another address': [{ url: '', pendingUrl: 'https://go.example.com/k' }, target]
  };
  let id = 6810;
  for (const [label, [pending, arrives]] of Object.entries(cases)) {
    for (const way of ['dragged out', 'Ungroup']) {
      const item = { ...tab(id++, 68, 0, 'Kyoto hotel deals', TRAVEL), ...pending, status: 'loading' };
      const { attached, classifier } = recorder({ open: [item] });
      await classifier.noteTabCreated({ ...item }, ON);
      item.groupId = -1;
      if (way === 'Ungroup') await classifier.noteWindowUngrouped(68);
      else await classifier.noteTabUpdated(item.id, { groupId: -1 }, { ...item }, ON);
      delete item.pendingUrl;
      await load(classifier, item, arrives);
      assert.deepEqual(attached, [], `${label}, ${way}`);
      await load(classifier, item, 'https://www.example.com/osaka');
      assert.deepEqual(attached, [item.id], `${label}, ${way}: the next page is new`);
    }
  }
});

test('a navigation that came to nothing leaves a taken-out tab out for the page it shows', async () => {
  const item = { ...tab(6820, 68, 0, 'Kyoto hotel deals'), pendingUrl: 'https://www.example.com/file.zip', status: 'loading' };
  const { attached, classifier } = recorder({ open: [item] });
  await classifier.noteTabUpdated(item.id, { groupId: -1 }, { ...item }, ON);
  delete item.pendingUrl;
  item.status = 'complete';
  await classifier.noteTabUpdated(item.id, { status: 'complete' }, { ...item }, ON);
  assert.deepEqual(attached, []);
  await load(classifier, item, 'https://www.example.com/osaka');
  assert.deepEqual(attached, [6820]);
});

/** Opens loaded loose tabs in a worker's window and places each at once; returns the group joined, or null. */
function placer(worker, windowId) {
  let id = windowId * 100 + 50;
  const add = (title, groupId = -1, url = undefined) => {
    const item = tab(id++, windowId, worker.tabs.length, title, groupId);
    if (url) item.url = url;
    worker.tabs.push(item);
    return item;
  };
  return { add, place: async (title, url) => (await attachNewTab(add(title, -1, url).id)).groupId ?? null };
}

test('tabs sorted out of Review Later do not close the group they were moved to', async () => {
  const W = 70;
  const QUEUE = 9003;
  const sync = { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true };
  const worker = installWorker(W, sync);
  try {
    const { add, place } = placer(worker, W);
    worker.groups.push({ id: QUEUE, windowId: W, title: 'My Reading Queue', color: 'grey' });
    const queue = ['hydration', 'feeding', 'rye'].map(word => add(`Sourdough starter ${word}`, QUEUE));
    await WindowPlanStore.put(W, { groups: [{ name: 'Review Later', kind: 'review', tabIds: queue.map(item => item.id) }] });

    queue[0].groupId = CODING;
    assert.equal(await place('React hooks testing library guide'), CODING, 'one tab was moved here');
    assert.notEqual(await place('Sourdough starter schedule'), QUEUE, 'the renamed queue itself still receives nothing');

    for (const item of queue) item.groupId = CODING;
    assert.equal(await place('React hooks state guide'), CODING, 'the whole queue was moved here');
  } finally {
    worker.restore();
  }
});

test('while the tab group that is Review Later exists, no other group is taken for it', async () => {
  const W = 71;
  const QUEUE = 9003;
  const worker = installWorker(W, { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true });
  try {
    const { add, place } = placer(worker, W);
    worker.groups.push({ id: QUEUE, windowId: W, title: 'My Reading Queue', color: 'grey' });
    const queue = ['hydration', 'feeding', 'rye', 'spelt', 'oven'].map(word => add(`Sourdough starter ${word}`, QUEUE));
    await WindowPlanStore.put(W, {
      reviewGroupId: QUEUE,
      groups: [{ name: 'Review Later', kind: 'review', tabIds: queue.map(item => item.id) }]
    });
    // Four of the five now outnumber the three travel tabs.
    for (const item of queue.slice(0, 4)) item.groupId = TRAVEL;
    assert.equal(await place('Kyoto hotel cheap rooms'), TRAVEL);
  } finally {
    worker.restore();
  }
});

test('most of a group\'s tabs decide who it is open to, and an even split closes it', async () => {
  const W = 72;
  const worker = installWorker(W, { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true });
  try {
    const { add, place } = placer(worker, W);
    const social = (title, name, groupId) => add(title, groupId, `https://www.facebook.com/groups/${name}`);
    social('Chess openings | Facebook', 'chess', TRAVEL);
    assert.equal(await place('Kyoto hotel cheap rooms'), TRAVEL, 'one social tab does not close the group');
    assert.equal(await place('Chess openings repertoire'), null, 'nor do titles of social tabs draw ordinary ones');
    assert.equal(await place('Kyoto hotel tips | Facebook', 'https://www.facebook.com/groups/kyoto'), null, 'and it is not a social group');

    // Four travel tabs and four social ones.
    for (const name of ['ryokan', 'temples', 'gardens']) social(`Kyoto ${name} | Facebook`, name, TRAVEL);
    assert.equal(await place('Kyoto hotel with garden'), null);
    assert.equal(await place('Kyoto food | Facebook', 'https://www.facebook.com/groups/food'), null);

    social('Kyoto trains | Facebook', 'trains', TRAVEL);
    assert.equal(await place('Kyoto hotel in Gion'), null, 'mostly social now: closed to ordinary tabs');
    assert.equal(await place('Kyoto shops | Facebook', 'https://www.facebook.com/groups/shops'), TRAVEL);
  } finally {
    worker.restore();
  }
});

test('a new tab in a split view is left alone, because its other half would move as well', async () => {
  const worker = installWorker(74, { provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true });
  try {
    const { add } = placer(worker, 74);
    const other = add('Quarterly invoice template');
    const opened = add('React hooks testing library guide');
    other.splitViewId = opened.splitViewId = 5;
    assert.equal((await attachNewTab(opened.id)).placed, false);

    // Put into a split view while its place was being chosen.
    other.splitViewId = opened.splitViewId = -1;
    const { query } = chrome.tabGroups;
    chrome.tabGroups.query = async options => {
      other.splitViewId = opened.splitViewId = 5;
      return query(options);
    };
    assert.equal((await attachNewTab(opened.id)).placed, false);
    assert.deepEqual(worker.calls.group, []);

    chrome.tabGroups.query = query;
    other.splitViewId = opened.splitViewId = -1;
    assert.equal((await attachNewTab(opened.id)).groupId, CODING);
  } finally {
    worker.restore();
  }
});

test('the first load of a restored tab is not a new page, also when it is redirected after a worker restart', async () => {
  const created = tab(6830, 68, 0, 'Kyoto hotel deals');
  const already = { ...tab(6831, 68, 1, 'Kyoto hotel reviews'), status: 'unloaded' };
  const ungrouped = { ...tab(6832, 68, 2, 'Kyoto hotel near station'), discarded: true };
  const first = recorder({ open: [already, ungrouped] });
  await first.classifier.noteTabCreated({ ...created, status: 'unloaded' }, ON);
  await sleep(5);
  await first.classifier.noteWindowUngrouped(68);
  await first.tracker.flushed();

  const { attached, classifier } = recorder({ store: first.store });
  for (const item of [created, already, ungrouped]) {
    await load(classifier, Object.assign(item, { discarded: false }), `https://www.site-${item.id}.com/moved`);
    assert.deepEqual(attached, []);
    await load(classifier, item, `https://www.site-${item.id}.com/next`);
    assert.deepEqual(attached.splice(0), [item.id], 'the next page is new');
  }
});
