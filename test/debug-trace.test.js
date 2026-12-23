// A file of its own: whether tracing is on is asked once per process, and every
// other test runs without a development install.
import assert from 'node:assert/strict';
import test from 'node:test';

import { executeTabGrouping } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, OPENAI, sleep, waitFor } from './plan-harness.js';

test('an unpacked install writes a development trace of an ordinary cleanup, and none of a private one', async () => {
  const isTrace = key => key.startsWith('foldnex_debug_trace');
  const log = console.log;
  console.log = () => {};
  const provider = installProvider();
  try {
    for (const settings of [OPENAI, { provider: 'offline', groupingStrategy: 'task' }, { provider: 'offline', groupingStrategy: 'site' }]) {
      const hidden = installBrowser(makeTabs(751, 75100, { incognito: true }));
      chrome.management = { async getSelf() { return { installType: 'development' }; } };
      assert.ok((await executeTabGrouping(751, settings)).groupsCreated > 0);
      // A trace is written without being awaited.
      await sleep(20);
      assert.deepEqual(hidden.writes, { local: [], session: [] });
    }

    // The same install does trace, so the check above can fail.
    const tabs = makeTabs(752, 75200);
    const { local, writes } = installBrowser(tabs);
    chrome.management = { async getSelf() { return { installType: 'development' }; } };
    await executeTabGrouping(752, OPENAI);
    assert.ok(await waitFor(() => writes.local.some(isTrace)));
    const trace = JSON.stringify(Object.entries(local).filter(([key]) => isTrace(key)));
    for (const tab of tabs) assert.ok(!trace.includes(tab.title) && !trace.includes(new URL(tab.url).hostname), 'counts and times only');
  } finally {
    console.log = log;
    provider.restore();
  }
});
