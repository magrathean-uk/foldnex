// Planning and placement cost on synthetic windows (issue #18). Not product code, not shipped.
//   node --expose-gc eval/planning-bench.mjs [--sizes 100,500,1000,2000] [--runs 5] [--json]
// Per window size it reports, as medians over --runs fresh runs:
//   snapshot  chrome.tabs.query plus getGroupableTabs on the window
//   planning  groupByPlan with a valid provider answer (the successful path)
//   fallback  groupByPlan when the provider fails (local engine on the path), warm table
//   offline   clusterTabs alone: title words, and with vectors
//   click     executeTabGrouping end to end (snapshot, plan, strip placement on a mock Chrome)
//   apply     click minus planning minus snapshot: duplicate check, ordering and the strip calls
// with the embedding table cold (cache reset, read through a stub fetch) and warm.
// "typed MiB" is the bytes of typed arrays created during the call, counted by
// wrapping the Float64/Float32/Int32/Uint8 constructors. Synthetic titles and URLs only.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { resetTableCache, loadTable, TABLE_PATH } from '../src/embedder.js';
import { clusterTabs } from '../src/local-engine.js';
import { executeTabGrouping, getGroupableTabs, groupByPlan } from '../src/grouper.js';
import { installBrowser, installProvider, OPENAI } from '../test/plan-harness.js';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const SIZES = option('sizes', '100,500,1000,2000').split(',').map(Number);
const RUNS = Number(option('runs', 5));
const AS_JSON = args.includes('--json');

const TABLE = fs.readFileSync(fileURLToPath(new URL(`../${TABLE_PATH}`, import.meta.url)));
const TOPICS = ['react hooks', 'rust borrow', 'tokyo flights', 'kyoto hotels', 'sourdough starter', 'tax return', 'garden shed', 'piano scales', 'marathon plan', 'mortgage rates', 'solar panels', 'chess openings'];
const SUFFIX = ['reference', 'guide', 'issue', 'deals', 'notes', 'checklist', 'comparison', 'forum'];

export function syntheticTabs(count, windowId = 9000) {
  return Array.from({ length: count }, (_, index) => ({
    id: windowId * 10000 + index,
    windowId,
    index,
    active: index === 0,
    pinned: false,
    incognito: false,
    status: 'complete',
    groupId: -1,
    title: `${TOPICS[(index * 7) % TOPICS.length]} ${SUFFIX[(index * 3) % SUFFIX.length]} ${index}`,
    url: `https://www.site-${index % 97}.example.com/page/${index}`
  }));
}

// Typed-array allocation counter.
let typedBytes = 0;
for (const name of ['Float64Array', 'Float32Array', 'Int32Array', 'Uint8Array']) {
  const Original = globalThis[name];
  globalThis[name] = new Proxy(Original, {
    construct(target, ctorArgs, newTarget) {
      const made = Reflect.construct(target, ctorArgs, newTarget === globalThis[name] ? target : newTarget);
      typedBytes += made.byteLength;
      return made;
    },
    get(target, key, receiver) {
      if (key === 'from') return (...from) => { const made = target.from(...from); typedBytes += made.byteLength; return made; };
      return Reflect.get(target, key, target === receiver ? target : receiver);
    }
  });
}

const log = console.log.bind(console);
console.log = console.warn = () => {};
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function timed(work) {
  globalThis.gc?.();
  typedBytes = 0;
  const started = performance.now();
  const value = await work();
  return { ms: performance.now() - started, bytes: typedBytes, value };
}

function serveTable() {
  chrome.runtime = { getURL: path => `chrome-extension://foldnex/${path}` };
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (String(url) === `chrome-extension://foldnex/${TABLE_PATH}`) {
      const copy = TABLE.buffer.slice(TABLE.byteOffset, TABLE.byteOffset + TABLE.byteLength);
      return { ok: true, status: 200, async arrayBuffer() { return copy; } };
    }
    return inner(url, options);
  };
  return () => { globalThis.fetch = inner; };
}

async function measure(size, warm) {
  const windowId = 9000;
  const out = {};
  const tabs = syntheticTabs(size, windowId);
  installBrowser(tabs);
  const provider = installProvider();
  const unserve = serveTable();
  try {
    if (!warm) resetTableCache();
    if (warm) await loadTable();
    const tableCost = await timed(() => loadTable());
    out.tableMs = tableCost.ms;
    const tableLoad = loadTable();

    const snapshot = await timed(async () => getGroupableTabs(await chrome.tabs.query({ windowId })));
    out.snapshot = snapshot;
    const groupable = snapshot.value;
    await tableLoad;

    out.planning = await timed(() => groupByPlan(groupable, [], OPENAI, { windowId, tableLoad }));
    unserve();
    provider.restore();
    const failing = installProvider({ status: 500 });
    const reserve = serveTable();
    out.fallback = await timed(() => groupByPlan(groupable, [], OPENAI, { windowId, tableLoad }));
    reserve();
    failing.restore();
    out.offline = await timed(() => clusterTabs(groupable));

    const clickProvider = installProvider();
    const reserveClick = serveTable();
    installBrowser(syntheticTabs(size, windowId));
    chrome.runtime = { getURL: path => `chrome-extension://foldnex/${path}` };
    out.click = await timed(() => executeTabGrouping(windowId, OPENAI));
    reserveClick();
    clickProvider.restore();
  } finally {
    unserve();
    provider.restore();
  }
  out.apply = { ms: out.click.ms - out.planning.ms - out.snapshot.ms };
  return out;
}

const rows = [];
for (const size of SIZES) {
  for (const warm of [false, true]) {
    const runs = [];
    for (let run = 0; run < RUNS; run++) runs.push(await measure(size, warm));
    const pick = (phase, field = 'ms') => median(runs.map(result => result[phase][field]));
    rows.push({
      size,
      table: warm ? 'warm' : 'cold',
      tableMs: median(runs.map(result => result.tableMs)),
      snapshotMs: pick('snapshot'),
      planningMs: pick('planning'),
      planningMiB: pick('planning', 'bytes') / 2 ** 20,
      fallbackMs: pick('fallback'),
      fallbackMiB: pick('fallback', 'bytes') / 2 ** 20,
      offlineMs: pick('offline'),
      offlineMiB: pick('offline', 'bytes') / 2 ** 20,
      clickMs: pick('click'),
      clickMiB: pick('click', 'bytes') / 2 ** 20,
      applyMs: pick('apply')
    });
  }
}

if (AS_JSON) {
  log(JSON.stringify(rows, null, 2));
} else {
  log('| tabs | table | table ms | snapshot ms | planning ms | planning typed MiB | fallback ms | fallback MiB | offline ms | offline MiB | click ms | click MiB | apply ms |');
  log('| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const row of rows) {
    const f = value => value.toFixed(1);
    log(`| ${row.size} | ${row.table} | ${f(row.tableMs)} | ${f(row.snapshotMs)} | ${f(row.planningMs)} | ${f(row.planningMiB)} | ${f(row.fallbackMs)} | ${f(row.fallbackMiB)} | ${f(row.offlineMs)} | ${f(row.offlineMiB)} | ${f(row.clickMs)} | ${f(row.clickMiB)} | ${f(row.applyMs)} |`);
  }
}
