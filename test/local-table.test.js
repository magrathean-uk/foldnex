// The bundled embedding table in a click's local result: read only when that
// result is built, used when it is loaded in time, and never kept out for long
// when it cannot be read. The result says 'table' only when the table made the
// groups, so these tests use a window in which the local engine keeps it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { loadWindows } from '../eval/lib.mjs';
import { embedWindow, parseTable, resetTableCache, TABLE_PATH, urlWords } from '../src/embedder.js';
import { executeTabGrouping } from '../src/grouper.js';
import { planLocally } from '../src/local-engine.js';

import { installBrowser, installProvider, makeTabs, membership, OPENAI } from './plan-harness.js';

const TABLE_BYTES = fs.readFileSync(new URL(`../${TABLE_PATH}`, import.meta.url));
const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };
const { life, 'b-expat': expat } = await loadWindows();

/** An evaluation window as the tabs of a Chrome window. */
function stripOf(rows, windowId, startId) {
  return makeTabs(windowId, startId, { count: rows.length })
    .map((tab, index) => ({ ...tab, title: rows[index].title, url: rows[index].url }));
}

/** The packaged table behind chrome.runtime.getURL; `gate` holds the read. Returns a restore function. */
function serveTable({ gate = null } = {}) {
  chrome.runtime = { getURL: path => `chrome-extension://foldnex/${path}` };
  const inner = globalThis.fetch;
  const reads = [];
  globalThis.fetch = async (url, options) => {
    if (String(url) === `chrome-extension://foldnex/${TABLE_PATH}`) {
      reads.push(url);
      if (gate) await gate;
      const copy = TABLE_BYTES.buffer.slice(TABLE_BYTES.byteOffset, TABLE_BYTES.byteOffset + TABLE_BYTES.byteLength);
      return { ok: true, status: 200, async arrayBuffer() { return copy; } };
    }
    return inner(url, options);
  };
  return { reads, restore() { globalThis.fetch = inner; } };
}

test('Offline smart mode uses the table when it loads and title words when it cannot be read', async () => {
  resetTableCache();
  installBrowser(stripOf(life, 401, 40100));
  const table = serveTable();
  try {
    const result = await executeTabGrouping(401, OFFLINE);
    assert.equal(result.source, 'offline');
    assert.equal(result.localEmbedding, 'table');
    assert.equal(table.reads.length, 1);
  } finally {
    table.restore();
  }

  resetTableCache();
  installBrowser(makeTabs(402, 40200));
  const result = await executeTabGrouping(402, OFFLINE);
  assert.equal(result.localEmbedding, 'words');
  assert.ok(result.groupsCreated > 0);
});

test('each tab is placed by its own vector from the packaged table, not by title words', async () => {
  resetTableCache();
  const tabs = stripOf(life, 408, 40800);
  installBrowser(tabs);
  const rows = embedWindow(parseTable(TABLE_BYTES), tabs.map(tab => [tab.title, urlWords(tab.url)]), { idf: true, urlWeight: 0.5 });
  const withTable = planLocally(tabs, { vectors: new Map(tabs.map((tab, index) => [tab.id, rows[index]])) });
  const withWords = planLocally(tabs);
  assert.notDeepEqual(membership(withTable.groups), membership(withWords.groups), 'the table makes other groups of this window');
  const table = serveTable();
  try {
    const result = await executeTabGrouping(408, OFFLINE);
    assert.equal(result.localEmbedding, 'table');
    assert.deepEqual(membership(result.groups), membership(withTable.groups));
  } finally {
    table.restore();
    resetTableCache();
  }
});

test('a window that the table would lump together is grouped by title words, and the result says so', async () => {
  resetTableCache();
  const tabs = stripOf(expat, 409, 40900);
  installBrowser(tabs);
  const table = serveTable();
  try {
    const result = await executeTabGrouping(409, OFFLINE);
    assert.equal(table.reads.length, 1);
    assert.equal(result.localEmbedding, 'words');
    assert.ok(!result.qualityFlags.includes('table_unavailable'), 'the table was read, but not used');
    assert.deepEqual(membership(result.groups), membership(planLocally(tabs).groups));
  } finally {
    table.restore();
    resetTableCache();
  }
});

test('a provider failure and a late plan use the table once it is loaded', async () => {
  resetTableCache();
  installBrowser(stripOf(life, 403, 40300));
  const provider = installProvider({ status: 500 });
  const table = serveTable();
  try {
    const failed = await executeTabGrouping(403, OPENAI);
    assert.equal(failed.source, 'offline-fallback');
    assert.equal(failed.localEmbedding, 'table');
  } finally {
    table.restore();
    provider.restore();
  }

  installBrowser(stripOf(life, 404, 40400));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const late = installProvider({ gate });
  const loaded = serveTable();
  try {
    const result = await executeTabGrouping(404, OPENAI, { budgetMs: 300 });
    assert.equal(result.source, 'plan-pending');
    assert.equal(result.localEmbedding, 'table', 'the table cached by the last click is ready at once');
  } finally {
    release();
    loaded.restore();
    late.restore();
  }
});

test('a late plan never waits for a table that is still loading', async () => {
  resetTableCache();
  installBrowser(makeTabs(405, 40500));
  let releasePlan;
  const planGate = new Promise(resolve => { releasePlan = resolve; });
  const provider = installProvider({ gate: planGate });
  let releaseTable;
  const table = serveTable({ gate: new Promise(resolve => { releaseTable = resolve; }) });
  try {
    const startedAt = performance.now();
    const result = await executeTabGrouping(405, OPENAI, { budgetMs: 300 });
    assert.equal(result.source, 'plan-pending');
    assert.equal(result.localEmbedding, 'words');
    assert.ok(result.groupsCreated > 0);
    assert.ok(performance.now() - startedAt < 3000, 'the click returned without the table');
    assert.equal(table.reads.length, 1, 'the read started before the click stopped waiting');
  } finally {
    releaseTable();
    releasePlan();
    table.restore();
    provider.restore();
    resetTableCache();
  }
});

test('a result made without the table says so and is not kept, so the next click on the same window uses the table', async () => {
  resetTableCache();
  const { local } = installBrowser(stripOf(life, 406, 40600));
  const flags = () => local.foldnex_last_run.qualityFlags;
  const failed = await executeTabGrouping(406, OFFLINE);
  assert.equal(failed.localEmbedding, 'words');
  assert.ok(flags().includes('table_unavailable'));

  const table = serveTable();
  try {
    const second = await executeTabGrouping(406, OFFLINE);
    assert.equal(second.source, 'offline');
    assert.equal(second.localEmbedding, 'table');
    assert.ok(!flags().includes('table_unavailable'));

    resetTableCache();
    const repeat = await executeTabGrouping(406, OFFLINE);
    assert.equal(repeat.source, 'exact-cache');
    assert.equal(table.reads.length, 1, 'an unchanged window reads no table');
  } finally {
    table.restore();
    resetTableCache();
  }
});

test('a model plan that is answered in time reads no table', async () => {
  resetTableCache();
  installBrowser(makeTabs(407, 40700));
  const provider = installProvider();
  const table = serveTable();
  try {
    assert.equal((await executeTabGrouping(407, OPENAI)).source, 'cloud-plan');
    assert.equal(table.reads.length, 0);
  } finally {
    table.restore();
    provider.restore();
    resetTableCache();
  }
});
