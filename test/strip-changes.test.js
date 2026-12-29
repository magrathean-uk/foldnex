// What a click does when the tab strip changed since the last one: tabs that
// opened another page, groups the user moved or named, and a tab being dragged.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ExactResultCache, LearningCache, WindowPlanStore } from '../src/cache-engine.js';
import { applyPlanOffer, executeTabGrouping, getPlanOffer, mergeGroupsByName, ungroupAllTabs } from '../src/grouper.js';
import { describeResult } from '../src/result-text.js';
import { placeUpkeepOnStrip } from '../src/strip.js';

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
  const browser = installBrowser(tabs);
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
  const browser = installBrowser(tabs);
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
  const browser = installBrowser(tabs);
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
  installBrowser(tabs);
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
  installBrowser(tabs);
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

test('a late plan takes the colour and spelling that a rule has when it is applied, in one group for two spellings', async () => {
  const W = 807;
  const tabs = makeTabs(W, 80700);
  const browser = installBrowser(tabs);
  let release;
  const provider = installProvider({ gate: new Promise(resolve => { release = resolve; }) });
  const ruled = tabs.slice(0, 3);
  const saveRules = looks => {
    browser.local[LearningCache.STORAGE_KEY] = ruled.map((tab, index) => ({
      pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category: looks[index][0], color: looks[index][1],
      source: 'manual_rule', confidence: 1, userOverride: true, updatedAt: 1000 + index
    }));
  };
  try {
    await LearningCache.ensureSchema();
    saveRules([['acme', 'blue'], ['Acme', 'blue'], ['ACME', 'blue']]);
    const click = await executeTabGrouping(W, OPENAI, { budgetMs: 700 });
    assert.equal(click.source, 'plan-pending');
    assert.equal(new Set(ruled.map(tab => tab.groupId)).size, 1, 'one slot');
    assert.equal(titleOf(browser, ruled[0]), 'ACME');

    saveRules([['acme', 'red'], ['ACME', 'red'], ['Acme', 'red']]);
    release();
    assert.ok(await waitFor(async () => Boolean(await getPlanOffer(W, { verify: true, settings: OPENAI }))), 'the plan still fits');
    const applied = await applyPlanOffer(W, OPENAI);
    assert.equal(applied.success, true);
    assert.deepEqual(applied.groups.filter(group => group.kind === 'rule').map(group => [group.name, group.color, group.tabIds]), [['Acme', 'red', ruled.map(tab => tab.id)]]);
    const shown = browser.groups.get(ruled[0].groupId);
    assert.deepEqual([shown.title, shown.color], ['Acme', 'red']);
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'exact-cache', 'the result is stored with the same rules');
    assert.deepEqual([shown.title, shown.color], ['Acme', 'red']);
    assert.equal(provider.requests.length, 1);
  } finally {
    release();
    provider.restore();
  }
});

test('a cleanup waits out a short drag, and leaves out a tab that closed or was pinned meanwhile', async () => {
  const W = 806;
  const tabs = makeTabs(W, 80600);
  installBrowser(tabs);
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
  const browser = installBrowser(tabs);
  dragDuring('tabGroups', 'update', 2);
  const result = await quiet(() => executeTabGrouping(W, OFFLINE));
  assert.equal(result.outcome, 'complete');
  assert.ok(tabs.every(tab => titleOf(browser, tab)));
});

test('upkeep waits out a drag, and a new tab the user placed meanwhile stays there', async () => {
  const W = 808;
  const tabs = makeTabs(W, 80800, { count: 20 });
  installBrowser(tabs);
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
  installBrowser(tabs);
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

/** Two windows, the first with every tab in one group; `move` takes its first tab to a group of the second. */
function groupedPair(W) {
  const tabs = [...makeTabs(W, W * 100, { count: 3 }), ...makeTabs(W + 1, (W + 1) * 100, { count: 2 })];
  tabs.forEach(tab => { tab.groupId = tab.windowId === W ? 41 : 42; });
  const browser = installBrowser(tabs);
  return { ...browser, tabs, move: () => Object.assign(tabs[0], { windowId: W + 1, groupId: 42 }) };
}

test('Ungroup leaves a tab alone that goes to another window before the first try or after a refused one', () => quiet(async () => {
  // Nothing moves: the control.
  const still = groupedPair(834);
  const control = await ungroupAllTabs(834);
  assert.deepEqual([control.outcome, control.ungroupedCount, control.skipped], ['complete', 3, 0]);
  assert.deepEqual(still.tabs.map(tab => tab.groupId), [-1, -1, -1, 42, 42]);

  // While the waiting offer of the window is cleared.
  const early = groupedPair(836);
  const { remove } = chrome.storage.session;
  chrome.storage.session.remove = async keys => { early.move(); return remove(keys); };
  const first = await ungroupAllTabs(836);
  assert.deepEqual([first.outcome, first.ungroupedCount, first.skipped, first.failed], ['complete', 2, 1, 0]);
  assert.deepEqual(early.tabs.map(tab => tab.groupId), [42, -1, -1, 42, 42]);

  // While Chrome refuses all tabs at once, for a reason other than a drag.
  const late = groupedPair(838);
  const { ungroup } = chrome.tabs;
  chrome.tabs.ungroup = async ids => {
    if (!Array.isArray(ids)) return ungroup(ids);
    late.move();
    throw new Error('Refused');
  };
  const second = await ungroupAllTabs(838);
  assert.deepEqual([second.outcome, second.ungroupedCount, second.skipped, second.failed], ['complete', 2, 1, 0]);
  assert.deepEqual(late.tabs.map(tab => tab.groupId), [42, -1, -1, 42, 42]);
}));

test('a new tab does not follow its group into another window while upkeep reads the tab', () => quiet(async () => {
  for (const moves of [false, true]) {
    const W = moves ? 842 : 840;
    const tabs = makeTabs(W, W * 100, { count: 20 });
    const browser = installBrowser(tabs);
    const provider = installProvider();
    try {
      await executeTabGrouping(W, OPENAI);
      const travel = tabs[2].groupId;
      const mates = tabs.filter(tab => tab.groupId === travel);
      const late = addTab(tabs, W * 100 + 50, 'Kyoto hotel deals in winter');
      let placing = false;
      let groupsRead = false;
      let moved = false;
      const { query: readGroups } = chrome.tabGroups;
      chrome.tabGroups.query = async details => {
        const groups = await readGroups(details);
        if (placing && details.windowId === W) groupsRead = true;
        return groups;
      };
      const { query: readTabs } = chrome.tabs;
      chrome.tabs.query = async details => {
        const snapshot = await readTabs(details);
        if (moves && groupsRead && !moved && details.windowId === W && snapshot.some(tab => tab.id === late.id)) {
          for (const mate of mates) mate.windowId = W + 1;
          browser.groups.get(travel).windowId = W + 1;
          moved = true;
        }
        return snapshot;
      };
      const result = await executeTabGrouping(W, OPENAI, {
        onPhase: ({ phase }) => { if (phase === 'placing') placing = true; }
      });
      assert.equal(moved, moves);
      assert.equal(result.source, 'plan-upkeep');
      assert.equal(late.windowId, W);
      assert.equal(late.groupId, moves ? -1 : travel);
      assert.deepEqual([result.upkeepAttached, result.upkeepFailed], moves ? [0, 1] : [1, 0], 'what Chrome shows is what is reported');
      assert.ok(mates.every(mate => mate.windowId === (moves ? W + 1 : W) && mate.groupId === travel));
      assert.equal(tabs.filter(tab => tab.windowId === W + 1).length, moves ? mates.length : 0);
    } finally {
      provider.restore();
    }
  }
}));

test("a rule's new colour is neither given to nor recorded for a group that left the window", async () => {
  for (const moves of [false, true]) {
    const { tabs, groups, session } = groupedPair(844);
    await chrome.tabGroups.update(41, { title: 'Acme', color: 'blue' });
    tabs[2].groupId = 43;
    const ruled = tabs.slice(0, 2);
    const { query } = chrome.tabGroups;
    let reads = 0;
    chrome.tabGroups.query = async details => {
      const found = await query(details);
      if (moves && reads++ === 0) {
        for (const tab of ruled) tab.windowId = 845;
        groups.get(41).windowId = 845;
      }
      return found;
    };
    await placeUpkeepOnStrip([{ name: 'Acme', color: 'red', kind: 'rule', locked: true, tabIds: ruled.map(tab => tab.id) }], [], 844, {
      placements: ruled.map(tab => [tab.id, 41, 'address', 'title']), updates: [{ from: ['Acme', 'blue'], to: ['Acme', 'red'] }]
    });
    assert.equal(groups.get(41).color, moves ? 'blue' : 'red');
    assert.equal(Object.keys(session).some(key => key.includes('expected') && key.endsWith('41')), !moves);
  }
});

test('a By site category cleanup that Chrome refuses entirely keeps the stored model plan', { timeout: 20000 }, async () => {
  const W = 810;
  const tabs = makeTabs(W, 81000);
  installBrowser(tabs);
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
    const browser = installBrowser(tabs);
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
  const browser = installBrowser(tabs);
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
  installBrowser(tabs);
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
  const browser = installBrowser(tabs);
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
  const browser = installBrowser(tabs);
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
    const browser = installBrowser(tabs);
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

test('Auto-collapse leaves the group with the active tab open, also when its title is refused at first', async () => {
  const W = 857;
  const tabs = makeTabs(W, 85700);
  const browser = installBrowser(tabs);
  dragDuring('tabGroups', 'update', 1);
  await quiet(() => executeTabGrouping(W, { ...OFFLINE, collapseGroupsOnCreation: true }));
  const open = tabs[0].groupId;
  const others = [...browser.groups.values()].filter(group => group.id !== open);
  assert.equal(browser.groups.get(open).collapsed, false);
  assert.ok(others.length > 0 && others.every(group => group.collapsed === true));
});

test('both halves of a split view go to one group: that of a rule, else of the active half, else of the left one', async () => {
  // Tab 1 is about coding and tab 2 about travel.
  for (const [W, active, rule, home] of [[834, 2, false, 3], [835, 7, false, 0], [836, 2, true, 1]]) {
    const tabs = makeTabs(W, W * 100);
    tabs.forEach((tab, index) => { tab.active = index === active; });
    tabs[1].splitViewId = tabs[2].splitViewId = 5;
    const browser = installBrowser(tabs);
    if (rule) {
      await LearningCache.ensureSchema();
      browser.local[LearningCache.STORAGE_KEY] = [{
        pattern: `${new URL(tabs[1].url).hostname.replace(/^www\./, '')}/*`, category: 'Acme', color: 'red', source: 'manual_rule', confidence: 1, userOverride: true
      }];
    }
    const provider = installProvider();
    try {
      const result = await executeTabGrouping(W, OPENAI);
      assert.equal(result.source, 'cloud-plan');
      assert.equal(tabs[1].groupId, tabs[2].groupId);
      assert.equal(tabs[1].groupId, tabs[home].groupId);
      assert.equal(titleOf(browser, tabs[1]), rule ? 'Acme' : home === 3 ? 'Japan Holiday' : 'Side Project');
      assert.equal(result.groups.flatMap(group => group.tabIds).length, tabs.length, 'each tab is in one group');
    } finally {
      provider.restore();
    }
  }
});

test('upkeep and a late plan place the halves of a split view together', async () => {
  const W = 837;
  const tabs = makeTabs(W, 83700, { count: 40 });
  installBrowser(tabs);
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const travel = tabs[2].groupId;
    const coding = addTab(tabs, 83790, 'React hooks reference testing guide');
    const trip = addTab(tabs, 83791, 'Kyoto hotel deals in autumn');
    tabs[0].active = false;
    trip.active = true;
    coding.splitViewId = trip.splitViewId = 9;
    const result = await executeTabGrouping(W, OPENAI);
    assert.equal(result.source, 'plan-upkeep');
    assert.deepEqual([coding.groupId, trip.groupId], [travel, travel]);
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }

  const late = makeTabs(838, 83800);
  installBrowser(late);
  late[1].splitViewId = late[2].splitViewId = 5;
  let release;
  const held = installProvider({ gate: new Promise(resolve => { release = resolve; }) });
  try {
    await executeTabGrouping(838, OPENAI, { budgetMs: 300 });
    assert.equal(late[1].groupId, late[2].groupId, 'the local result');
    release();
    assert.ok(await waitFor(async () => Boolean(await getPlanOffer(838, { verify: true, settings: OPENAI }))));
    assert.equal((await applyPlanOffer(838, OPENAI)).success, true);
    assert.equal(late[1].groupId, late[2].groupId, 'the late plan');
    assert.notEqual(late[1].groupId, -1);
  } finally {
    release();
    held.restore();
  }
});

test('a tab the person moved to another group stays there when the unchanged window is cleaned up again', async () => {
  for (const [W, settings] of [[841, OFFLINE], [842, OPENAI], [843, { ...OFFLINE, groupingStrategy: 'site' }]]) {
    const tabs = makeTabs(W, W * 100);
    // One site for the two tabs about React, so By site category groups them as well.
    tabs[0].url = 'https://mail.google.com/mail/first';
    tabs[4].url = 'https://mail.google.com/mail/second';
    const browser = installBrowser(tabs);
    const provider = installProvider();
    try {
      await executeTabGrouping(W, settings);
      const target = tabs[2].groupId;
      assert.equal(tabs[0].groupId, tabs[4].groupId);
      assert.notEqual(tabs[0].groupId, target);

      tabs[0].groupId = target;
      browser.groups.get(target).title = 'Lisbon';
      const strip = tabs.map(tab => tab.groupId);
      tabs.push({ ...tabs[1], id: W * 100 + 90, index: 8, groupId: -1 });
      const [grouped, updated] = [browser.calls.group.length, browser.calls.update.length];
      const result = await executeTabGrouping(W, settings);
      assert.equal(result.source, 'kept-changes');
      assert.equal(result.duplicateTabsClosed, 1);
      assert.equal(result.outcome, 'complete');
      assert.ok(result.groups.find(group => group.name === 'Lisbon').tabIds.includes(tabs[0].id));
      assert.equal(browser.local.foldnex_last_run.source, 'kept-changes');

      const again = await executeTabGrouping(W, settings);
      assert.equal(again.source, 'kept-changes');
      assert.equal(again.outcome, 'unchanged');
      assert.deepEqual(tabs.map(tab => tab.groupId), strip);
      assert.deepEqual([browser.calls.group.length, browser.calls.update.length], [grouped, updated], 'nothing is grouped or renamed');

      // After Ungroup there is no arrangement to keep; By task still has it as its result.
      await ungroupAllTabs(W);
      const restored = await executeTabGrouping(W, settings);
      assert.equal(restored.source, settings.groupingStrategy === 'site' ? 'site-category' : 'exact-cache');
      assert.ok(tabs.every(tab => tab.groupId !== -1));
      if (settings.groupingStrategy !== 'site') assert.equal(tabs[0].groupId, tabs[2].groupId);
      assert.equal(provider.requests.length, settings === OPENAI ? 1 : 0);
    } finally {
      provider.restore();
    }
  }
});

test('new tabs join the groups as the person rearranged them, with no request', async () => {
  const W = 844;
  const tabs = makeTabs(W, 84400, { count: 20 });
  installBrowser(tabs);
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const [coding, travel] = [tabs[0].groupId, tabs[2].groupId];
    tabs[4].groupId = travel;
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'kept-changes');
    const added = addTab(tabs, 84490, 'Kyoto hotel deals in autumn');
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'plan-upkeep');
    assert.deepEqual([tabs[0].groupId, tabs[4].groupId, added.groupId], [coding, travel, travel]);
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('a tab without a group, a group made by hand, a cleanup by site in between or a fresh cleanup keeps no rearranged strip', async () => {
  const cases = [
    [845, tabs => { tabs[1].groupId = -1; }],
    [846, tabs => chrome.tabs.group({ tabIds: [tabs[1].id], createProperties: { windowId: 846 } })],
    [847, () => executeTabGrouping(847, { ...OPENAI, groupingStrategy: 'site' })],
    [848, () => {}, { fresh: true }]
  ];
  for (const [W, change, options] of cases) {
    const tabs = makeTabs(W, W * 100);
    installBrowser(tabs);
    const provider = installProvider();
    try {
      await executeTabGrouping(W, OPENAI);
      tabs[0].groupId = tabs[2].groupId;
      await change(tabs);
      const result = await executeTabGrouping(W, OPENAI, options);
      assert.equal(result.source, options ? 'cloud-plan' : 'exact-cache', `window ${W}`);
      assert.equal(tabs[0].groupId, tabs[1].groupId);
      assert.notEqual(tabs[0].groupId, tabs[2].groupId);
    } finally {
      provider.restore();
    }
  }
});

test('a fresh plan that Chrome refused in part is finished by the next click, and is not taken for the person\'s own arrangement', async () => {
  const W = 849;
  const tabs = makeTabs(W, 84900, { count: 12 });
  const browser = installBrowser(tabs);
  let answer = topicFolders;
  const provider = installProvider({ answer: rows => answer(rows) });
  try {
    await executeTabGrouping(W, OPENAI);
    // The first tab changes group, and tabs 1 and 9 get a group of their own.
    answer = () => ({ folders: [
      { name: 'Side Project', ids: [4, 5, 8] }, { name: 'Japan Holiday', ids: [0, 2, 3, 6, 7, 10, 11] }, { name: 'Alpha Project', ids: [1, 9] }
    ] });
    const group = chrome.tabs.group;
    chrome.tabs.group = async details => {
      if (details.tabIds.includes(tabs[1].id)) throw new Error('Synthetic refusal');
      return group(details);
    };
    const partial = await quiet(() => executeTabGrouping(W, OPENAI, { fresh: true }));
    assert.equal(partial.outcome, 'partial');
    assert.equal(tabs[0].groupId, tabs[2].groupId);
    assert.equal(tabs[1].groupId, tabs[4].groupId);

    chrome.tabs.group = group;
    const next = await executeTabGrouping(W, OPENAI);
    assert.equal(next.outcome, 'complete');
    assert.deepEqual([0, 1, 4, 9].map(index => titleOf(browser, tabs[index])), ['Japan Holiday', 'Alpha Project', 'Side Project', 'Alpha Project']);
    assert.equal(provider.requests.length, 2);
  } finally {
    provider.restore();
  }
});

test('new tabs that Chrome refuses are reported and tried again by the next click, without moving a tab the person moved', async () => {
  const W = 850;
  const tabs = makeTabs(W, 85000, { count: 40 });
  const browser = installBrowser(tabs);
  const provider = installProvider();
  const refuse = ids => {
    const group = chrome.tabs.group;
    chrome.tabs.group = async details => {
      if (details.tabIds.some(id => ids.includes(id))) throw new Error('Synthetic refusal');
      return group(details);
    };
    return () => { chrome.tabs.group = group; };
  };
  const run = () => browser.local.foldnex_last_run;
  try {
    await executeTabGrouping(W, OPENAI);
    const [coding, travel] = [tabs[0].groupId, tabs[2].groupId];
    tabs[4].groupId = travel;
    const added = [85090, 85091].map(id => addTab(tabs, id, 'React hooks reference testing guide'));
    const stranger = addTab(tabs, 85092, 'Sourdough starter hydration');

    let allow = refuse([...added, stranger].map(tab => tab.id));
    const failed = await quiet(() => executeTabGrouping(W, OPENAI));
    assert.equal(failed.source, 'plan-upkeep');
    assert.deepEqual([failed.outcome, failed.upkeepFailed, failed.upkeepAttached], ['failed', 3, 0]);
    assert.match(describeResult('cleanup', failed).text, /3 new tabs could not be added\./);
    assert.deepEqual([run().outcome, run().tabsGrouped, run().tabsUnplaced], ['failed', 40, 3]);
    allow();

    allow = refuse([stranger.id]);
    const partial = await quiet(() => executeTabGrouping(W, OPENAI));
    assert.equal(partial.source, 'plan-upkeep');
    assert.deepEqual([partial.outcome, partial.upkeepFailed, partial.upkeepAttached], ['partial', 1, 2]);
    assert.deepEqual(added.map(tab => tab.groupId), [coding, coding]);
    allow();

    const complete = await executeTabGrouping(W, OPENAI);
    assert.deepEqual([complete.outcome, complete.upkeepFailed, complete.upkeepReview], ['complete', 0, 1]);
    assert.equal(titleOf(browser, stranger), 'Review Later');
    assert.equal(run().tabsGrouped, tabs.length);
    assert.equal(tabs[4].groupId, travel, 'the tab the person moved stays there');
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'stored-plan');
    assert.equal(tabs[4].groupId, travel);
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('a new tab that cannot be read just before its placement is read again, and otherwise tried by the next click', async () => {
  const W = 853;
  const tabs = makeTabs(W, 85300, { count: 40 });
  const browser = installBrowser(tabs);
  const provider = installProvider();
  /** Chrome refuses the reads of the new tabs this many times: one by one, or as the window's list read after its groups. */
  const failReads = (ids, times) => {
    const { get, query } = chrome.tabs;
    const { query: queryGroups } = chrome.tabGroups;
    let left = 0;
    const fail = () => { left--; throw new Error('Synthetic read failure'); };
    chrome.tabGroups.query = async details => { const groups = await queryGroups(details); left ||= times; times = 0; return groups; };
    chrome.tabs.get = async id => (left > 0 && ids.includes(id) ? fail() : get(id));
    chrome.tabs.query = async details => (left > 0 ? fail() : query(details));
  };
  const click = async (times = 0, ids = []) => {
    const { tabs: { get, query }, tabGroups: { query: queryGroups } } = chrome;
    try {
      return await quiet(() => executeTabGrouping(W, OPENAI, { onPhase: ({ phase }) => { if (phase === 'placing' && times > 0) failReads(ids, times); } }));
    } finally {
      Object.assign(chrome.tabs, { get, query });
      chrome.tabGroups.query = queryGroups;
    }
  };
  const applied = async () => (await WindowPlanStore.get(W)).applied;
  try {
    await click();
    const first = addTab(tabs, 85390, 'React hooks reference testing guide');
    const once = await click(1, [first.id]);
    assert.deepEqual([once.outcome, once.upkeepAttached, once.upkeepFailed], ['complete', 1, 0]);
    assert.equal(first.groupId, tabs[0].groupId);

    const second = addTab(tabs, 85391, 'React hooks reference testing guide');
    const failed = await click(2, [second.id]);
    assert.deepEqual([failed.source, failed.outcome, failed.upkeepFailed], ['plan-upkeep', 'failed', 1]);
    assert.equal(second.groupId, -1);
    assert.equal((await applied()).tabSet, '', 'the plan is not stored as one that fits this window');

    const next = await click();
    assert.deepEqual([next.outcome, next.upkeepAttached], ['complete', 1]);
    assert.equal(second.groupId, tabs[0].groupId);
    assert.notEqual((await applied()).tabSet, '');
    assert.equal(provider.requests.length, 1);
    assert.equal(browser.calls.pinned.length, 0);
  } finally {
    provider.restore();
  }
});

test('a new tab that cannot be read is work left undone only where it has a place to go', async () => {
  const W = 855;
  // Neither the plan group nor a rule's group is on the strip; only a rule's group is made.
  for (const [kind, refused] of [['folder', false], ['rule', true]]) {
    for (const closes of [false, true]) {
      const tabs = makeTabs(W, 85500, { count: 2 });
      installBrowser(tabs);
      const [fresh, other] = tabs;
      other.groupId = 9000;
      const { query } = chrome.tabs;
      const { query: queryGroups } = chrome.tabGroups;
      let failures = 0;
      chrome.tabGroups.query = async details => { failures ||= 1; return queryGroups(details); };
      chrome.tabs.query = async details => {
        if (failures < 1 || failures > 2) return query(details);
        failures++;
        if (closes && failures === 3) tabs.splice(tabs.indexOf(fresh), 1);
        throw new Error('Synthetic read failure');
      };
      const result = await quiet(() => placeUpkeepOnStrip([{ name: 'Coding', color: 'red', kind, tabIds: [fresh.id] }], [fresh.id], W));
      const left = closes ? [] : [fresh.id];
      assert.deepEqual([result.refused, result.unplaced], [refused ? left : [], left], `${kind}${closes ? ', closed' : ''}`);
    }
  }
});

test('a rule group whose new name Chrome refuses leaves no record, and follows its rule at the next click', async () => {
  const W = 854;
  const tabs = makeTabs(W, 85400, { count: 20 });
  const browser = installBrowser(tabs);
  const provider = installProvider();
  const saveRule = async category => {
    browser.local[LearningCache.STORAGE_KEY] = tabs.slice(0, 2).map(tab => ({
      pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category, color: 'blue', source: 'manual_rule', confidence: 1, userOverride: true
    }));
    await ExactResultCache.clear();
  };
  try {
    await LearningCache.ensureSchema();
    await saveRule('Acme');
    await executeTabGrouping(W, OPENAI);
    const { groupId } = tabs[0];
    const record = `foldnex_expected_group_update_${groupId}`;
    delete browser.session[record];
    await saveRule('ACME');
    const { update } = chrome.tabGroups;
    chrome.tabGroups.update = async () => { throw new Error('Synthetic refusal'); };
    const refused = await quiet(() => executeTabGrouping(W, OPENAI));
    assert.equal(refused.titlesFailed, 1);
    assert.equal(titleOf(browser, tabs[0]), 'Acme');
    assert.equal(browser.session[record], undefined);
    chrome.tabGroups.update = update;
    await executeTabGrouping(W, OPENAI);
    assert.equal(tabs[0].groupId, groupId);
    assert.equal(titleOf(browser, tabs[0]), 'ACME');
  } finally {
    provider.restore();
  }
});

test('a new tab that closes just before upkeep places it does not keep the others out', async () => {
  const W = 851;
  const tabs = makeTabs(W, 85100, { count: 20 });
  installBrowser(tabs);
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const kept = addTab(tabs, 85190, 'React hooks reference testing guide');
    const closed = addTab(tabs, 85191, 'React hooks reference testing guide');
    const group = chrome.tabs.group;
    chrome.tabs.group = async details => {
      if (details.tabIds.includes(closed.id)) {
        tabs.splice(tabs.indexOf(closed), 1);
        throw new Error(`No tab with id: ${closed.id}`);
      }
      return group(details);
    };
    const result = await quiet(() => executeTabGrouping(W, OPENAI));
    assert.deepEqual([result.outcome, result.upkeepFailed, result.upkeepAttached], ['complete', 0, 1]);
    assert.equal(kept.groupId, tabs[0].groupId);
  } finally {
    provider.restore();
  }
});

test('a tab the person took out of its group stays out, also after a kept strip, a refusal and further new tabs', async () => {
  const W = 852;
  const tabs = makeTabs(W, 85200, { count: 40 });
  installBrowser(tabs);
  const provider = installProvider();
  const run = async (id, title) => {
    const added = addTab(tabs, id, title);
    assert.equal((await quiet(() => executeTabGrouping(W, OPENAI))).source, 'plan-upkeep');
    return added;
  };
  try {
    await executeTabGrouping(W, OPENAI);
    const travel = tabs[2].groupId;
    const planned = tabs[8];
    planned.groupId = -1;
    const later = await run(85290, 'React hooks testing guide');
    assert.deepEqual([planned.groupId, later.groupId], [-1, tabs[0].groupId]);

    // The person takes out the tab upkeep placed, whose title then changes by itself.
    later.groupId = -1;
    later.title = '(2) React hooks testing guide';
    const group = chrome.tabs.group;
    chrome.tabs.group = async () => { throw new Error('Synthetic refusal'); };
    const refused = await run(85291, 'Rust borrow checker lifetimes');
    chrome.tabs.group = group;
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'plan-upkeep');
    assert.equal(refused.groupId, tabs[0].groupId, 'the refused tab is tried again');
    assert.deepEqual([planned.groupId, later.groupId], [-1, -1]);

    tabs[4].groupId = travel;
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'kept-changes');
    const last = await run(85292, 'Kyoto hotel deals in autumn');
    assert.deepEqual([planned.groupId, later.groupId, tabs[4].groupId, last.groupId], [-1, -1, travel, travel]);
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('ordinary tabs in the Socials group, dragged there or beside a social tab in a split view, are not new tabs', async () => {
  for (const [W, split] of [[853, false], [854, true]]) {
    const tabs = makeTabs(W, W * 100, { count: 15 });
    const social = addTab(tabs, W * 100 + 80, 'A post');
    social.url = 'https://x.com/example/status/1';
    const moved = split ? [tabs[14]] : [tabs[4], tabs[8], tabs[12]];
    if (split) social.splitViewId = tabs[14].splitViewId = 7;
    installBrowser(tabs);
    const provider = installProvider();
    try {
      await executeTabGrouping(W, OPENAI);
      if (!split) {
        for (const tab of moved) tab.groupId = social.groupId;
        assert.equal((await executeTabGrouping(W, OPENAI)).source, 'kept-changes');
      }
      const added = addTab(tabs, W * 100 + 90, 'React hooks testing guide');
      assert.equal((await executeTabGrouping(W, OPENAI)).source, 'plan-upkeep');
      assert.equal(added.groupId, tabs[0].groupId);
      assert.ok(moved.every(tab => tab.groupId === social.groupId));
      assert.equal(provider.requests.length, 1);
    } finally {
      provider.restore();
    }
  }
});

test('a tab without a slot is still tried after the person moved another tab', async () => {
  const W = 855;
  const tabs = makeTabs(W, 85500, { count: 40 });
  installBrowser(tabs);
  const provider = installProvider({
    answer: rows => ({ folders: Array.from({ length: 10 }, (_, index) => ({ name: `Topic ${'ABCDEFGHIJ'[index]}`, ids: rows.map(([id]) => id).filter(id => id % 10 === index) })) })
  });
  try {
    await executeTabGrouping(W, OPENAI);
    assert.equal(new Set(tabs.map(tab => tab.groupId)).size, 10);
    addTab(tabs, 85590, 'Sourdough starter hydration');
    assert.equal((await executeTabGrouping(W, OPENAI)).unplacedTabs, 1);
    tabs[0].groupId = tabs[1].groupId;
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'kept-changes');
    addTab(tabs, 85591, 'Municipal swimming timetable');
    const result = await executeTabGrouping(W, OPENAI);
    assert.deepEqual([result.source, result.unplacedTabs], ['plan-upkeep', 2]);
  } finally {
    provider.restore();
  }
});

test('a tab pinned or moved to another window while an earlier group is placed is left alone', async () => {
  for (const [W, change] of [[856, { pinned: true }], [857, { windowId: 9857 }]]) {
    const tabs = makeTabs(W, W * 100);
    const browser = installBrowser(tabs);
    const provider = installProvider();
    const update = chrome.tabGroups.update;
    chrome.tabGroups.update = async (...details) => {
      Object.assign(tabs[3], change);
      return update(...details);
    };
    try {
      const result = await executeTabGrouping(W, OPENAI);
      assert.equal(result.outcome, 'complete');
      assert.equal(browser.calls.group.length, 2);
      assert.ok(browser.calls.group.every(({ tabIds }) => !tabIds.includes(tabs[3].id)));
      assert.equal(tabs[3].groupId, -1);
    } finally {
      provider.restore();
    }
  }
});
