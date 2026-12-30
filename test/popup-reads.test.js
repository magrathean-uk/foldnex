import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore } from '../src/cache-engine.js';
import { executeTabGrouping, getPlanOffer } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, OPENAI, waitFor } from './plan-harness.js';

// Issue #16: the late-plan announcement reuses its own window read, while
// lookups, Apply and closures still read fresh.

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
