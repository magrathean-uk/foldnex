// What a click does when the tab strip changed since the last one: tabs that
// opened another page, groups the user moved or named, and a tab being dragged.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ExactResultCache, LearningCache, WindowPlanStore } from '../src/cache-engine.js';
import { executeTabGrouping, getPlanOffer, mergeGroupsByName, ungroupAllTabs } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, OPENAI, topicFolders, waitFor } from './plan-harness.js';

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };
const DRAG = 'Tabs cannot be edited right now (user may be dragging a tab).';

function addTab(tabs, id, title) {
  const tab = { ...makeTabs(tabs[0].windowId, id, { count: 1 })[0], active: false, index: tabs.length, title, url: `https://www.new-${id}.com/page` };
  tabs.push(tab);
  return tab;
}

/** Another page in the same tab. */
const open = (tab, title) => Object.assign(tab, { title, url: `https://www.opened-${tab.id}.com/page` });
const titleOf = (browser, tab) => browser.groups.get(tab.groupId)?.title;
const quiet = async fn => {
  const saved = { warn: console.warn, error: console.error };
  console.warn = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, saved); }
};

/** Chrome refuses `name` this many times, as during a drag; `onRefusal` is what the user does meanwhile. */
function dragDuring(area, name, times, onRefusal = () => {}) {
  const original = chrome[area][name];
  const seen = { refused: 0 };
  chrome[area][name] = async (...args) => {
    if (seen.refused < times) {
      seen.refused++;
      onRefusal(seen.refused);
      throw new Error(DRAG);
    }
    return original(...args);
  };
  return seen;
}

test('a placed tab that opened another page is placed again; a changed title alone or a hand move keeps it', async () => {
  const W = 801;
  const tabs = makeTabs(W, 80100, { count: 40 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const [opened, retitled, , , byHand] = tabs;
    const [coding, travel] = [opened.groupId, tabs[2].groupId];
    assert.notEqual(coding, travel);
    open(opened, 'Kyoto hotel deals in autumn');
    retitled.title = 'Kyoto hotel deals (3)';
    byHand.groupId = await chrome.tabs.group({ tabIds: [byHand.id], createProperties: { windowId: W } });
    await chrome.tabGroups.update(byHand.groupId, { title: 'Mine' });
    open(byHand, 'Kyoto hotel deals in spring');

    const result = await executeTabGrouping(W, OPENAI);
    assert.equal(result.source, 'plan-upkeep');
    assert.equal(provider.requests.length, 1, 'no request');
    assert.equal(opened.groupId, travel, 'the tab follows its new page');
    assert.equal(retitled.groupId, coding, 'the same address is the same page');
    assert.equal(titleOf(browser, byHand), 'Mine', 'a tab the user placed is left alone');
  } finally {
    provider.restore();
  }
});

test('a two-tab group stays known when one tab is dragged out and the other opens a matching page', async () => {
  const W = 802;
  const tabs = makeTabs(W, 80200, { count: 20 });
  const [first, second] = tabs.slice(-2);
  first.title = 'Sourdough starter hydration';
  second.title = 'Sourdough starter rye flour';
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider({
    answer: rows => {
      const bread = rows.filter(([, title]) => /sourdough/i.test(title)).map(([id]) => id);
      const { folders } = topicFolders(rows.filter(([id]) => !bread.includes(id)));
      return { folders: [...folders, { name: 'Bread Baking', ids: bread }] };
    }
  });
  try {
    await executeTabGrouping(W, OPENAI);
    const bread = second.groupId;
    assert.equal(titleOf(browser, second), 'Bread Baking');
    first.groupId = -1;
    open(second, 'Sourdough starter rye loaf');
    const result = await executeTabGrouping(W, OPENAI);
    assert.equal(result.source, 'plan-upkeep');
    assert.equal(second.groupId, bread);
    assert.notEqual(result.groups.find(group => group.tabIds.includes(second.id)).nameSource, 'user', 'still the plan\'s group');

    const added = addTab(tabs, 80290, 'Sourdough starter rye crust');
    await executeTabGrouping(W, OPENAI);
    assert.equal(added.groupId, bread, 'and a new tab about it still joins it');
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('Review Later is the group Foldnex made, whatever its name, and never a group of the user that holds its tabs', async () => {
  const W = 803;
  const tabs = makeTabs(W, 80300, { count: 40 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const stranger = addTab(tabs, 80390, 'Sourdough starter hydration');
    await executeTabGrouping(W, OPENAI);
    const review = stranger.groupId;
    assert.equal(titleOf(browser, stranger), 'Review Later');
    browser.groups.get(review).title = 'Unsorted';
    const second = addTab(tabs, 80391, 'Municipal swimming timetable');
    await executeTabGrouping(W, OPENAI);
    assert.equal(second.groupId, review, 'renamed, it is still Review Later');

    // The user takes both tabs into a group of their own, and Review Later is gone.
    const own = await chrome.tabs.group({ tabIds: [stranger.id, second.id], createProperties: { windowId: W } });
    await chrome.tabGroups.update(own, { title: 'Weekend' });
    const third = addTab(tabs, 80392, 'Quarterly invoice template');
    await executeTabGrouping(W, OPENAI);
    assert.notEqual(third.groupId, own);
    assert.equal(titleOf(browser, third), 'Review Later');
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('unnamed groups made by hand stay apart when an unchanged window is cleaned up again', async () => {
  assert.equal(mergeGroupsByName([{ name: '', tabIds: [1] }, { name: ' ', tabIds: [2] }, { name: '', tabIds: [3] }]).length, 3);
  const user = [{ name: 'Notes', nameSource: 'user', tabIds: [1] }, { name: 'notes', nameSource: 'user', tabIds: [2] }];
  assert.equal(mergeGroupsByName(user, { keepUserGroups: true }).length, 2);
  assert.equal(mergeGroupsByName(user).length, 1);

  const W = 804;
  const tabs = makeTabs(W, 80400, { count: 20 });
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const pairs = [[tabs[0], tabs[2]], [tabs[1], tabs[3]]];
    for (const pair of pairs) await chrome.tabs.group({ tabIds: pair.map(tab => tab.id), createProperties: { windowId: W } });
    addTab(tabs, 80490, 'React hooks reference testing guide');
    await executeTabGrouping(W, OPENAI);
    const repeat = await executeTabGrouping(W, OPENAI);
    assert.equal(repeat.source, 'stored-plan');
    for (const [a, b] of pairs) {
      assert.equal(a.groupId, b.groupId);
      assert.equal(tabs.filter(tab => tab.groupId === a.groupId).length, 2);
    }
    assert.notEqual(pairs[0][0].groupId, pairs[1][0].groupId);
  } finally {
    provider.restore();
  }
});

test('a late plan survives a title that changes by itself, and not a tab that opened another page', async () => {
  const W = 805;
  const tabs = makeTabs(W, 80500);
  installBrowser(tabs, { liveGroups: true });
  let release;
  const provider = installProvider({ gate: new Promise(resolve => { release = resolve; }) });
  try {
    const settings = { ...OPENAI };
    await chrome.storage.sync.set({ provider: 'openai', groupingStrategy: 'task' });
    await chrome.storage.local.set({ openaiApiKey: 'test-only' });
    const click = await executeTabGrouping(W, settings, { budgetMs: 700 });
    assert.equal(click.source, 'plan-pending');
    tabs[0].title = `(1) ${tabs[0].title}`;
    release();
    assert.ok(await waitFor(async () => Boolean(await getPlanOffer(W, { verify: true }))), 'the paid answer is offered');
    tabs[1].title = `(2) ${tabs[1].title}`;
    assert.ok(await getPlanOffer(W, { verify: true }), 'and stays on offer');
    tabs[1].url += '/other';
    assert.equal(await getPlanOffer(W, { verify: true }), null);
  } finally {
    release();
    provider.restore();
  }
});

test('a cleanup waits out a short drag, and leaves out a tab that closed or was pinned meanwhile', async () => {
  const W = 806;
  const tabs = makeTabs(W, 80600);
  installBrowser(tabs, { liveGroups: true });
  const pinned = tabs[4];
  const drag = dragDuring('tabs', 'group', 3, count => {
    if (count === 1) pinned.pinned = true;
  });
  const result = await quiet(() => executeTabGrouping(W, OFFLINE));
  assert.equal(drag.refused, 3);
  assert.equal(result.outcome, 'complete');
  assert.equal(pinned.groupId, -1, 'the tabs are read again after the wait');
  assert.ok(tabs.filter(tab => tab !== pinned).every(tab => tab.groupId !== -1));
});

test('a title refused during a drag is set afterwards', async () => {
  const W = 807;
  const tabs = makeTabs(W, 80700);
  const browser = installBrowser(tabs, { liveGroups: true });
  dragDuring('tabGroups', 'update', 2);
  const result = await quiet(() => executeTabGrouping(W, OFFLINE));
  assert.equal(result.outcome, 'complete');
  assert.ok(tabs.every(tab => titleOf(browser, tab)));
});

test('upkeep waits out a drag, and a new tab the user placed meanwhile stays there', async () => {
  const W = 808;
  const tabs = makeTabs(W, 80800, { count: 20 });
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const [coding, travel] = [tabs[0].groupId, tabs[2].groupId];
    const kept = addTab(tabs, 80890, 'React hooks reference testing guide');
    const placed = addTab(tabs, 80891, 'React hooks reference patterns');
    dragDuring('tabs', 'group', 2, () => { placed.groupId = travel; });
    const result = await quiet(() => executeTabGrouping(W, OPENAI));
    assert.equal(result.source, 'plan-upkeep');
    assert.equal(result.upkeepAttached, 1);
    assert.equal(kept.groupId, coding);
    assert.equal(placed.groupId, travel);
  } finally {
    provider.restore();
  }
});

test('Ungroup waits out a short drag and leaves a tab that left the window alone', async () => {
  const W = 809;
  const tabs = makeTabs(W, 80900);
  installBrowser(tabs, { liveGroups: true });
  await quiet(() => executeTabGrouping(W, OFFLINE));
  const away = tabs[0];
  const asked = [];
  const ungroup = chrome.tabs.ungroup;
  chrome.tabs.ungroup = async ids => { asked.push(ids); return ungroup(ids); };
  dragDuring('tabs', 'ungroup', 2, () => { away.windowId = 899; });
  const result = await quiet(() => ungroupAllTabs(W));
  assert.equal(result.outcome, 'complete');
  assert.equal(result.ungroupedCount, tabs.length - 1);
  assert.ok(!asked.flat().includes(away.id));
});

test('a By site category cleanup that Chrome refuses entirely keeps the stored model plan', { timeout: 20000 }, async () => {
  const W = 810;
  const tabs = makeTabs(W, 81000);
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const group = chrome.tabs.group;
    chrome.tabs.group = async () => { throw new Error('No'); };
    await quiet(() => executeTabGrouping(W, { ...OPENAI, groupingStrategy: 'site' }));
    assert.ok(await WindowPlanStore.get(W), 'the strip still shows the plan');
    chrome.tabs.group = group;
    await executeTabGrouping(W, { ...OPENAI, groupingStrategy: 'site' });
    assert.equal(await WindowPlanStore.get(W), null);
  } finally {
    provider.restore();
  }
});

test('groups made by hand out of a plan stay as they are when the window has not changed, also with one name or none', async () => {
  for (const [W, names] of [[811, ['Later', 'Later']], [812, ['', '']]]) {
    const tabs = makeTabs(W, W * 100, { count: 20 });
    const browser = installBrowser(tabs, { liveGroups: true });
    const provider = installProvider();
    try {
      await executeTabGrouping(W, OPENAI);
      // Most tabs of each plan group, so each new group holds the best match for it.
      for (const [i, first] of [tabs[0], tabs[2]].entries()) {
        const members = tabs.filter(tab => tab.groupId === first.groupId).slice(0, 6).map(tab => tab.id);
        const own = await chrome.tabs.group({ tabIds: members, createProperties: { windowId: W } });
        if (names[i]) await chrome.tabGroups.update(own, { title: names[i] });
      }
      addTab(tabs, W * 100 + 90, 'React hooks reference testing guide');
      assert.equal((await executeTabGrouping(W, OPENAI)).source, 'plan-upkeep');
      const show = () => [...browser.groups].map(([id, group]) => `${group.title}:${tabs.filter(tab => tab.groupId === id).length}`).filter(row => !row.endsWith(':0')).sort();
      const before = show();
      assert.equal(before.length, 4);
      assert.equal((await executeTabGrouping(W, OPENAI)).source, 'stored-plan');
      assert.deepEqual(show(), before);
    } finally {
      provider.restore();
    }
  }
});

test('a rule that changes its colour leaves a group the user made for its tabs alone', async () => {
  const W = 813;
  const tabs = makeTabs(W, 81300, { count: 20 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  const ruled = tabs.slice(0, 2);
  const saveRules = async color => {
    browser.local[LearningCache.STORAGE_KEY] = ruled.map(tab => ({
      pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category: 'Acme', color, source: 'manual_rule', confidence: 1, userOverride: true
    }));
    await ExactResultCache.clear();
  };
  try {
    await LearningCache.ensureSchema();
    await saveRules('blue');
    await executeTabGrouping(W, OPENAI);
    assert.equal(titleOf(browser, ruled[0]), 'Acme');
    const own = await chrome.tabs.group({ tabIds: [...ruled, tabs[4]].map(tab => tab.id), createProperties: { windowId: W } });
    await chrome.tabGroups.update(own, { title: 'Mine', color: 'blue' });
    await saveRules('red');
    await executeTabGrouping(W, OPENAI);
    assert.equal(browser.groups.get(own).title, 'Mine');
    assert.equal(browser.groups.get(own).color, 'blue');
  } finally {
    provider.restore();
  }
});

test('a social page shown as its source is kept out of the request like the page itself', async () => {
  const W = 814;
  const tabs = makeTabs(W, 81400, { count: 8 });
  tabs[3].url = tabs[3].title = 'view-source:https://www.reddit.com/r/sample/';
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.doesNotMatch(JSON.stringify(provider.requests[0].rows), /reddit/i);
  } finally {
    provider.restore();
  }
});

test('a tab joins the live group its plan group keeps once a drag ends; if that group is gone it gets a new one', async () => {
  const W = 831;
  const tabs = makeTabs(W, 83100, { count: 8 });
  const browser = installBrowser(tabs, { liveGroups: true });
  await executeTabGrouping(W, OFFLINE);
  const kept = tabs[0].groupId;
  assert.notEqual(kept, -1);
  const mates = tabs.filter(tab => tab.groupId === kept);

  const late = addTab(tabs, 83150, mates[0].title);
  let seen = dragDuring('tabs', 'group', 1);
  let result = await quiet(() => executeTabGrouping(W, OFFLINE));
  assert.equal(seen.refused, 1);
  assert.equal(result.outcome, 'complete');
  assert.equal(late.groupId, kept);

  const later = addTab(tabs, 83151, mates[0].title);
  const same = [...mates, late, later];
  seen = dragDuring('tabs', 'group', 1, () => { for (const tab of same) tab.groupId = -1; });
  result = await quiet(() => executeTabGrouping(W, OFFLINE));
  assert.equal(result.outcome, 'complete');
  assert.notEqual(later.groupId, -1);
  assert.notEqual(later.groupId, kept, 'a group ID that Chrome no longer knows is not used');
  assert.ok(same.every(tab => tab.groupId === later.groupId));
  assert.ok(browser.groups.get(later.groupId).title);
});

test('a live group that holds more tabs outside the plan than in it keeps its name', async () => {
  const W = 832;
  const tabs = makeTabs(W, 83200, { count: 6 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const internal = [83250, 83251, 83252, 83253, 83254, 83255, 83256].map((id, i) => {
    const tab = addTab(tabs, id, `Browser page ${i}`);
    return Object.assign(tab, { url: `chrome://settings/${i}` });
  });
  const mine = await chrome.tabs.group({ tabIds: [...tabs.slice(0, 6), ...internal].map(tab => tab.id), createProperties: { windowId: W } });
  await chrome.tabGroups.update(mine, { title: 'Browser set-up', color: 'red' });
  await executeTabGrouping(W, OFFLINE);
  assert.equal(browser.groups.get(mine).title, 'Browser set-up');
  assert.ok(internal.every(tab => tab.groupId === mine));
  assert.ok(tabs.slice(0, 6).every(tab => tab.groupId !== mine));
});

test('a tab does not follow its group into another window', async () => {
  for (const moment of ['before', 'during']) {
    const W = 833;
    const tabs = makeTabs(W, 83300, { count: 8 });
    const browser = installBrowser(tabs, { liveGroups: true });
    await executeTabGrouping(W, OFFLINE);
    const kept = tabs[0].groupId;
    const mates = tabs.filter(tab => tab.groupId === kept);
    const late = addTab(tabs, 83350, mates[0].title);
    // Chrome moves a group with its tabs, and a tab that joins it goes to its window.
    const moveAway = () => {
      for (const tab of mates) tab.windowId = W + 1;
      Object.assign(browser.groups.get(kept), { windowId: W + 1 });
    };
    const { group } = chrome.tabs;
    const { query } = chrome.tabGroups;
    let reads = 0;
    if (moment === 'before') chrome.tabGroups.query = async (...args) => {
      const found = await query(...args);
      if (reads++ === 0) moveAway();
      return found;
    };
    chrome.tabs.group = async details => {
      if (moment === 'during' && details.groupId === kept) moveAway();
      const id = await group(details);
      for (const tab of tabs.filter(tab => details.tabIds.includes(tab.id))) tab.windowId = id === kept ? W + 1 : W;
      return id;
    };
    const result = await quiet(() => executeTabGrouping(W, OFFLINE));
    assert.equal(late.windowId, W, moment);
    assert.notEqual(late.groupId, kept, moment);
    assert.ok(mates.every(tab => tab.windowId === W + 1 && tab.groupId === kept), `${moment}: the moved group stays where the person put it`);
    assert.equal(result.success, true);
  }
});
