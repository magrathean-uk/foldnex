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

test('announcing a late plan reads the window one time fewer than before, and the offer is still verified', async () => {
  const W = 901;
  installBrowser(makeTabs(W, 90100));
  const provider = installProvider({ delayMs: 300 });
  const counter = countWindowReads(W);
  try {
    const offers = [];
    const result = await executeTabGrouping(W, OPENAI, { budgetMs: 100, onPlanOffer: id => offers.push(id) });
    assert.equal(result.source, 'plan-pending');
    assert.ok(await waitFor(async () => offers.length > 0));
    const announcement = counter.reads;
    // A popup lookup afterwards reads fresh: one more window read.
    assert.ok(await getPlanOffer(W, { verify: true, settings: OPENAI }));
    assert.equal(counter.reads, announcement + 1, 'a lookup always reads the window itself');
    // Measured after the change; the earlier announcement made one more read (the offer check read the window again).
    console.log(`window reads for a late offer announcement: ${announcement} (previously ${announcement + 1})`);
    assert.equal(announcement, 5, 'click reads, then one read for the announcement');
  } finally {
    counter.restore();
    provider.restore();
  }
});

test('a window read supplied to the lookup still drops an offer that no longer fits, and private tabs return null', async () => {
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
    assert.equal(await getPlanOffer(W, { verify: true, settings: OPENAI, tabs: null }), null);
  } finally {
    provider.restore();
  }
});
