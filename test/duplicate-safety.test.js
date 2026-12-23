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
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});

test('rechecks the survivor before each removal', async () => {
  const { tabs, initial } = fixture();
  const remove = chrome.tabs.remove;
  chrome.tabs.remove = async id => {
    await remove(id);
    tabs.find(tab => tab.id === 1).url = 'https://elsewhere.test/';
  };
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 1, refused: 0 });
  assert.deepEqual(tabs.map(tab => tab.id), [1, 3]);
});

test('leaves candidates with a pending navigation or different privacy state', async () => {
  const { tabs, initial } = fixture();
  tabs[1].pendingUrl = 'https://elsewhere.test/';
  tabs[2].incognito = true;
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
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
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
    assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
  }
});

test('preserves originally or currently protected copies and a newly active copy', async () => {
  const { tabs, initial } = fixture();
  initial[1].audible = true;
  tabs[2].active = true;
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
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
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});

test('views named by a bare fragment, and copies with different titles, all stay open', async () => {
  const at = (tabs, values) => values.forEach((value, i) => Object.assign(tabs[i], value));
  for (const values of [
    ['#inbox', '#drafts', '#sent'].map(hash => ({ url: `https://mail.example.test/u/0/${hash}` })),
    ['Chat | Study group', 'Calendar', 'Sign in'].map(title => ({ title }))
  ]) {
    const { tabs, initial } = fixture();
    at(tabs, values);
    at(initial, values);
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
    assert.equal(tabs.length, 3);
  }
});

test('an unread count in front of the title does not hide a copy, but a title that changed meanwhile keeps it', async () => {
  const { tabs, initial } = fixture();
  ['Notes', '(3) Notes', '(12) Notes'].forEach((title, i) => { tabs[i].title = initial[i].title = title; });
  tabs[2].title = 'Edited notes';
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 1, refused: 0 });
  assert.deepEqual(tabs.map(tab => tab.id), [1, 3]);
});

test('a loaded copy outlives an unloaded one, then the last used, then the leftmost', async () => {
  const survivor = async values => {
    const { tabs, initial } = fixture();
    values.forEach((value, i) => { for (const list of [tabs, initial]) Object.assign(list[i], { active: false }, value); });
    await eliminateDuplicateTabs(initial, 7);
    return tabs.map(tab => tab.id);
  };
  assert.deepEqual(await survivor([{ discarded: true, lastAccessed: 9 }, { status: 'unloaded' }, { status: 'complete', lastAccessed: 1 }]), [3]);
  assert.deepEqual(await survivor([{ lastAccessed: 1 }, { lastAccessed: 5 }, { lastAccessed: 3 }]), [2]);
  assert.deepEqual(await survivor([{}, {}, {}]), [1]);
  assert.deepEqual(await survivor([{ discarded: true, pinned: true }, { lastAccessed: 5 }, {}]), [1], 'a pinned copy still comes first');
});

test('a copy that becomes the better one before the close stays open', async () => {
  const { tabs, initial } = fixture();
  for (const list of [tabs, initial]) list[0].active = false;
  // Chrome unloads the chosen survivor after the window was read.
  tabs[0].discarded = true;
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});

test('a close that hangs, answers without closing or is refused is not counted, and ends that page only', { timeout: 10000 }, async () => {
  for (const answer of [() => new Promise(() => {}), async () => {}, async () => { throw new Error('Tabs cannot be edited right now'); }]) {
    const other = [
      { id: 4, windowId: 7, index: 3, url: 'https://example.test/other', incognito: false },
      { id: 5, windowId: 7, index: 4, url: 'https://example.test/other', incognito: false }
    ];
    const { tabs, initial } = fixture(other);
    const remove = chrome.tabs.remove;
    const asked = [];
    chrome.tabs.remove = id => {
      asked.push(id);
      return id === 2 ? answer() : remove(id);
    };
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 1, refused: 1 });
    assert.deepEqual(asked, [2, 5], 'the third copy of the refused page is left alone');
    assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3, 4]);
  }
});
