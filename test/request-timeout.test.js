// The one time limit on a plan request, on fake timers: it frees a request that
// gets no answer, and one whose answer stalls after the headers arrived.
import assert from 'node:assert/strict';
import test from 'node:test';

import { planWindowWithCloud } from '../src/ai-engine.js';
import { executeTabGrouping } from '../src/grouper.js';
import { readProviderUsageSummary } from '../src/provider-usage.js';
import { installBrowser, installProvider, makeTabs, OPENAI } from './plan-harness.js';

const LIMIT_MS = 30000;
const never = () => new Promise(() => {});
/** One turn of the event loop. Only setTimeout is faked, so this one is real. */
const turn = () => new Promise(resolve => setImmediate(resolve));

async function turnsUntil(check, what) {
  for (let count = 0; count < 500; count++) {
    if (check()) return;
    await turn();
  }
  assert.fail(`never happened: ${what}`);
}

/** Run a cleanup whose own short timers are fake too, a millisecond at a time. */
async function drive(t, cleanup) {
  let settled = false;
  cleanup.then(() => { settled = true; }, () => { settled = true; });
  while (!settled) {
    t.mock.timers.tick(1);
    await turn();
  }
  return cleanup;
}

for (const stall of ['no answer', 'an answer that stalls after its headers']) {
  test(`a plan request with ${stall} ends after 30 seconds and counts as one request`, async t => {
    installBrowser([]);
    const original = globalThis.fetch;
    let sent = 0;
    let reading = 0;
    globalThis.fetch = () => {
      sent++;
      return stall === 'no answer' ? never() : Promise.resolve({ ok: true, status: 200, json() { reading++; return never(); } });
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let ended = null;
      planWindowWithCloud(makeTabs(980, 98000, { count: 2 }), 2, OPENAI)
        .then(value => { ended = { value }; }, error => { ended = { error }; });
      await turnsUntil(() => (stall === 'no answer' ? sent : reading) === 1, 'the request went out');
      t.mock.timers.tick(LIMIT_MS - 1);
      await turn();
      assert.equal(ended, null, 'it may still answer until the limit');
      t.mock.timers.tick(1);
      await turnsUntil(() => ended !== null, 'the request ended');
      assert.equal(ended.error?.message, 'Provider request timed out after 30s');
      const usage = await readProviderUsageSummary();
      assert.deepEqual([usage.calls, usage.unknownUsageCalls], [1, 1]);
      assert.equal(sent, 1);
    } finally {
      globalThis.fetch = original;
    }
  });
}

test('a late plan that never arrives stops holding its window at the limit', async t => {
  installBrowser(makeTabs(981, 98100));
  const provider = installProvider({ gate: never() });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failures = [];
  const cleanup = () => drive(t, executeTabGrouping(981, OPENAI, { budgetMs: 300, onPlanFailed: id => failures.push(id) }));
  try {
    assert.equal((await cleanup()).source, 'plan-pending');
    assert.equal((await cleanup()).planPending, true);
    assert.equal(provider.requests.length, 1, 'the window waits for the request in flight');

    t.mock.timers.tick(LIMIT_MS);
    await turnsUntil(() => failures.length === 1, 'the plan was given up');
    assert.deepEqual(failures, [981]);

    await cleanup();
    assert.equal(provider.requests.length, 2, 'the next cleanup asks again');
    t.mock.timers.tick(LIMIT_MS);
    await turnsUntil(() => failures.length === 2, 'the second plan was given up');
  } finally {
    provider.restore();
  }
});
