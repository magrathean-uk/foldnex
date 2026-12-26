// Compares word tables for the local engine, one table per process. Not product code.
//   node [--expose-gc] eval/table-candidates.mjs <models dir> --table <name>[@dims] --out <dir> [--keep-table]
//   node eval/table-candidates.mjs --report <dir>
// The first form writes <dir>/<name>[@dims].json, the second reads every table
// JSON there and writes report.md and report.json with potion-base-4M as the
// reference. Seeded: only the cost block differs between two runs.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { embedWindow, parseTable, urlWords as productUrlWords } from '../src/embedder.js';
import { LOCAL_SETTINGS, attachTabs, clusterTabs, planLocally } from '../src/local-engine.js';
import { clusterAssignment, cut, dendrogram } from './local-cluster.mjs';
import { REPS, attachCandidates, hiddenSet, upkeepScore } from './local-upkeep.mjs';
import {
  cosineMatrix, cutDimensions, embed, loadModel, loadWindowRows, loadWindows, mean, mulberry32, pairScore,
  selectLeaveOneOut, sparseMatrix, syntheticWindow, toInt8, urlWords
} from './lib.mjs';
import { pairF1 } from './scoring.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REFERENCE = 'potion-base-4M';
const USAGE = `Usage: node eval/table-candidates.mjs <models dir> --table <name>[@dims] --out <dir> [--keep-table]
       node eval/table-candidates.mjs --report <dir>`;

// The grid of the blend channels in local-ablation.mjs and local-embedders.mjs; the order decides ties.
const EMBEDS = [{ idf: false, center: false }, { idf: true, center: false }, { idf: false, center: true }, { idf: true, center: true }];
const WLS = [0, 0.5, 1];
const TAUS = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6];
const SHARES = [0.1, 0.2, 0.3, 0.5];
const UPKEEP_SEEDS = 20;
const THETAS = [-Infinity, 0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.7];
/** The settings with the product's form of similarity: idf, no centring, words at 1. */
const PRODUCT_FORM = 'idf-wl1-';

const MIXED = ['a-household', 'b-expat'];
const PILOT = ['dev', 'life'];
const SUBSETS = [
  ['all', 'all windows', () => true],
  ['withoutPilot', 'without dev and life', name => !PILOT.includes(name)],
  ['withoutMixed', 'without mixed-language', name => !MIXED.includes(name)],
  ['mixed', `mixed-language (${MIXED.join(', ')})`, name => MIXED.includes(name)]
];

// Decision rule and paired comparison.
const GAIN = 0.05;
const TIE = 0.01;
const RESAMPLES = 10000;
const BOOTSTRAP_SEED = 20261226;
const RULE = `Switch from ${REFERENCE} only on a clear gain without a loss on mixed-language windows: the mean held-out F1 over all windows (protocol of local-ablation.mjs, tasked tabs) is higher by more than ${GAIN}, the 95% bootstrap interval of that difference lies above zero, and neither ${MIXED.join(' nor ')} is worse by more than ${TIE}. Differences under ${GAIN} were judged unsafe before.`;

const meanOf = values => (values.length ? mean(values) : NaN);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
/** {all, withoutPilot, withoutMixed, mixed, perWindow} of one number per window. */
const summarise = perWindow => ({
  ...Object.fromEntries(SUBSETS.map(([key, , keep]) => [key, meanOf(Object.keys(perWindow).filter(keep).map(name => perWindow[name]))])),
  perWindow
});
/** Per share subsets of {window: [value per share]}. */
const byShare = perWindow => SHARES.map((share, si) => ({ share, ...summarise(Object.fromEntries(Object.entries(perWindow).map(([name, values]) => [name, values[si]]))) }));

// --- the packaged form -------------------------------------------------------
// The layout and settings of scripts/build-embedding-table.mjs, which cannot be
// imported (it builds on import). For potion-base-4M the bytes are checked
// against models/potion-base-4M.json.

function tokenizerSettings(tokenizer, config) {
  const { normalizer, pre_tokenizer: pre, model } = tokenizer;
  if (normalizer?.type !== 'BertNormalizer' || pre?.type !== 'BertPreTokenizer' || model?.type !== 'WordPiece') {
    throw new Error('the tokenizer is not BertNormalizer, BertPreTokenizer and WordPiece');
  }
  const lowercase = normalizer.lowercase !== false;
  return {
    lowercase,
    stripAccents: normalizer.strip_accents ?? lowercase,
    cleanText: normalizer.clean_text !== false,
    handleChineseChars: normalizer.handle_chinese_chars !== false,
    unknownToken: model.unk_token,
    continuingSubwordPrefix: model.continuing_subword_prefix,
    maxInputCharsPerWord: model.max_input_chars_per_word,
    dropUnknown: true,
    normalize: config.normalize === true
  };
}

function encodeTable({ rows, dim, q, scales, vocab }, settings) {
  if (vocab.size !== rows) throw new Error(`vocabulary has ${vocab.size} entries but the matrix has ${rows} rows`);
  const tokens = new Array(rows);
  for (const [token, id] of vocab) {
    if (!Number.isInteger(id) || id < 0 || id >= rows || tokens[id] !== undefined) throw new Error(`vocabulary ids are not dense and unique (${token}: ${id})`);
    if (token === '' || /[\n\r]/.test(token)) throw new Error(`token ${JSON.stringify(token)} cannot be stored one per line`);
    tokens[id] = token;
  }
  const settingsBytes = Buffer.from(JSON.stringify(settings), 'utf8');
  const vocabBytes = Buffer.from(tokens.join('\n'), 'utf8');
  const header = Buffer.alloc(24);
  header.write('FXEM', 0, 'latin1');
  [1, dim, rows, settingsBytes.length, vocabBytes.length].forEach((value, i) => header.writeUInt32LE(value, 4 + i * 4));
  const used = header.length + settingsBytes.length + vocabBytes.length;
  const scaleBytes = Buffer.alloc(rows * 4);
  scales.forEach((value, i) => scaleBytes.writeFloatLE(value, i * 4));
  return Buffer.concat([header, settingsBytes, vocabBytes, Buffer.alloc((4 - (used % 4)) % 4), scaleBytes, Buffer.from(q.buffer, q.byteOffset, q.byteLength)]);
}

// --- cost --------------------------------------------------------------------

function timed(run) {
  run();
  run();
  const times = Array.from({ length: 9 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  return median(times);
}

/** Heap and array buffer bytes held by one parsed table, or null without global.gc. */
function heldMemory(bytes) {
  if (!global.gc) return null;
  const used = () => {
    global.gc();
    global.gc();
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    return { heapUsed, arrayBuffers };
  };
  const before = used();
  const table = parseTable(new Uint8Array(bytes));
  const after = used();
  // Read after the measurement, so that the table is alive during it.
  if (!table.rows) return null;
  return { heap: after.heapUsed - before.heapUsed, arrayBuffers: after.arrayBuffers - before.arrayBuffers };
}

async function costOf(bytes, table) {
  const memory = heldMemory(bytes);
  const buffer = new Uint8Array(bytes).buffer;
  const allRows = Object.values(await loadWindowRows()).flat();
  const embedMs = Object.fromEntries([100, 500].map(n => {
    const pairs = syntheticWindow(allRows, n).map(tab => [tab.title, productUrlWords(tab.url)]);
    return [n, timed(() => embedWindow(table, pairs))];
  }));
  return { bytes: bytes.length, deflatedBytes: deflateRawSync(bytes).length, parseMs: timed(() => parseTable(buffer)), embedMs, memory };
}

// --- a and b: the protocol of local-ablation.mjs ------------------------------

function protocol(model, windows, names) {
  const clusters = new Map();
  const upkeep = new Map();
  for (const name of names) {
    const tabs = windows[name];
    const n = tabs.length;
    const pairs = tabs.map(tab => [tab.title, urlWords(tab.url)]);
    const sparse = sparseMatrix(tabs);
    for (const e of EMBEDS) {
      const V = embed(model, pairs, e);
      const dense = cosineMatrix(V);
      for (const wl of WLS) {
        const id = `${e.idf ? 'idf' : 'raw'}${e.center ? '-ctr' : ''}-wl${wl}`;
        const S = wl ? dense.map((value, i) => value + wl * sparse[i]) : dense;
        const tree = dendrogram(S, n);
        for (const tau of TAUS) {
          const key = `${id}-t${tau}`;
          if (!clusters.has(key)) clusters.set(key, { key, perWindow: {} });
          clusters.get(key).perWindow[name] = pairScore(clusterAssignment(cut(tree, n, tau), tabs), tabs).f1;
        }
        const perShare = SHARES.map((share, si) => Array.from({ length: UPKEEP_SEEDS }, (_, seed) => {
          const hidden = hiddenSet(tabs, share, 1000 * (si + 1) + seed + 1);
          return { hidden, candidates: attachCandidates(tabs, hidden, S, V, sparse, wl) };
        }));
        for (const rep of REPS) {
          for (const theta of THETAS) {
            const key = `${id}|${rep}|${theta}`;
            if (!upkeep.has(key)) upkeep.set(key, { key, perWindow: {} });
            upkeep.get(key).perWindow[name] = perShare.map(runs => mean(runs.map(run => upkeepScore(tabs, run.hidden, run.candidates, rep, theta).f1)));
          }
        }
      }
    }
  }

  const select = configs => {
    const chosen = selectLeaveOneOut(configs, names, (config, name) => config.perWindow[name]);
    return {
      heldOut: summarise(Object.fromEntries(names.map(name => [name, chosen.heldOut[name].perWindow[name]]))),
      inSample: { ...summarise(chosen.inSample.perWindow), setting: chosen.inSample.key },
      heldOutSettings: Object.fromEntries(names.map(name => [name, chosen.heldOut[name].key]))
    };
  };
  const up = selectLeaveOneOut([...upkeep.values()], names, (config, name) => mean(config.perWindow[name]));
  const all = [...clusters.values()];
  return {
    cluster: select(all),
    productForm: select(all.filter(config => config.key.startsWith(PRODUCT_FORM))),
    upkeep: {
      heldOut: byShare(Object.fromEntries(names.map(name => [name, up.heldOut[name].perWindow[name]]))),
      inSample: { shares: byShare(up.inSample.perWindow), setting: up.inSample.key },
      heldOutSettings: Object.fromEntries(names.map(name => [name, up.heldOut[name].key]))
    }
  };
}

// --- c: the product as it ships -----------------------------------------------

function vectorsOf(table, tabs) {
  const rows = embedWindow(table, tabs.map(tab => [tab.title, productUrlWords(tab.url)]), { idf: true, urlWeight: 0.5 });
  return new Map(tabs.map((tab, index) => [tab.id, rows[index]]));
}

function productClusters(table, windows, names) {
  const tasked = {};
  const all = {};
  const perWindow = {};
  for (const name of names) {
    const tabs = windows[name];
    const vectors = vectorsOf(table, tabs);
    const { groups, unassigned, channel } = clusterTabs(tabs, { vectors });
    const assignment = new Map();
    groups.forEach((group, index) => group.tabIds.forEach(id => assignment.set(id, index)));
    tasked[name] = pairF1(assignment, tabs, 'tasked').f1;
    all[name] = pairF1(assignment, tabs, 'all').f1;
    const plan = planLocally(tabs, { tabsById: new Map(tabs.map(tab => [tab.id, tab])), vectors });
    perWindow[name] = {
      groups: groups.length,
      unassigned: unassigned.length,
      channel,
      planLocallyAgrees: plan.folders === groups.length && plan.channel === channel && plan.unassigned.join() === unassigned.join()
    };
  }
  return { tasked: summarise(tasked), all: summarise(all), windows: perWindow };
}

/** The product's attachTabs on gold groups, with the hidden sets and scoring of the protocol. */
function productAttach(table, windows, names) {
  const configs = THETAS.map(theta => ({ theta, perWindow: {} }));
  const shipped = {};
  for (const name of names) {
    const tabs = windows[name];
    const byId = new Map(tabs.map(tab => [tab.id, tab]));
    const vectors = vectorsOf(table, tabs);
    const runs = SHARES.map((share, si) => Array.from({ length: UPKEEP_SEEDS }, (_, seed) => {
      const hidden = hiddenSet(tabs, share, 1000 * (si + 1) + seed + 1);
      const groups = new Map();
      tabs.forEach((tab, index) => {
        if (hidden.has(index) || !tab.task) return;
        if (!groups.has(tab.task)) groups.set(tab.task, []);
        groups.get(tab.task).push(tab.id);
      });
      const incoming = [...hidden].sort((a, b) => a - b).filter(index => tabs[index].task);
      return { hidden, incoming, keys: [...groups.keys()], groups: [...groups].map(([task, tabIds]) => ({ kind: 'folder', name: task, tabIds })) };
    }));
    const f1 = (run, options) => {
      const { placed } = attachTabs(run.groups, run.incoming.map(index => tabs[index]), byId, options);
      const candidates = run.incoming.map(index => {
        const group = placed.get(tabs[index].id);
        return { index, gold: tabs[index].task, product: { group: group === undefined ? null : run.keys[group], score: 0 } };
      });
      return upkeepScore(tabs, run.hidden, candidates, 'product', 0).f1;
    };
    shipped[name] = runs.map(list => mean(list.map(run => f1(run, {}))));
    for (const config of configs) {
      // attachTabs takes only a finite threshold.
      const theta = Math.max(config.theta, -Number.MAX_VALUE);
      config.perWindow[name] = runs.map(list => mean(list.map(run => f1(run, { vectors, theta }))));
    }
  }
  const chosen = selectLeaveOneOut(configs, names, (config, name) => mean(config.perWindow[name]));
  return {
    shipped: byShare(shipped),
    withVectors: {
      heldOut: byShare(Object.fromEntries(names.map(name => [name, chosen.heldOut[name].perWindow[name]]))),
      heldOutThetas: Object.fromEntries(names.map(name => [name, String(chosen.heldOut[name].theta)]))
    }
  };
}

// --- controls ------------------------------------------------------------------

/** Distance from records that exist for this table: ablation.json and the packaged manifest. */
function controls(label, result, bytes) {
  const out = {};
  const size = /^potion-base-(4M|8M)$/.exec(label)?.[1];
  const recordFile = path.join(HERE, 'results', 'ablation.json');
  if (size && fs.existsSync(recordFile)) {
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')).channels[`blend-${size}`];
    out.ablationMaxDifference = Math.max(
      Math.abs(result.cluster.heldOut.all - record.cluster.heldOut.all),
      ...result.upkeep.heldOut.map((row, si) => Math.abs(row.all - record.upkeep.heldOut.shares[si].f1))
    );
  }
  const manifest = path.join(HERE, '..', 'models', 'potion-base-4M.json');
  if (label === REFERENCE && fs.existsSync(manifest)) out.matchesPackagedTable = sha256(bytes) === JSON.parse(fs.readFileSync(manifest, 'utf8')).sha256;
  return out;
}

// --- one table -------------------------------------------------------------------

async function measure(modelsDir, label, outDir, keepTable) {
  const match = /^([^@/\\]+)(?:@(\d+))?$/.exec(label);
  if (!match) throw new Error(`Not a table name: ${label}`);
  const [, name, dims] = match;
  fs.mkdirSync(outDir, { recursive: true });

  const source = loadModel(modelsDir, name);
  const cutModel = dims ? cutDimensions(source, Number(dims)) : source;
  const model = toInt8(cutModel);
  const tokenizer = JSON.parse(fs.readFileSync(path.join(modelsDir, name, 'tokenizer.json'), 'utf8'));
  const config = JSON.parse(fs.readFileSync(path.join(modelsDir, name, 'config.json'), 'utf8'));
  const bytes = encodeTable(model, tokenizerSettings(tokenizer, config));
  const table = parseTable(new Uint8Array(bytes));
  if (table.unkId === undefined) throw new Error('the unknown token is not in the vocabulary');
  if (keepTable) fs.writeFileSync(path.join(outDir, `${label}.int8.bin`), bytes);

  // Cost first, before the long runs fill the heap.
  const cost = await costOf(bytes, table);
  const windows = await loadWindows();
  const names = Object.keys(windows).sort();
  const result = {
    table: label,
    source: { model: name, dtype: source.int8 ? 'I8' : 'F32', rows: source.rows, dim: source.dim },
    dim: model.dim,
    protocol: {
      windows: names, fixturesSha256: sha256(JSON.stringify(names.map(key => [key, windows[key]]))),
      shares: SHARES, seeds: UPKEEP_SEEDS, tau: TAUS, wl: WLS, theta: THETAS.map(String),
      product: LOCAL_SETTINGS
    },
    ...protocol(model, windows, names),
    product: productClusters(table, windows, names),
    attach: productAttach(table, windows, names),
    cost
  };
  result.controls = controls(label, result, bytes);
  const file = path.join(outDir, `${label}.json`);
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`${label}: held-out F1 ${result.cluster.heldOut.all.toFixed(4)}, product ${result.product.tasked.all.toFixed(4)}; wrote ${file}`);
  if (Object.keys(result.controls).length) console.log(`controls: ${JSON.stringify(result.controls)}`);
}

// --- report ------------------------------------------------------------------------

/** Paired differences candidate minus reference over windows, with a seeded bootstrap of their mean. */
function paired(candidate, reference) {
  const names = Object.keys(reference.perWindow);
  const differences = names.map(name => candidate.perWindow[name] - reference.perWindow[name]);
  const random = mulberry32(BOOTSTRAP_SEED);
  const means = Array.from({ length: RESAMPLES }, () => {
    let sum = 0;
    for (let i = 0; i < differences.length; i++) sum += differences[Math.floor(random() * differences.length)];
    return sum / differences.length;
  }).sort((a, b) => a - b);
  return {
    mean: mean(differences),
    interval: [means[Math.floor(0.025 * RESAMPLES)], means[Math.ceil(0.975 * RESAMPLES) - 1]],
    better: differences.filter(value => value > TIE).length,
    worse: differences.filter(value => value < -TIE).length,
    perWindow: Object.fromEntries(names.map((name, i) => [name, differences[i]]))
  };
}

const COMPARED = [
  ['cluster', 'Protocol, held-out (decides)', result => result.cluster.heldOut],
  ['productTasked', 'Product as shipped, tasked', result => result.product.tasked],
  ['productAll', 'Product as shipped, all tabs', result => result.product.all],
  ['productForm', 'Product form, threshold re-chosen', result => result.productForm.heldOut]
];

function report(dir) {
  const tables = fs.readdirSync(dir).filter(file => file.endsWith('.json') && file !== 'report.json').sort()
    .map(file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
  const reference = tables.find(result => result.table === REFERENCE);
  if (!reference) throw new Error(`${dir} has no ${REFERENCE}.json: measure the reference first`);
  const stale = tables.filter(result => JSON.stringify(result.protocol) !== JSON.stringify(reference.protocol));
  if (stale.length) throw new Error(`Measured on other fixtures or settings than ${REFERENCE}: ${stale.map(result => result.table).join(', ')}`);
  tables.sort((a, b) => (b === reference) - (a === reference));
  const candidates = tables.slice(1);

  const comparisons = Object.fromEntries(candidates.map(result => {
    const rows = Object.fromEntries(COMPARED.map(([key, , pick]) => [key, paired(pick(result), pick(reference))]));
    const { mean: gain, interval, perWindow } = rows.cluster;
    const ruleMet = gain > GAIN && interval[0] > 0 && MIXED.every(name => perWindow[name] >= -TIE);
    return [result.table, { ...rows, ruleMet }];
  }));
  fs.writeFileSync(path.join(dir, 'report.json'), `${JSON.stringify({ reference: REFERENCE, rule: RULE, comparisons, tables }, null, 2)}\n`);

  const f = value => (Number.isFinite(value) ? value.toFixed(3) : 'n/a');
  const signed = value => (Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(3)}` : 'n/a');
  const mb = value => `${(value / 1e6).toFixed(2)} MB`;
  const lines = ['# Word tables for the local engine', '', '## Decision rule', '', RULE, ''];
  if (!candidates.length) lines.push(`No candidate measured: only ${REFERENCE}.`);
  for (const [name, c] of Object.entries(comparisons)) lines.push(`- ${name}: rule ${c.ruleMet ? 'MET' : 'NOT MET'} (${signed(c.cluster.mean)}, interval ${signed(c.cluster.interval[0])} to ${signed(c.cluster.interval[1])}; ${MIXED.map(window => `${window} ${signed(c.cluster.perWindow[window])}`).join(', ')}).`);

  const header = (first, columns) => lines.push(`| ${[first, ...columns].join(' | ')} |`, `| --- |${columns.map(() => ' ---: |').join('')}`);
  const section = (title, note) => lines.push('', `## ${title}`, '', ...(note ? [note, ''] : []));
  const subsetColumns = SUBSETS.map(([, label]) => label);
  const subsetCells = row => SUBSETS.map(([key]) => f(row[key]));
  const scoreTable = (pick, extra = [], extraCells = () => []) => {
    header('Table', [...subsetColumns, ...extra]);
    for (const result of tables) lines.push(`| ${[result.table, ...subsetCells(pick(result)), ...extraCells(result)].join(' | ')} |`);
  };
  const perWindow = pick => {
    header('Window', tables.map(result => result.table));
    for (const name of reference.protocol.windows) lines.push(`| ${[name, ...tables.map(result => f(pick(result).perWindow[name]))].join(' | ')} |`);
  };

  section('Protocol: clusters as groups', 'Tasked tabs; all settings chosen leave-one-window-out. In-sample: the one best setting over all windows (optimistic).');
  scoreTable(result => result.cluster.heldOut, ['in-sample, all', 'in-sample setting'], result => [f(result.cluster.inSample.all), result.cluster.inSample.setting.replaceAll('|', ', ')]);
  lines.push('');
  perWindow(result => result.cluster.heldOut);

  section('Protocol: plan upkeep', 'Held-out F1 by share of tabs hidden, from gold groups (optimistic).');
  header('Table', [...SHARES.map(share => `${share * 100}%`), ...SHARES.map(share => `${share * 100}% mixed`)]);
  for (const result of tables) lines.push(`| ${[result.table, ...result.upkeep.heldOut.map(row => f(row.all)), ...result.upkeep.heldOut.map(row => f(row.mixed))].join(' | ')} |`);

  section('Product as shipped', `clusterTabs with its fixed thresholds (tau ${LOCAL_SETTINGS.vectors.tau}, tuned for ${REFERENCE}), vectors from embedWindow on the packaged table. "On words" lists windows where the vectors were dropped for title words.`);
  lines.push('Tasked tabs:', '');
  scoreTable(result => result.product.tasked, ['on words'], result => [Object.entries(result.product.windows).filter(([, w]) => w.channel === 'words').map(([name]) => name).join(', ') || 'none']);
  lines.push('', 'All tabs:', '');
  scoreTable(result => result.product.all);
  lines.push('');
  perWindow(result => result.product.tasked);
  const disagree = tables.filter(result => Object.values(result.product.windows).some(w => !w.planLocallyAgrees)).map(result => result.table);
  lines.push('', `planLocally gives the groups of clusterTabs: ${disagree.length ? `NO for ${disagree.join(', ')}` : 'yes on every window'}.`);

  section('Product form, threshold re-chosen', 'clusterTabs takes no threshold, so this is NOT the product code: the protocol restricted to idf, no centring, words at 1, with tau chosen leave-one-window-out. It lacks the oversize fallback and the rule for other scripts.');
  scoreTable(result => result.productForm.heldOut);

  section('Product upkeep (attachTabs, tasked tabs)', `Shipped: title words only at theta ${LOCAL_SETTINGS.attach.theta}, so it does not depend on the table. With vectors: an evaluation-only path of attachTabs, theta chosen leave-one-window-out.`);
  header('Table', [...SHARES.map(share => `shipped ${share * 100}%`), ...SHARES.map(share => `vectors ${share * 100}%`)]);
  for (const result of tables) lines.push(`| ${[result.table, ...result.attach.shipped.map(row => f(row.all)), ...result.attach.withVectors.heldOut.map(row => f(row.all))].join(' | ')} |`);

  section(`Paired with ${REFERENCE}`, `Candidate minus reference over windows. Better and worse: by more than ${TIE}. Interval: 95% percentile bootstrap over windows, ${RESAMPLES} resamples, seed ${BOOTSTRAP_SEED}.`);
  header('Table and measure', ['mean difference', 'interval', 'better', 'worse', ...MIXED]);
  for (const [name, c] of Object.entries(comparisons)) {
    for (const [key, label] of COMPARED) {
      const row = c[key];
      lines.push(`| ${[`${name}: ${label}`, signed(row.mean), `${signed(row.interval[0])} to ${signed(row.interval[1])}`, row.better, row.worse, ...MIXED.map(window => signed(row.perWindow[window]))].join(' | ')} |`);
    }
  }
  lines.push('', 'Per window, protocol held-out:', '');
  header('Window', candidates.map(result => result.table));
  for (const name of reference.protocol.windows) lines.push(`| ${[name, ...candidates.map(result => signed(comparisons[result.table].cluster.perWindow[name]))].join(' | ')} |`);

  section('Cost', 'Times are medians of 9 on the measuring computer; they are disturbed when other processes run beside them. Memory needs --expose-gc.');
  header('Table', ['dimension', 'packaged', 'deflated', 'parse', 'embed 100 tabs', 'embed 500 tabs', 'heap', 'array buffers']);
  for (const { table, dim, cost } of tables) {
    lines.push(`| ${[table, dim, mb(cost.bytes), mb(cost.deflatedBytes), `${cost.parseMs.toFixed(1)} ms`, `${cost.embedMs[100].toFixed(1)} ms`, `${cost.embedMs[500].toFixed(1)} ms`, cost.memory ? mb(cost.memory.heap) : 'n/a', cost.memory ? mb(cost.memory.arrayBuffers) : 'n/a'].join(' | ')} |`);
  }

  section('Controls');
  for (const result of tables) {
    const { ablationMaxDifference: difference, matchesPackagedTable: packaged } = result.controls;
    if (difference !== undefined) lines.push(`- ${result.table}: largest difference from results/ablation.json (held-out clusters and upkeep) ${difference.toFixed(4)}.`);
    if (packaged !== undefined) lines.push(`- ${result.table}: packaged bytes ${packaged ? 'equal' : 'DIFFER FROM'} models/potion-base-4M.int8.bin (sha256).`);
  }
  fs.writeFileSync(path.join(dir, 'report.md'), `${lines.join('\n')}\n`);
  console.log(`wrote ${path.join(dir, 'report.md')} and report.json`);
  for (const [name, c] of Object.entries(comparisons)) console.log(`${name}: decision rule ${c.ruleMet ? 'met' : 'not met'}`);
}

// --- command line --------------------------------------------------------------------

const argv = process.argv.slice(2);
const flag = name => {
  const index = argv.indexOf(name);
  if (index < 0) return false;
  argv.splice(index, 1);
  return true;
};
const option = name => {
  const index = argv.indexOf(name);
  return index < 0 ? null : argv.splice(index, 2)[1] ?? null;
};
const reportDir = option('--report');
const label = option('--table');
const outDir = option('--out');
const keepTable = flag('--keep-table');

if (reportDir && !label && !argv.length) report(reportDir);
else if (!reportDir && label && outDir && argv.length === 1) await measure(argv[0], label, outDir, keepTable);
else {
  console.error(USAGE);
  process.exit(2);
}
