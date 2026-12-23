// Auto-group and split views: Chrome keeps both halves in one tab group, so a
// tab that is half of one is not placed by itself.
import assert from 'node:assert/strict';
import test from 'node:test';

import { attachNewTab } from '../src/background-classifier.js';

import { installBrowser, makeTabs } from './plan-harness.js';

const TITLES = ['Kyoto hotel deals', 'Kyoto hotel reviews ryokan', 'Kyoto hotel near station', 'React hooks reference', 'Rust borrow checker', 'Kyoto hotel cheap rooms'];

async function windowWithNewTab(windowId) {
  const tabs = makeTabs(windowId, windowId * 100, { count: TITLES.length });
  tabs.forEach((tab, index) => { tab.title = TITLES[index]; });
  const { calls } = installBrowser(tabs, { liveGroups: true });
  await chrome.storage.sync.set({ provider: 'offline', groupingStrategy: 'task', autoGroupNewTabs: true });
  const groupId = await chrome.tabs.group({ tabIds: tabs.slice(0, 3).map(tab => tab.id) });
  calls.group.length = 0;
  return { calls, groupId, fresh: tabs.at(-1) };
}

test('Auto-group leaves a half of a split view alone and places the tab once the split view ends', async () => {
  const { calls, groupId, fresh } = await windowWithNewTab(811);
  fresh.splitViewId = 4;
  assert.deepEqual(await attachNewTab(fresh.id), { placed: false, reason: 'split' });
  assert.deepEqual(calls.group, []);
  fresh.splitViewId = -1;
  assert.deepEqual(await attachNewTab(fresh.id), { placed: true, groupId });
});

test('a split view made while Auto-group decides keeps the tab where it is', async () => {
  const { calls, fresh } = await windowWithNewTab(812);
  const get = chrome.tabs.get;
  let reads = 0;
  chrome.tabs.get = async id => {
    const tab = await get(id);
    return id === fresh.id && ++reads > 1 ? { ...tab, splitViewId: 4 } : tab;
  };
  assert.deepEqual(await attachNewTab(fresh.id), { placed: false, reason: 'moved' });
  assert.deepEqual(calls.group, []);
});
