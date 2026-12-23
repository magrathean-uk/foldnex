import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore } from '../src/cache-engine.js';
import { executeTabGrouping, getPlanOffer } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, OPENAI, waitFor } from './plan-harness.js';

// Issue #16: the late-plan announcement reuses its own window read, while
// lookups, Apply and closures still read fresh.

function countWindowReads(windowId) {
  const real = chrome.tabs.query;
  const counter = { reads: 0, restore: () => { chrome.tabs.query = real; } };
  chrome.tabs.query = async query => {
    if (query?.windowId === windowId) counter.reads++;
    return real.call(chrome.tabs, query);
  };
  return counter;
}

test('announcing a late plan reads the window once, and the offer is still verified', async () => {
  const W = 901;
  installBrowser(makeTabs(W, 90100));
  const provider = installProvider({ delayMs: 300 });
  const counter = countWindowReads(W);
  try {
    const offers = [];
    const result = await executeTabGrouping(W, OPENAI, { budgetMs: 100, onPlanOffer: id => offers.push(id) });
    assert.equal(result.source, 'plan-pending');
    // The window is read again before each group is placed: a tab can be pinned or moved meanwhile.
    const click = counter.reads;
    assert.equal(click, 4 + result.groups.length, 'the click itself, and once for each group');
    assert.ok(await waitFor(async () => offers.length > 0));
    const announcement = counter.reads - click;
    // A popup lookup afterwards reads fresh: one more window read.
    assert.ok(await getPlanOffer(W, { verify: true, settings: OPENAI }));
    assert.equal(counter.reads, click + announcement + 1, 'a lookup always reads the window itself');
    assert.equal(announcement, 1, 'the announcement and its check share one read');
  } finally {
    counter.restore();
    provider.restore();
  }
});

test('a window read supplied to the lookup still drops an offer that no longer fits', async () => {
  const W = 902;
  const tabs = makeTabs(W, 90200);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 200 });
  try {
    const offers = [];
    await executeTabGrouping(W, OPENAI, { budgetMs: 50, onPlanOffer: id => offers.push(id) });
    assert.ok(await waitFor(async () => offers.length > 0));
    const changed = tabs.map((tab, i) => i === 0 ? { ...tab, url: `${tab.url}?changed=1` } : tab);
    assert.equal(await getPlanOffer(W, { verify: true, settings: OPENAI, tabs: changed }), null);
    assert.equal(await PlanOfferStore.get(W), null, 'the stale offer was removed');
  } finally {
    provider.restore();
  }
});

test('a private window is given no offer, although one is stored that would fit', async () => {
  const W = 903;
  const tabs = makeTabs(W, 90300);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 200 });
  try {
    const offers = [];
    await executeTabGrouping(W, OPENAI, { budgetMs: 50, onPlanOffer: id => offers.push(id) });
    assert.ok(await waitFor(async () => offers.length > 0));
    assert.ok(await getPlanOffer(W, { verify: true, settings: OPENAI }), 'the offer fits the ordinary window');
    for (const tab of tabs) tab.incognito = true;
    assert.equal(await getPlanOffer(W, { verify: true, settings: OPENAI }), null);
    assert.ok(await PlanOfferStore.get(W), 'it is the private window that gets none, not a missing offer');
  } finally {
    provider.restore();
  }
});
