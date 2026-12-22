// Phase 2 confirmation repairs: upkeep when the cap binds, after a drag-out,
// against a hand move during placement, on a strip without plan groups, with
// free slots for a rule or Socials group, and after a rule changed.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ExactResultCache, LearningCache } from '../src/cache-engine.js';
import { executeTabGrouping } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs } from './plan-harness.js';

const OPENAI = { provider: 'openai', openaiApiKey: 'test-only', groupingStrategy: 'task' };

/** A new tab at the end of the strip. */
function addTab(tabs, id, title, url = `https://www.new-${id}.com/page`) {
  const tab = { ...makeTabs(tabs[0].windowId, id, { count: 1 })[0], index: tabs.length, title, url };
  tabs.push(tab);
  return tab;
}

const FOLDER_NAMES = ['Alpha Project', 'Bravo Reading', 'Charlie Trips', 'Delta Kitchen', 'Echo Music',
  'Foxtrot Garden', 'Golf Lessons', 'Hotel Search', 'India Notes', 'Juliet Shopping'];
const tenFolders = rows => ({ folders: FOLDER_NAMES.map((name, i) => ({ name, ids: rows.slice(2 * i, 2 * i + 2).map(([id]) => id) })) });
const groupsOnStrip = tabs => new Set(tabs.map(tab => tab.groupId).filter(id => id !== -1));

test('when the cap binds, upkeep stays local and leaves an unmatched tab and a Socials tab ungrouped', async () => {
  const W = 801;
  const tabs = makeTabs(W, 80100, { count: 20 });
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider({ answer: tenFolders });
  try {
    assert.equal((await executeTabGrouping(W, OPENAI)).groups.length, 10);
    const stranger = addTab(tabs, 80190, 'Sourdough starter hydration');
    const social = addTab(tabs, 80191, 'Friends feed', 'https://www.facebook.com/feed');
    const upkeep = await executeTabGrouping(W, OPENAI);
    assert.equal(provider.requests.length, 1, 'no request: 1 new tab of 21 unlocked');
    assert.equal(upkeep.source, 'plan-upkeep');
    assert.deepEqual([...upkeep.unplacedTabIds].sort(), [stranger.id, social.id]);
    assert.deepEqual([stranger.groupId, social.groupId], [-1, -1]);
    assert.equal(groupsOnStrip(tabs).size, 10, 'no eleventh group');

    // With an empty strip the stored groups return, still within ten groups.
    tabs.forEach(tab => { tab.groupId = -1; });
    const another = addTab(tabs, 80192, 'Bicycle chain lubricant');
    const restored = await executeTabGrouping(W, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.equal(restored.source, 'plan-upkeep');
    assert.equal(groupsOnStrip(tabs).size, 10, 'no eleventh group after Ungroup');
    assert.deepEqual([stranger.groupId, social.groupId, another.groupId], [-1, -1, -1]);
  } finally {
    provider.restore();
  }
});

test('a tab an earlier upkeep placed and the user dragged out is not placed again', async () => {
  const W = 802;
  const tabs = makeTabs(W, 80200, { count: 20 });
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const side = tabs[0].groupId;
    const coding = addTab(tabs, 80290, 'React hooks reference testing guide');
    await executeTabGrouping(W, OPENAI);
    assert.equal(coding.groupId, side, 'the first upkeep places it');

    coding.groupId = -1;
    const stranger = addTab(tabs, 80291, 'Sourdough starter hydration');
    const second = await executeTabGrouping(W, OPENAI);
    assert.equal(second.source, 'plan-upkeep');
    assert.equal(provider.requests.length, 1);
    assert.equal(coding.groupId, -1, 'the dragged-out tab stays out');
    assert.notEqual(stranger.groupId, -1, 'the other new tab is still placed');
  } finally {
    provider.restore();
  }
});

test('a new tab grouped by hand while upkeep reads the groups is left where the user put it', async () => {
  const W = 803;
  const tabs = makeTabs(W, 80300, { count: 20 });
  installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await executeTabGrouping(W, OPENAI);
    const japan = tabs[2].groupId;
    const coding = addTab(tabs, 80390, 'React hooks reference testing guide');
    const query = chrome.tabGroups.query;
    chrome.tabGroups.query = async details => {
      chrome.tabGroups.query = query;
      coding.groupId = japan;
      return query(details);
    };
    const upkeep = await executeTabGrouping(W, OPENAI);
    assert.equal(upkeep.source, 'plan-upkeep');
    assert.equal(coding.groupId, japan, 'the hand move stays');
  } finally {
    provider.restore();
  }
});

test('upkeep reapplies the stored groups only on an empty strip; one unrelated group keeps the old tabs loose', async () => {
  const W = 804;
  const tabs = makeTabs(W, 80400, { count: 20 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider({ answer: tenFolders });
  try {
    await executeTabGrouping(W, OPENAI);
    tabs.forEach(tab => { tab.groupId = -1; });
    const mine = addTab(tabs, 80490, 'Sourdough starter hydration');
    browser.groups.set(9000, { id: 9000, windowId: W, title: 'Mine', color: 'red' });
    mine.groupId = 9000;
    const upkeep = await executeTabGrouping(W, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.equal(upkeep.source, 'plan-upkeep');
    assert.deepEqual([...groupsOnStrip(tabs)], [9000], 'no stored group recreated');
    assert.ok(tabs.slice(0, 20).every(tab => tab.groupId === -1));
  } finally {
    provider.restore();
  }
});

test('with free slots, new social tabs get a Socials group and new tabs of a rule get the rule\'s group', async () => {
  const W = 805;
  const tabs = makeTabs(W, 80500, { count: 30 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  try {
    await LearningCache.ensureSchema();
    browser.local[LearningCache.STORAGE_KEY] = [{ pattern: 'tickets.example.com/*', category: 'Tickets', color: 'red', source: 'manual_rule', confidence: 1, userOverride: true }];
    await executeTabGrouping(W, OPENAI);
    const before = tabs.map(tab => tab.groupId);
    const social = [addTab(tabs, 80590, 'Front page', 'https://www.reddit.com/r/test/'), addTab(tabs, 80591, 'Home', 'https://x.com/home')];
    const ticket = addTab(tabs, 80592, 'Ticket 12', 'https://tickets.example.com/12');
    const upkeep = await executeTabGrouping(W, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.equal(upkeep.source, 'plan-upkeep');
    assert.equal(upkeep.unplacedTabs, 0);
    assert.equal(upkeep.groupsCreated, 2);
    assert.equal(social[0].groupId, social[1].groupId);
    assert.equal(browser.groups.get(social[0].groupId)?.title, 'Socials');
    assert.equal(browser.groups.get(ticket.groupId)?.title, 'Tickets');
    assert.deepEqual(tabs.slice(0, 30).map(tab => tab.groupId), before, 'no other tab moves');
  } finally {
    provider.restore();
  }
});

test('a rule added, renamed, recoloured or deleted after a model plan moves only its own tabs', async () => {
  const W = 806;
  const tabs = makeTabs(W, 80600, { count: 20 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider();
  const host = tab => new URL(tab.url).hostname.replace(/^www\./, '');
  // As Settings saves a rule: the rules change and the exact results are cleared.
  const saveRules = async (category, color, ruled) => {
    browser.local[LearningCache.STORAGE_KEY] = ruled.map(tab => ({ pattern: `${host(tab)}/*`, category, color, source: 'manual_rule', confidence: 1, userOverride: true }));
    await ExactResultCache.clear();
  };
  try {
    await LearningCache.ensureSchema();
    await executeTabGrouping(W, OPENAI);
    const side = tabs[0].groupId;
    const japan = tabs[2].groupId;
    tabs[5].groupId = japan; // by hand

    // Added.
    const ruled = [tabs[0], tabs[1]];
    await saveRules('Acme', 'red', ruled);
    await executeTabGrouping(W, OPENAI);
    const acme = tabs[0].groupId;
    assert.ok(![side, japan, -1].includes(acme));
    assert.equal(tabs[1].groupId, acme);
    assert.deepEqual([browser.groups.get(acme).title, browser.groups.get(acme).color], ['Acme', 'red']);
    assert.deepEqual([tabs[4].groupId, tabs[5].groupId], [side, japan], 'other tabs and hand moves stay');

    // Renamed and recoloured: the live group follows.
    await saveRules('Acme Ltd', 'green', ruled);
    await executeTabGrouping(W, OPENAI);
    assert.deepEqual([tabs[0].groupId, tabs[1].groupId], [acme, acme]);
    assert.deepEqual([browser.groups.get(acme).title, browser.groups.get(acme).color], ['Acme Ltd', 'green']);

    // Deleted: the tabs go back to the plan's group.
    await saveRules('', '', []);
    await executeTabGrouping(W, OPENAI);
    assert.deepEqual([tabs[0].groupId, tabs[1].groupId], [side, side]);
    assert.equal(tabs[5].groupId, japan);
    assert.equal(provider.requests.length, 1, 'no rule change sends a request');
  } finally {
    provider.restore();
  }
});

test('deleting a rule that took over a whole plan group makes that group again for its tabs', async () => {
  const W = 808;
  const tabs = makeTabs(W, 80800, { count: 20 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider({ answer: tenFolders });
  const rule = tab => ({ pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category: 'Acme', color: 'red', source: 'manual_rule', confidence: 1, userOverride: true });
  const title = tab => browser.groups.get(tab.groupId)?.title;
  try {
    await LearningCache.ensureSchema();
    await executeTabGrouping(W, OPENAI);
    const alpha = tabs[0].groupId;
    const others = tabs.slice(2).map(tab => tab.groupId);
    assert.deepEqual([title(tabs[0]), title(tabs[1])], ['Alpha Project', 'Alpha Project']);

    // The rule takes both tabs, so Chrome removes the plan's group.
    browser.local[LearningCache.STORAGE_KEY] = [rule(tabs[0]), rule(tabs[1])];
    await ExactResultCache.clear();
    await executeTabGrouping(W, OPENAI);
    assert.deepEqual([title(tabs[0]), title(tabs[1])], ['Acme', 'Acme']);
    assert.ok(!groupsOnStrip(tabs).has(alpha), 'the plan group is gone');

    browser.local[LearningCache.STORAGE_KEY] = [];
    await ExactResultCache.clear();
    const deleted = await executeTabGrouping(W, OPENAI);
    assert.equal(deleted.source, 'plan-upkeep');
    assert.equal(deleted.groupsCreated, 1);
    assert.equal(deleted.unplacedTabs, 0);
    assert.deepEqual([title(tabs[0]), title(tabs[1])], ['Alpha Project', 'Alpha Project']);
    assert.equal(tabs[1].groupId, tabs[0].groupId);
    assert.deepEqual(tabs.slice(2).map(tab => tab.groupId), others, 'no other tab moves');
    assert.equal(groupsOnStrip(tabs).size, 10);

    // A repeat click keeps them there.
    await executeTabGrouping(W, OPENAI);
    assert.deepEqual([title(tabs[0]), title(tabs[1])], ['Alpha Project', 'Alpha Project']);
    assert.equal(groupsOnStrip(tabs).size, 10);
    assert.equal(provider.requests.length, 1, 'no rule change sends a request');
  } finally {
    provider.restore();
  }
});

test('a rule that takes most of a plan group gets its own group, and one with no free slot waits for one', async () => {
  const W = 807;
  const tabs = makeTabs(W, 80700, { count: 20 });
  const browser = installBrowser(tabs, { liveGroups: true });
  const provider = installProvider({ answer: tenFolders });
  const rule = tab => ({ pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category: 'Acme', color: 'red', source: 'manual_rule', confidence: 1, userOverride: true });
  try {
    await LearningCache.ensureSchema();
    await executeTabGrouping(W, OPENAI);
    const alpha = tabs[0].groupId;
    // One tab of two: ten groups are on the strip, so there is no slot.
    browser.local[LearningCache.STORAGE_KEY] = [rule(tabs[0])];
    await ExactResultCache.clear();
    const full = await executeTabGrouping(W, OPENAI);
    assert.equal(tabs[0].groupId, alpha, 'it stays where it was');
    assert.equal(full.unplacedTabs, 0, 'a tab still in a group is not reported as ungrouped');
    // Both tabs of the group: moving them frees its slot.
    browser.local[LearningCache.STORAGE_KEY] = [rule(tabs[0]), rule(tabs[1])];
    await ExactResultCache.clear();
    await executeTabGrouping(W, OPENAI);
    assert.equal(browser.groups.get(tabs[0].groupId)?.title, 'Acme');
    assert.equal(tabs[1].groupId, tabs[0].groupId);
    assert.equal(groupsOnStrip(tabs).size, 10);
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});
