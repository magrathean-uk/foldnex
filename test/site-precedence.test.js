// By site category and By task: what rules, Socials and Review Later keep in either strategy.
import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';
import { executeTabGrouping } from '../src/grouper.js';
import { REVIEW_GROUP_LIMIT } from '../src/site-clusterer.js';
import { installBrowser, makeTabs } from './plan-harness.js';

const settingsFor = groupingStrategy => ({ provider: 'offline', groupingStrategy });
const STRATEGIES = ['site', 'task'];

/** A window with these addresses, the first tab active, and rules as [host, group name, colour]. */
function openWindow(windowId, urls, rules = []) {
  const tabs = makeTabs(windowId, windowId * 100, { count: urls.length });
  urls.forEach((url, index) => { tabs[index].url = url; });
  const browser = installBrowser(tabs);
  browser.local.foldnex_learning_schema_version = 2;
  browser.local[LearningCache.STORAGE_KEY] = rules.map(([host, category, color]) => ({
    pattern: `${host}/*`, category, color, source: 'manual_rule', confidence: 1, userOverride: true
  }));
  const groupOf = tab => browser.groups.get(tab.groupId);
  /** Title and colour of each group on the strip, by its leftmost tab. */
  const strip = () => [...new Set(tabs.map(tab => tab.groupId))].filter(id => id !== -1).map(id => [browser.groups.get(id).title, browser.groups.get(id).color]);
  return { tabs, browser, groupOf, strip };
}

function pair(tabs, active) {
  tabs.forEach(tab => { tab.active = tab === active; });
  tabs[0].splitViewId = tabs[1].splitViewId = 5;
}

const CODE = 'https://github.com/sample/project';
const CODE_GROUP = 'Code & Repositories';
const SOCIAL = 'https://www.reddit.com/r/sample/';
const RULED = 'https://wiki.example.com/page';

test('both halves of a split view go where a rule or Socials puts one of them, also beside an active half', async () => {
  let W = 860;
  for (const strategy of STRATEGIES) {
    for (const [owned, rules, title] of [[RULED, [['wiki.example.com', 'Acme', 'red']], 'Acme'], [SOCIAL, [], 'Socials']]) {
      // The owned half on the left and on the right; the other half is the active one.
      for (const left of [true, false]) {
        const { tabs, groupOf } = openWindow(++W, [...(left ? [owned, CODE] : [CODE, owned]), CODE, CODE, owned], rules);
        pair(tabs, tabs[left ? 1 : 0]);
        const what = `${strategy}, ${title}, ${left ? 'left' : 'right'}`;
        const result = await executeTabGrouping(W, settingsFor(strategy));
        assert.equal(tabs[0].groupId, tabs[1].groupId, what);
        assert.equal(groupOf(tabs[0]).title, title, what);
        assert.equal(tabs[4].groupId, tabs[0].groupId, what);
        assert.equal(result.groups.flatMap(group => group.tabIds).length, tabs.length, `${what}: each tab is in one group`);
      }
    }
  }
});

test('By site category: a tab beside a rule\'s tabs in one category does not count as the rule\'s own', async () => {
  // The rule "Email" shares the group of the Email category with the active half, which no rule names.
  const { tabs, groupOf } = openWindow(880, ['https://mail.google.com/mail/first', RULED, 'https://notes.example.com/a', CODE],
    [['notes.example.com', 'Email', 'green'], ['wiki.example.com', 'Acme', 'red']]);
  pair(tabs, tabs[0]);
  await executeTabGrouping(880, settingsFor('site'));
  assert.deepEqual([groupOf(tabs[0]).title, groupOf(tabs[1]).title, groupOf(tabs[2]).title], ['Acme', 'Acme', 'Email']);
});

test('By site category: a rule deleted while the cleanup runs no longer decides where a split view goes', async () => {
  const { tabs, browser, groupOf } = openWindow(884, ['https://mail.google.com/mail/first', CODE], [['github.com', 'Acme', 'red']]);
  pair(tabs, tabs[0]);
  const { classifyExplicit } = LearningCache;
  let reads = 0;
  LearningCache.classifyExplicit = async function (...args) {
    if (++reads === 2) browser.local[LearningCache.STORAGE_KEY] = [];
    return classifyExplicit.apply(this, args);
  };
  try {
    await executeTabGrouping(884, settingsFor('site'));
  } finally {
    LearningCache.classifyExplicit = classifyExplicit;
  }
  assert.equal(reads, 2);
  assert.deepEqual(tabs.map(tab => groupOf(tab).title), ['Email', 'Email']);
});

test('By site category: without a rule or a social half, the active half still decides', async () => {
  const { tabs, groupOf } = openWindow(881, [CODE, 'https://mail.google.com/mail/first', CODE, 'https://mail.google.com/mail/second']);
  pair(tabs, tabs[1]);
  await executeTabGrouping(881, settingsFor('site'));
  assert.deepEqual(tabs.map(tab => groupOf(tab).title), ['Email', 'Email', CODE_GROUP, 'Email']);
});

test('By site category: every Review Later batch is grey, in strip order', async () => {
  const single = index => `https://www.lone-${'abcdefghijklmnopqrstuvwxyz'[index]}.example-${index}.com/page`;
  const urls = Array.from({ length: 2 * REVIEW_GROUP_LIMIT + 1 }, (_, index) => single(index));
  const { strip } = openWindow(882, [...urls, CODE]);
  const result = await executeTabGrouping(882, settingsFor('site'));
  assert.deepEqual(result.groups.map(group => group.tabIds.length), [REVIEW_GROUP_LIMIT, REVIEW_GROUP_LIMIT, 1, 1]);
  assert.deepEqual(strip().slice(0, 3), [['Review Later · 1', 'grey'], ['Review Later · 2', 'grey'], ['Review Later · 3', 'grey']]);
  assert.equal(strip()[3][0], CODE_GROUP);

  // By task has one Review Later group, in the same grey.
  const task = openWindow(883, urls.map((url, index) => (index < 3 ? CODE : url)));
  task.tabs.forEach((tab, index) => { tab.title = index < 3 ? 'Sample project build log' : `Lonely ${'abcdefghijklmnopqrstuvwxyz'[index].repeat(5)}`; });
  await executeTabGrouping(883, settingsFor('task'));
  assert.deepEqual(task.strip().filter(([title]) => title.startsWith('Review Later')), [['Review Later', 'grey']]);
});

test('the source of a social page is in Socials in either strategy, unless a rule names the page', async () => {
  let W = 890;
  for (const strategy of STRATEGIES) {
    for (const rules of [[], [['reddit.com', 'Acme', 'red']]]) {
      const { tabs, groupOf } = openWindow(++W, [CODE, `view-source:${SOCIAL}`, 'https://x.com/sample', CODE], rules);
      await executeTabGrouping(W, settingsFor(strategy));
      assert.equal(groupOf(tabs[1]).title, rules.length > 0 ? 'Acme' : 'Socials', strategy);
      assert.equal(groupOf(tabs[2]).title, 'Socials', strategy);
      assert.equal(groupOf(tabs[1]).color, rules.length > 0 ? 'red' : 'blue', strategy);
    }
  }
});

test('By site category in a private window: Socials keeps a split view, and no rule is read', async () => {
  const { tabs, browser, groupOf } = openWindow(895, [CODE, SOCIAL, CODE], [['github.com', 'Acme', 'red']]);
  tabs.forEach(tab => { tab.incognito = true; });
  pair(tabs, tabs[0]);
  await executeTabGrouping(895, settingsFor('site'));
  assert.deepEqual(tabs.map(tab => groupOf(tab).title), ['Socials', 'Socials', CODE_GROUP]);
  assert.deepEqual(browser.writes.local, []);
});
