// What a cleanup does with tabs that close, move, get pinned or open another
// page while the model is answering or Chrome is asked to group them. The
// checks read the strip, because result.groups can show the plan instead.
import assert from 'node:assert/strict';
import test from 'node:test';

import { applyPlanOffer, executeTabGrouping, getPlanOffer } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, OPENAI, topicFolders, waitFor } from './plan-harness.js';

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };
const CODING = 'Side Project';
const TRAVEL = 'Japan Holiday';
/** The groups of the eight tabs of makeTabs when nothing changes meanwhile. */
const PLANNED = [CODING, CODING, TRAVEL, TRAVEL, CODING, CODING, TRAVEL, TRAVEL];

const quiet = async fn => {
  const saved = { warn: console.warn, error: console.error };
  console.warn = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, saved); }
};

/** The title of each tab's group, or null, in the order of `tabs`. */
const strip = (tabs, browser) => tabs.map(tab => (tab.groupId === -1 ? null : browser.groups.get(tab.groupId).title));

const WAITING = {
  'nothing changes': { change() {}, expected: PLANNED },
  'a tab closes': {
    change: tabs => { tabs.splice(1, 1); },
    expected: PLANNED.toSpliced(1, 1)
  },
  'a tab moves to another window': {
    change: tabs => { tabs[1].windowId = 999; },
    expected: PLANNED.with(1, null),
    check: tabs => assert.equal(tabs[1].windowId, 999, 'it is not pulled back')
  },
  'a tab is pinned': {
    change: tabs => { tabs[1].pinned = true; },
    expected: PLANNED.with(1, null),
    check: tabs => assert.equal(tabs[1].pinned, true)
  },
  'a tab is opened': {
    change: tabs => { tabs.push({ ...makeTabs(tabs[0].windowId, tabs[0].id + 90, { count: 1 })[0], index: 8, active: false }); },
    expected: [...PLANNED, null]
  }
};

for (const [index, [name, { change, expected, check }]] of Object.entries(WAITING).entries()) {
  test(`while the model is answering, ${name}`, async () => {
    const W = 771 + index;
    const tabs = makeTabs(W, W * 100);
    const browser = installBrowser(tabs);
    const provider = installProvider({ answer: rows => { change(tabs); return topicFolders(rows); } });
    try {
      const result = await executeTabGrouping(W, OPENAI);
      assert.equal(result.source, 'cloud-plan');
      assert.equal(result.outcome, 'complete');
      assert.equal(provider.requests.length, 1);
      assert.deepEqual(strip(tabs, browser), expected);
      check?.(tabs);
      assert.deepEqual(browser.calls.pinned, [], 'no pinned tab reaches a group');
      assert.deepEqual(browser.calls.remove, []);
    } finally {
      provider.restore();
    }
  });
}

test('a tab that opens another page while the model is answering is placed for its new page by the next cleanup', async () => {
  const W = 779;
  const tabs = makeTabs(W, W * 100, { count: 20 });
  const browser = installBrowser(tabs);
  let asked = 0;
  const provider = installProvider({
    answer: rows => {
      if (++asked === 1) Object.assign(tabs[0], { title: 'Kyoto hotel deals in autumn', url: 'https://www.opened-page.com/kyoto' });
      return topicFolders(rows);
    }
  });
  try {
    // The plan was made for the page the tab showed when the request went out.
    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'cloud-plan');
    const others = strip(tabs, browser).slice(1);
    assert.equal(strip(tabs, browser)[0], CODING);

    assert.equal((await executeTabGrouping(W, OPENAI)).source, 'plan-upkeep');
    assert.equal(strip(tabs, browser)[0], TRAVEL);
    assert.deepEqual(strip(tabs, browser).slice(1), others, 'no other tab moves');
    assert.equal(provider.requests.length, 1, 'with no second request');
  } finally {
    provider.restore();
  }
});

test('a pinned tab is not sent, not grouped and stays pinned, with every engine, By site category and Apply', async () => {
  const withPinned = W => {
    const tabs = makeTabs(W, W * 100);
    tabs[0].pinned = true;
    return tabs;
  };
  const check = (tabs, browser) => {
    assert.deepEqual([tabs[0].pinned, tabs[0].groupId], [true, -1]);
    assert.deepEqual(browser.calls.pinned, []);
    assert.ok(tabs.slice(1).every(tab => tab.groupId !== -1), 'the other tabs are grouped');
  };
  const provider = installProvider();
  try {
    for (const [W, settings] of [[781, OPENAI], [782, OFFLINE], [783, { ...OFFLINE, groupingStrategy: 'site' }]]) {
      const tabs = withPinned(W);
      const browser = installBrowser(tabs);
      const result = await executeTabGrouping(W, settings);
      assert.equal(result.outcome, 'complete');
      check(tabs, browser);
    }
    assert.equal(provider.requests.length, 1);
    assert.equal(provider.requests[0].rows.length, 7);
    assert.ok(!provider.requests[0].user.includes('React hooks reference 0'));
  } finally {
    provider.restore();
  }

  const tabs = withPinned(784);
  const browser = installBrowser(tabs);
  let release;
  const late = installProvider({ gate: new Promise(resolve => { release = resolve; }) });
  try {
    assert.equal((await executeTabGrouping(784, OPENAI, { budgetMs: 300 })).source, 'plan-pending');
    release();
    assert.ok(await waitFor(async () => Boolean(await getPlanOffer(784, { verify: true, settings: OPENAI }))));
    assert.equal((await applyPlanOffer(784, OPENAI)).success, true);
    check(tabs, browser);
    assert.deepEqual(strip(tabs, browser), PLANNED.with(0, null));
  } finally {
    release();
    late.restore();
  }
});

test('when a tab closes, is pinned or moves away just as Chrome is asked to group it, the others still get their group and its name', async () => {
  const cases = {
    closed: { change: tabs => { tabs.splice(1, 1); }, expected: PLANNED.toSpliced(1, 1) },
    // Chrome refuses the call for a reason of its own; the tab is pinned by then.
    pinned: { change: tabs => { tabs[1].pinned = true; throw new Error('Synthetic refusal'); }, expected: PLANNED.with(1, null) },
    moved: { change: tabs => { tabs[1].windowId = 999; throw new Error('Synthetic refusal'); }, expected: PLANNED.with(1, null) }
  };
  let W = 790;
  for (const [name, { change, expected }] of Object.entries(cases)) {
    W++;
    const tabs = makeTabs(W, W * 100);
    const browser = installBrowser(tabs);
    const provider = installProvider();
    const group = chrome.tabs.group;
    let calls = 0;
    chrome.tabs.group = async details => {
      if (++calls === 1) change(tabs);
      return group(details);
    };
    try {
      const result = await quiet(() => executeTabGrouping(W, OPENAI));
      assert.equal(result.outcome, 'complete', name);
      assert.equal(result.groupsCreated, 2, name);
      assert.equal(result.groupsFailed, 0, name);
      assert.deepEqual(strip(tabs, browser), expected, name);
      const coding = tabs.filter((tab, i) => expected[i] === CODING);
      assert.equal(coding.length, 3, name);
      assert.equal(new Set(coding.map(tab => tab.groupId)).size, 1, `${name}: the other three are in one group`);
      assert.deepEqual(browser.calls.pinned, [], name);
      if (name === 'moved') assert.equal(tabs[1].windowId, 999);
    } finally {
      provider.restore();
    }
  }
});
