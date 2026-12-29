import assert from 'node:assert/strict';
import test from 'node:test';
import { eliminateDuplicateTabs, executeTabGrouping } from '../src/grouper.js';
import { describeResult } from '../src/result-text.js';

import { installBrowser, makeTabs } from './plan-harness.js';

function fixture(extra = []) {
  const tabs = [
    { id: 1, windowId: 7, index: 0, active: true, url: 'https://example.test/page', incognito: false },
    { id: 2, windowId: 7, index: 1, url: 'https://example.test/page', incognito: false },
    { id: 3, windowId: 7, index: 2, url: 'https://example.test/page', incognito: false },
    ...extra
  ];
  const initial = tabs.map(tab => ({ ...tab }));
  globalThis.chrome = { tabs: {
    async query({ windowId }) {
      return tabs.filter(tab => (windowId === undefined || tab.windowId === windowId) && !tab.missing).map(tab => ({ ...tab }));
    },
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

test('a copy that is pinned, played or shown between two reads is not closed', async () => {
  for (const change of [{ pinned: true }, { audible: true }, { active: true }, { splitViewId: 4 }]) {
    const { tabs, initial } = fixture();
    tabs.pop();
    initial.pop();
    const [survivor, copy] = tabs;
    const { get, query, remove } = chrome.tabs;
    let reads = 0;
    // The person acts just before the second read.
    const before = read => async argument => {
      if (++reads === 2) {
        if (change.active) survivor.active = false;
        Object.assign(copy, change);
      }
      return read(argument);
    };
    Object.assign(chrome.tabs, { get: before(get), query: before(query) });
    const closedAs = [];
    chrome.tabs.remove = async id => {
      closedAs.push({ ...copy });
      return remove(id);
    };
    await eliminateDuplicateTabs(initial, 7);
    const [key] = Object.keys(change);
    assert.ok(closedAs.every(tab => tab[key] !== change[key]), key);
  }
});

test('a drag that hides the tabs for a moment does not keep a copy open', async () => {
  const { tabs, initial } = fixture();
  const { query } = chrome.tabs;
  let tries = 0;
  chrome.tabs.query = async options => {
    if (++tries < 3) throw new Error('Tabs cannot be queried right now (user may be dragging a tab).');
    return query(options);
  };
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 2, refused: 0 });
  assert.deepEqual(tabs.map(tab => tab.id), [1]);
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
  // With the first copy pinned, the audible one is not simply the copy that stays.
  for (const pinned of [false, true]) {
    const { tabs, initial } = fixture();
    tabs[0].pinned = initial[0].pinned = pinned;
    initial[1].audible = true;
    tabs[2].active = true;
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 0 });
    assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
  }
});

test('a copy that is pinned, starts to play, becomes active, moves away or disappears after the window was read is not closed', async () => {
  const changes = {
    pinned: tabs => { tabs[1].pinned = true; },
    playing: tabs => { tabs[1].audible = true; },
    active: tabs => { tabs[1].active = true; },
    'in another window': tabs => { tabs[1].windowId = 8; },
    gone: tabs => { tabs.splice(1, 1); }
  };
  // A pinned first copy stays the better one, so only the candidate's own state protects it.
  for (const pinned of [false, true]) {
    for (const [name, change] of Object.entries(changes)) {
      const { tabs, initial } = fixture();
      tabs[0].pinned = initial[0].pinned = pinned;
      const asked = [];
      const remove = chrome.tabs.remove;
      chrome.tabs.remove = id => { asked.push(id); return remove(id); };
      change(tabs);
      assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 1, refused: 0 }, name);
      assert.deepEqual(asked, [3], `${name}: only the copy that did not change is closed`);
    }
  }
});

test('copies in another window are neither closed nor counted as the copy that stays', async () => {
  for (const incognito of [false, true]) {
    const page = { url: 'https://example.test/page', incognito };
    // The pinned one would be the copy that stays, were it in this window.
    const { tabs, initial } = fixture([{ id: 4, windowId: 8, index: 0, pinned: true, ...page }, { id: 5, windowId: 8, index: 1, ...page }]);
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 2, refused: 0 });
    assert.deepEqual(tabs.map(tab => tab.id), [1, 4, 5]);

    const single = fixture([{ id: 4, windowId: 8, index: 0, active: true, ...page }]);
    for (const list of [single.tabs, single.initial]) list.splice(1, 2);
    assert.deepEqual(await eliminateDuplicateTabs(single.initial, 7), { closed: 0, refused: 0 });
    assert.deepEqual(single.tabs.map(tab => tab.id), [1, 4]);
  }
});

test('a copy the person closes at the same moment is not counted as closed by Foldnex', async () => {
  const { tabs, initial } = fixture();
  const remove = chrome.tabs.remove;
  chrome.tabs.remove = async id => {
    await remove(id);
    if (id === 2) throw new Error('No tab with id: 2.');
  };
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 1, refused: 0 });
  assert.deepEqual(tabs.map(tab => tab.id), [1]);
});

test('a cleanup keeps every page whose address differs only in its query, path case, final slash, port or host', async () => {
  const addresses = [
    'https://video.example.com/watch?v=one', 'https://video.example.com/watch?v=two', 'https://video.example.com/watch?v=one&t=9',
    'https://video.example.com/watch?t=9&v=one', 'https://video.example.com/watch', 'https://video.example.com/watch/',
    'https://video.example.com/Watch', 'https://video.example.com:8443/watch', 'https://clips.example.com/watch'
  ];
  for (const [windowId, incognito, groupingStrategy] of [[761, false, 'task'], [762, true, 'task'], [763, false, 'site']]) {
    const tabs = makeTabs(windowId, windowId * 100, { count: addresses.length, incognito });
    tabs.forEach((tab, i) => Object.assign(tab, { title: 'Example Video', url: addresses[i] }));
    // The same pages in another window are not copies either.
    const elsewhere = tabs.map(tab => ({ ...tab, id: tab.id + 50, windowId: 769 }));
    const all = [...tabs, ...elsewhere];
    const { calls } = installBrowser(all);
    const settings = { provider: 'offline', groupingStrategy };
    const result = await executeTabGrouping(windowId, settings);
    assert.deepEqual(calls.remove, []);
    assert.equal(result.duplicateTabsClosed, 0);
    assert.ok(elsewhere.every(tab => tab.groupId === -1), 'the other window is left alone');

    // One real copy, to show that this window does close duplicates.
    all.push({ ...tabs[1], id: windowId * 100 + 40, index: addresses.length });
    assert.equal((await executeTabGrouping(windowId, settings)).duplicateTabsClosed, 1);
    assert.deepEqual(calls.remove, [windowId * 100 + 40]);
  }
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

test('a copy that cannot be read after its close is not counted as closed, and no further copy of its page closes', { timeout: 10000 }, async () => {
  const failed = () => { throw new Error('Temporary failure'); };
  const dragged = () => { throw new Error('Tabs cannot be queried right now (user may be dragging a tab).'); };
  const cases = [
    // [name, whether the close works, the failures of `get` and of the list of all windows, the result, the tabs left]
    ['open, one failed read', false, [failed], [], { closed: 0, refused: 1 }, [1, 2, 3]],
    ['open, a short drag', false, [dragged, dragged], [], { closed: 0, refused: 1 }, [1, 2, 3]],
    ['open, no read works', false, [failed], [failed], { closed: 0, refused: 0, unknown: 1 }, [1, 2, 3]],
    ['closed, no read works', true, [failed], [failed], { closed: 0, refused: 0, unknown: 1 }, [1, 3]],
    ['closed, one failed read', true, [failed], [], { closed: 2, refused: 0 }, [1]],
    ['closed, a short drag', true, [dragged, dragged], [dragged], { closed: 2, refused: 0 }, [1]]
  ];
  for (const incognito of [false, true]) {
    for (const [name, closes, gets, lists, expected, left] of cases) {
      const { tabs, initial } = fixture([
        { id: 4, windowId: 8, index: 0, url: 'https://example.test/page' }, { id: 5, windowId: 8, index: 1, url: 'https://example.test/page' }
      ]);
      for (const list of [tabs, initial]) list.forEach(tab => { tab.incognito = incognito; });
      const { get, query, remove } = chrome.tabs;
      const failures = { get: [...gets], list: [...lists] };
      Object.assign(chrome.tabs, {
        async get(id) { failures.get.shift()?.(); return get(id); },
        async query(filter) { if (filter.windowId === undefined) failures.list.shift()?.(); return query(filter); },
        async remove(id) { if (closes) await remove(id); }
      });
      assert.deepEqual(await eliminateDuplicateTabs(initial, 7), expected, name);
      assert.deepEqual(tabs.map(tab => tab.id), [...left, 4, 5], name);
    }
  }
});

test('a copy that moved to another window during its close is still open, not closed', async () => {
  const { tabs, initial } = fixture();
  const { get } = chrome.tabs;
  chrome.tabs.remove = async id => { tabs.find(tab => tab.id === id).windowId = 8; };
  chrome.tabs.get = async () => { chrome.tabs.get = get; throw new Error('Temporary failure'); };
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 1 });
  assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
});

test('a cleanup says of how many copies it does not know whether they closed', async () => {
  for (const [windowId, count] of [[764, 2], [765, 5]]) {
    const tabs = makeTabs(windowId, windowId * 100, { count });
    // Two copies of one page, and in the larger window three tabs to group.
    Object.assign(tabs[1], { url: tabs[0].url, title: tabs[0].title });
    installBrowser(tabs);
    const { query } = chrome.tabs;
    Object.assign(chrome.tabs, {
      async get() { throw new Error('Temporary failure'); },
      async query(filter) { if (filter.windowId === undefined) throw new Error('Temporary failure'); return query(filter); }
    });
    const result = await executeTabGrouping(windowId, { provider: 'offline', groupingStrategy: 'task' });
    assert.deepEqual([result.duplicateTabsClosed, result.duplicateTabsRefused, result.duplicateTabsUnknown], [0, 0, 1]);
    assert.match(describeResult('cleanup', { ...result, expectedClosures: 1 }).text,
      /Closed no duplicate tabs \(1 expected; Chrome did not say whether 1 more closed\)\./);
  }
});

/** The fixture with copy 1 inactive, and tabs.group as in Chrome: a tab that joins a group moves beside it. */
function groupedFixture(values, onGroup = () => {}) {
  const { tabs, initial } = fixture();
  values.forEach((value, i) => { for (const list of [tabs, initial]) Object.assign(list[i], { active: false, groupId: -1 }, value); });
  const joins = [];
  chrome.tabs.group = async ({ groupId, tabIds }) => {
    joins.push([groupId, tabIds]);
    onGroup(tabs);
    for (const id of tabIds) Object.assign(tabs.find(tab => tab.id === id), { groupId, index: 9 });
    return groupId;
  };
  chrome.tabs.ungroup = async ids => { for (const id of ids) tabs.find(tab => tab.id === id).groupId = -1; };
  return { tabs, initial, joins };
}

test('an ungrouped survivor joins the group of the copy that closes', async () => {
  const { tabs, initial, joins } = groupedFixture([{}, { groupId: 5 }, { groupId: 6 }]);
  assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 2, refused: 0 });
  assert.deepEqual(joins, [[5, [1]]], 'once in a group it stays there');
  assert.deepEqual(tabs.map(tab => [tab.id, tab.groupId]), [[1, 5]]);
});

test('a survivor that is grouped or pinned joins nothing, nor does one whose copy is in another or a private window', async () => {
  for (const [values, closed] of [
    [[{ groupId: 4 }, { groupId: 5 }, { groupId: 5 }], 2],
    [[{ pinned: true }, { groupId: 5 }, { groupId: 5 }], 2],
    [[{}, { groupId: 5, windowId: 8 }, { groupId: 6, incognito: true }], 0]
  ]) {
    const { initial, joins } = groupedFixture(values);
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed, refused: 0 });
    assert.deepEqual(joins, []);
  }
});

const THIRD_PAGE = { url: 'https://example.test/third' };
const refuseDrag = () => { throw new Error('Tabs cannot be edited right now (user may be dragging a tab).'); };

test('a copy that changes while the survivor joins its group stays open, and so does one whose group refuses the survivor', { timeout: 20000 }, async () => {
  for (const [change, refused] of [
    [tabs => { tabs[1].active = true; }, 0],
    [tabs => { tabs[1].url = 'https://elsewhere.test/'; }, 0],
    [tabs => { tabs[0].pendingUrl = 'https://elsewhere.test/'; }, 0],
    [refuseDrag, 1]
  ]) {
    const { tabs, initial } = groupedFixture([{}, { groupId: 5 }, THIRD_PAGE], change);
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused });
    assert.deepEqual(tabs.map(tab => tab.id), [1, 2, 3]);
    assert.equal(tabs[0].groupId, -1, 'the survivor is in no group, as before');
  }
});

test('a short drag delays the survivor joining the group, and both copies are read again after it', async () => {
  let tries = 0;
  const waiting = groupedFixture([{}, { groupId: 5 }, THIRD_PAGE], () => { if (++tries < 3) refuseDrag(); });
  assert.deepEqual(await eliminateDuplicateTabs(waiting.initial, 7), { closed: 1, refused: 0 });
  assert.deepEqual(waiting.tabs.map(tab => [tab.id, tab.groupId]), [[1, 5], [3, -1]]);

  const changed = groupedFixture([{}, { groupId: 5 }, THIRD_PAGE], tabs => {
    tabs[1].url = 'https://elsewhere.test/';
    refuseDrag();
  });
  assert.deepEqual(await eliminateDuplicateTabs(changed.initial, 7), { closed: 0, refused: 0 });
  assert.equal(changed.joins.length, 1, 'a pair that no longer matches is not tried again');
  assert.equal(changed.tabs[0].groupId, -1);
});

test('a survivor leaves the group again when its copy stays open, but not when it was grouped before', async () => {
  for (const [before, after] of [[-1, -1], [5, 5]]) {
    const { tabs, initial } = groupedFixture([{ groupId: before }, { groupId: 5 }, THIRD_PAGE]);
    chrome.tabs.remove = async () => {};
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 0, refused: 1 });
    assert.deepEqual(tabs.map(tab => tab.groupId), [after, 5, -1]);
  }
});

test('a refused close takes back only what joined: where the person put a half or the whole group since, it stays', async () => {
  const FOURTH_PAGE = { id: 4, windowId: 7, index: 3, url: 'https://example.test/fourth', incognito: false, active: false, groupId: 5 };
  // Copy 1 and tab 3 share a split view, and copy 2 is in group 5 with tab 4.
  const afterClose = [
    ['nothing changed', () => {}, [-1, 5, -1, 5]],
    ['the split view ended', ([first, , half]) => { first.splitViewId = half.splitViewId = -1; }, [-1, 5, -1, 5]],
    ['the survivor went to another group', ([first, , half]) => { first.splitViewId = half.splitViewId = -1; first.groupId = 6; }, [6, 5, -1, 5]],
    ['the survivor shares a split view with a tab of the group', ([first, , half, other]) => { half.splitViewId = -1; first.splitViewId = other.splitViewId = 9; }, [5, 5, -1, 5]],
    ['the group went to another window', all => all.forEach(tab => { tab.windowId = 8; }), [5, 5, 5, 5]],
    ['the half went to another window and group', ([first, , half]) => { first.splitViewId = half.splitViewId = -1; Object.assign(half, { windowId: 8, groupId: 6 }); }, [-1, 5, 6, 5]]
  ];
  for (const [what, change, groupIds] of [false, true].flatMap(incognito => afterClose.map(([text, ...rest]) => [`${text}${incognito ? ', private' : ''}`, ...rest]))) {
    const { tabs, initial, joins } = groupedFixture([{ splitViewId: 3 }, { groupId: 5 }, { ...THIRD_PAGE, splitViewId: 3 }]);
    tabs.push({ ...FOURTH_PAGE });
    initial.push({ ...FOURTH_PAGE });
    for (const tab of [...tabs, ...initial]) tab.incognito = what.endsWith('private');
    chrome.tabs.remove = async () => { change(tabs); };
    assert.equal((await eliminateDuplicateTabs(initial, 7)).closed, 0, what);
    assert.deepEqual(joins, [[5, [1, 3]]], what);
    assert.deepEqual(tabs.map(tab => tab.groupId), groupIds, what);
  }
});

test('the half that goes along into a group is the one that shares the split view now', async () => {
  for (const incognito of [false, true]) {
    const { tabs, initial, joins } = groupedFixture([{ splitViewId: 3 }, { groupId: 5 }, { ...THIRD_PAGE, splitViewId: 3 }]);
    const other = { id: 4, windowId: 7, index: 3, url: 'https://example.test/fourth', incognito: false, active: false, groupId: -1 };
    // The person put tab 4 in the place of tab 3 after the window was read.
    tabs.push({ ...other, splitViewId: 3 });
    initial.push({ ...other });
    tabs[2].splitViewId = -1;
    for (const tab of [...tabs, ...initial]) tab.incognito = incognito;
    assert.deepEqual(await eliminateDuplicateTabs(initial, 7), { closed: 1, refused: 0 });
    assert.deepEqual(joins, [[5, [1, 4]]]);
    assert.deepEqual(tabs.map(tab => [tab.id, tab.groupId]), [[1, 5], [3, -1], [4, 5]]);
  }
});

test('a tab in a split view is never closed, and is the copy that stays', async () => {
  const split = fixture();
  for (const list of [split.tabs, split.initial]) {
    list[1].splitViewId = 4;
    list[2].splitViewId = -1;
  }
  assert.deepEqual(await eliminateDuplicateTabs(split.initial, 7), { closed: 1, refused: 0 });
  assert.deepEqual(split.tabs.map(tab => tab.id), [1, 2]);

  // Put into a split view after the window was read.
  const late = fixture();
  late.tabs[1].splitViewId = 4;
  assert.deepEqual(await eliminateDuplicateTabs(late.initial, 7), { closed: 1, refused: 0 });
  assert.deepEqual(late.tabs.map(tab => tab.id), [1, 2]);

  const inactive = fixture();
  for (const list of [inactive.tabs, inactive.initial]) {
    list[0].active = false;
    list[0].lastAccessed = 9;
    list[1].splitViewId = 4;
  }
  assert.deepEqual(await eliminateDuplicateTabs(inactive.initial, 7), { closed: 2, refused: 0 });
  assert.deepEqual(inactive.tabs.map(tab => tab.id), [2]);
});
