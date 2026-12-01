import assert from 'node:assert/strict';
import test from 'node:test';
import { eliminateDuplicateTabs } from '../src/grouper.js';

function fixture(extra = []) {
  const tabs = [
    { id: 1, windowId: 7, index: 0, active: true, url: 'https://example.test/page', incognito: false },
    { id: 2, windowId: 7, index: 1, url: 'https://example.test/page', incognito: false },
    { id: 3, windowId: 7, index: 2, url: 'https://example.test/page', incognito: false },
    ...extra
  ];
  const initial = tabs.map(tab => ({ ...tab }));
  globalThis.chrome = { tabs: {
    async get(id) {
      const tab = tabs.find(item => item.id === id);
      if (!tab) throw new Error('tab missing');
      return { ...tab };
    },
    async remove(id) {
      tabs.splice(tabs.findIndex(item => item.id === id), 1);
    }
  } };
  return { tabs, initial };
}

test('preserves every pinned and audible duplicate', async () => {
  const { tabs, initial } = fixture();
  tabs[0].pinned = initial[0].pinned = true;
  tabs[1].pinned = initial[1].pinned = true;
  tabs[2].audible = initial[2].audible = true;
  assert.equal(await eliminateDuplicateTabs(initial, 7), 0);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});

test('rechecks the survivor before each removal', async () => {
  const { tabs, initial } = fixture();
  const remove = chrome.tabs.remove;
  chrome.tabs.remove = async id => {
    await remove(id);
    tabs.find(tab => tab.id === 1).url = 'https://elsewhere.test/';
  };
  assert.equal(await eliminateDuplicateTabs(initial, 7), 1);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 3]);
});

test('leaves candidates with a pending navigation or different privacy state', async () => {
  const { tabs, initial } = fixture();
  tabs[1].pendingUrl = 'https://elsewhere.test/';
  tabs[2].incognito = true;
  assert.equal(await eliminateDuplicateTabs(initial, 7), 0);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});

test('preserves a duplicate when its survivor moves, disappears, or starts navigating', async () => {
  for (const change of [
    tab => { tab.windowId = 8; },
    tab => { tab.pendingUrl = 'https://another.test/'; },
    tab => { tab.missing = true; }
  ]) {
    const { tabs, initial } = fixture();
    change(tabs[0]);
    const get = chrome.tabs.get;
    chrome.tabs.get = async id => {
      if (tabs.find(tab => tab.id === id)?.missing) throw new Error('tab missing');
      return get(id);
    };
    assert.equal(await eliminateDuplicateTabs(initial, 7), 0);
    assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
  }
});

test('preserves originally or currently protected copies and a newly active copy', async () => {
  const { tabs, initial } = fixture();
  initial[1].audible = true;
  tabs[2].active = true;
  assert.equal(await eliminateDuplicateTabs(initial, 7), 0);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});

test('a pending-only copy cannot replace the last committed copy', async () => {
  const { tabs, initial } = fixture();
  for (const tab of [tabs[0], initial[0]]) {
    tab.active = false;
    tab.pendingUrl = tab.url;
    delete tab.url;
  }
  tabs[2].url = initial[2].url = 'https://elsewhere.test/';
  assert.equal(await eliminateDuplicateTabs(initial, 7), 0);
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});
