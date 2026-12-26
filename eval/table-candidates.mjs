// Compares word tables for the local engine, one table per process. Not product code.
//   node [--expose-gc] eval/table-candidates.mjs <models dir> --table <name>[@dims] --out <dir> [--keep-table]
//   node eval/table-candidates.mjs --report <dir>
// The first form writes <dir>/<name>[@dims].json, the second reads the results
// of this script there (by their kind field) and writes report.md and report.json
// with potion-base-4M as the reference. It refuses results made with other code
// or fixtures than are here. Seeded: only the cost block differs between two runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { embedWindow, parseTable, urlWords as productUrlWords } from '../src/embedder.js';
import { LOCAL_SETTINGS, attachTabs, clusterTabs, planLocally } from '../src/local-engine.js';
import { clusterAssignment, cut, dendrogram } from './local-cluster.mjs';
import { REPS, attachCandidates, hiddenSet, upkeepScore } from './local-upkeep.mjs';
import {
  codeFingerprint, cosineMatrix, cutDimensions, embed, fixturesSha256, loadModel, loadWindowRows, loadWindows, mean,
  mulberry32, pairScore, selectLeaveOneOut, sha256, sparseMatrix, syntheticWindow, toInt8, urlWords
} from './lib.mjs';
import { pairF1 } from './scoring.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REFERENCE = 'potion-base-4M';
const KIND = 'foldnex-word-table-result';
const MODEL_FILES = ['model.safetensors', 'tokenizer.json', 'config.json'];
/** The code that scores; codeFingerprint adds what these files import. */
const SCORING_CODE = [
  'eval/lib.mjs', 'eval/local-cluster.mjs', 'eval/local-upkeep.mjs', 'eval/scoring.mjs', 'eval/table-candidates.mjs',
  'src/embedder.js', 'src/local-engine.js'
];
const USAGE = `Usage: node eval/table-candidates.mjs <models dir> --table <name>[@dims] --out <dir> [--keep-table]
       node eval/table-candidates.mjs --report <dir>`;

// The grid of the blend channels in local-ablation.mjs and local-embedders.mjs; the order decides ties.
const EMBEDS = [{ idf: false, center: false }, { idf: true, center: false }, { idf: false, center: true }, { idf: true, center: true }];
const WLS = [0, 0.5, 1];
const TAUS = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6];
// LEX_TAUS of local-ablation.mjs (which runs on import), in this repository before this comparison.
const WIDE_TAUS = [0.005, 0.01, 0.02, 0.03, 0.05, 0.075, 0.1, ...TAUS];
const GRIDS = [['earlier', 'earlier grid', TAUS], ['wide', 'wide grid', WIDE_TAUS]];
const SHARES = [0.1, 0.2, 0.3, 0.5];
const UPKEEP_SEEDS = 20;
const THETAS = [-Infinity, 0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.7];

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
const RULE = `Switch from ${REFERENCE} only on a clear gain without a loss on mixed-language windows: the mean held-out F1 over all windows (protocol of local-ablation.mjs, tasked tabs) is higher by more than ${GAIN}, the 95% bootstrap interval of that difference lies above zero, and neither ${MIXED.join(' nor ')} is worse by more than ${TIE}. The rule is applied on the earlier tau grid and on the wide grid and is met only if it is met on both. Differences under ${GAIN} were judged unsafe before.`;

const meanOf = values => (values.length ? mean(values) : NaN);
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

/**
 * Heap and array buffer bytes the worker holds once the table is parsed, or null
 * without global.gc. As in the worker, parseTable gets the ArrayBuffer itself and
 * the table views it, so the file is held once.
 */
async function heldMemory(bytes) {
  if (!global.gc) return null;
  const used = async () => {
    // Array buffers are swept after a collection, not during it.
    for (let i = 0; i < 2; i++) {
      global.gc();
      await new Promise(resolve => setImmediate(resolve));
    }
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    return { heapUsed, arrayBuffers };
  };
  const before = await used();
  const table = parseTable(new Uint8Array(bytes).buffer);
  const after = await used();
  // Read after the measurement, so that the table is alive during it.
  if (!table.rows) return null;
  return { heap: after.heapUsed - before.heapUsed, arrayBuffers: after.arrayBuffers - before.arrayBuffers };
}

async function costOf(bytes, table) {
  const memory = await heldMemory(bytes);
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
        for (const tau of WIDE_TAUS) {
          const key = `${id}-t${tau}`;
          if (!clusters.has(key)) clusters.set(key, { key, tau, perWindow: {} });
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
    // Filtering keeps the order, so ties are decided as on the earlier grid alone.
    cluster: Object.fromEntries(GRIDS.map(([grid, , taus]) => [grid, select(all.filter(config => taus.includes(config.tau)))])),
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

/** One window through a clusterTabs, the product's or that of a copy. */
function scoreWindow(cluster, tabs, vectors) {
  const { groups, unassigned, channel } = cluster(tabs, { vectors });
  const assignment = new Map();
  groups.forEach((group, index) => group.tabIds.forEach(id => assignment.set(id, index)));
  return { groups, unassigned, channel, tasked: pairF1(assignment, tabs, 'tasked').f1, all: pairF1(assignment, tabs, 'all').f1 };
}

function productClusters(table, windows, names) {
  const tasked = {};
  const all = {};
  const perWindow = {};
  for (const name of names) {
    const tabs = windows[name];
    const vectors = vectorsOf(table, tabs);
    const scored = scoreWindow(clusterTabs, tabs, vectors);
    const { groups, unassigned, channel } = scored;
    tasked[name] = scored.tasked;
    all[name] = scored.all;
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

/**
 * clusterTabs of a temporary copy of src for each tau, with only
 * LOCAL_SETTINGS.vectors.tau replaced: src has no option for it. The copies are
 * removed when `run` ends, also with an error.
 */
async function withThresholdCopies(taus, run) {
  const source = path.join(HERE, '..', 'src');
  const needle = `vectors: Object.freeze({ tau: ${LOCAL_SETTINGS.vectors.tau}, `;
  const code = fs.readFileSync(path.join(source, 'local-engine.js'), 'utf8');
  const found = code.split(needle).length - 1;
  if (found !== 1) throw new Error(`src/local-engine.js holds "${needle}" ${found} times, not once: the threshold cannot be replaced`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foldnex-tau-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}\n');
    const copies = [];
    for (const [index, tau] of taus.entries()) {
      const copy = path.join(root, String(index));
      fs.cpSync(source, copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'local-engine.js'), code.replace(needle, `vectors: Object.freeze({ tau: ${tau}, `));
      const engine = await import(pathToFileURL(path.join(copy, 'local-engine.js')).href);
      if (engine.LOCAL_SETTINGS.vectors.tau !== tau) throw new Error(`The copy for tau ${tau} has tau ${engine.LOCAL_SETTINGS.vectors.tau}`);
      copies.push({ tau, clusterTabs: engine.clusterTabs });
    }
    return await run(copies);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** The product with its threshold chosen leave-one-window-out over the wide grid, on tasked tabs. */
function productRechosen(table, windows, names, shipped) {
  return withThresholdCopies(WIDE_TAUS, copies => {
    const configs = copies.map(copy => ({ tau: copy.tau, perWindow: {} }));
    for (const name of names) {
      const tabs = windows[name];
      const vectors = vectorsOf(table, tabs);
      copies.forEach((copy, index) => {
        const { tasked, all, channel } = scoreWindow(copy.clusterTabs, tabs, vectors);
        configs[index].perWindow[name] = { tasked, all, channel };
      });
    }
    const chosen = selectLeaveOneOut(configs, names, (config, name) => config.perWindow[name].tasked);
    const heldOut = key => Object.fromEntries(names.map(name => [name, chosen.heldOut[name].perWindow[name][key]]));
    // A control of the copying: at the shipped tau a copy must score as the product does.
    const same = configs.find(config => config.tau === LOCAL_SETTINGS.vectors.tau);
    return {
      tasked: summarise(heldOut('tasked')),
      all: summarise(heldOut('all')),
      channels: heldOut('channel'),
      heldOutTaus: Object.fromEntries(names.map(name => [name, chosen.heldOut[name].tau])),
      ...(same && { copyAgreesAtShippedTau: names.every(name => same.perWindow[name].tasked === shipped.tasked.perWindow[name] && same.perWindow[name].all === shipped.all.perWindow[name]) })
    };
  });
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
    // The record's blend channels use the earlier tau grid.
    const mine = result.cluster.earlier.heldOut;
    out.ablationMaxDifference = Math.max(
      Math.abs(mine.all - record.cluster.heldOut.all),
      ...result.upkeep.heldOut.map((row, si) => Math.abs(row.all - record.upkeep.heldOut.shares[si].f1))
    );
    // Only windows that both have.
    const distances = [
      ...Object.entries(mine.perWindow).map(([name, value]) => Math.abs(value - record.cluster.heldOut.perWindow[name])),
      ...result.upkeep.heldOut.flatMap(row => Object.entries(row.perWindow).map(([name, value]) => Math.abs(value - record.upkeep.heldOut.perWindow[name]?.[row.share])))
    ];
    out.ablationMaxWindowDifference = Math.max(0, ...distances.filter(Number.isFinite));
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
  // Before the run, so that the checksums are of what is read now.
  const fingerprint = {
    // A list: a checksum right after a key with "token" in it looks like a secret to a scanner.
    model: MODEL_FILES.map(file => ({ file, sha256: sha256(fs.readFileSync(path.join(modelsDir, name, file))) })),
    code: codeFingerprint(SCORING_CODE)
  };

  const source = loadModel(modelsDir, name);
  const cutModel = dims ? cutDimensions(source, Number(dims)) : source;
  const model = toInt8(cutModel);
  const tokenizer = JSON.parse(fs.readFileSync(path.join(modelsDir, name, 'tokenizer.json'), 'utf8'));
  const config = JSON.parse(fs.readFileSync(path.join(modelsDir, name, 'config.json'), 'utf8'));
  const bytes = encodeTable(model, tokenizerSettings(tokenizer, config));
  const table = parseTable(new Uint8Array(bytes).buffer);
  if (table.unkId === undefined) throw new Error('the unknown token is not in the vocabulary');
  if (keepTable) fs.writeFileSync(path.join(outDir, `${label}.int8.bin`), bytes);

  // Cost first, before the long runs fill the heap.
  const cost = await costOf(bytes, table);
  const windows = await loadWindows();
  const names = Object.keys(windows).sort();
  const product = productClusters(table, windows, names);
  product.rechosen = await productRechosen(table, windows, names, product);
  const result = {
    kind: KIND,
    table: label,
    source: { model: name, dtype: source.int8 ? 'I8' : 'F32', rows: source.rows, dim: source.dim },
    dim: model.dim,
    fingerprint: { ...fingerprint, fixtures: fixturesSha256(windows) },
    protocol: {
      windows: names,
      shares: SHARES, seeds: UPKEEP_SEEDS, tau: TAUS, wideTau: WIDE_TAUS, wl: WLS, theta: THETAS.map(String),
      product: LOCAL_SETTINGS
    },
    ...protocol(model, windows, names),
    product,
    attach: productAttach(table, windows, names),
    cost
  };
  result.controls = controls(label, result, bytes);
  const file = path.join(outDir, `${label}.json`);
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`${label}: held-out F1 ${result.cluster.earlier.heldOut.all.toFixed(4)} (earlier grid), ${result.cluster.wide.heldOut.all.toFixed(4)} (wide grid), product ${result.product.tasked.all.toFixed(4)} as shipped, ${result.product.rechosen.tasked.all.toFixed(4)} re-chosen; wrote ${file}`);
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
  ['earlier', 'Protocol, held-out, earlier grid (decides)', result => result.cluster.earlier.heldOut],
  ['wide', 'Protocol, held-out, wide grid (decides)', result => result.cluster.wide.heldOut],
  ['shippedTasked', 'Product as shipped, tasked', result => result.product.tasked],
  ['shippedAll', 'Product as shipped, all tabs', result => result.product.all],
  ['rechosenTasked', 'Product, threshold re-chosen, tasked', result => result.product.rechosen.tasked],
  ['rechosenAll', 'Product, threshold re-chosen, all tabs', result => result.product.rechosen.all]
];

/** The results of this script in `dir`, as {file, result}; other files are named and left out. */
function readResults(dir) {
  const found = [];
  const ignored = [];
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.json') && name !== 'report.json').sort()) {
    let result = null;
    try {
      result = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (result?.kind === KIND) found.push({ file, result });
    else ignored.push(file);
  }
  if (ignored.length) console.log(`ignored, not results of this script: ${ignored.join(', ')}`);
  return found;
}

/** Throws when a result was made with other code or fixtures than are here now. */
async function checkFingerprints(found) {
  const code = codeFingerprint(SCORING_CODE);
  const fixtures = fixturesSha256(await loadWindows());
  const faults = found.flatMap(({ file, result }) => {
    const theirs = result.fingerprint?.code || {};
    const changed = [...new Set([...Object.keys(code), ...Object.keys(theirs)])].filter(key => code[key] !== theirs[key]);
    if (result.fingerprint?.fixtures !== fixtures) changed.push('eval/fixtures');
    return changed.length ? [`${file}: made with another ${changed.join(', ')}`] : [];
  });
  if (faults.length) throw new Error(`Results of other code or fixtures than are here; measure them again.\n${faults.join('\n')}`);
}

/** The held-out choices on the lowest or highest value of a grid: [{end, value, count, of}]. */
function onEdge(values, grid) {
  const ends = [['lowest', Math.min(...grid)], ['highest', Math.max(...grid)]];
  return ends.map(([end, value]) => ({ end, value, count: values.filter(chosen => chosen === value).length, of: values.length })).filter(edge => edge.count);
}

const showValue = value => (value === -Infinity ? 'no threshold' : String(value));
const edgeText = edges => edges.map(({ end, value, count, of }) => `${end} ${showValue(value)} (${count} of ${of})`).join(', ') || 'none';

/** Every grid a held-out choice was made on: [name of the grid, edges of one result]. */
function gridEdges() {
  const settings = choice => Object.values(choice.heldOutSettings);
  const tauOf = key => Number(key.slice(key.lastIndexOf('-t') + 2));
  const wlOf = key => Number(/-wl([\d.]+)/.exec(key)[1]);
  return [
    ...GRIDS.flatMap(([grid, label]) => [
      [`protocol tau, ${label}`, result => onEdge(settings(result.cluster[grid]).map(tauOf), grid === 'wide' ? result.protocol.wideTau : result.protocol.tau)],
      [`protocol word weight, ${label}`, result => onEdge(settings(result.cluster[grid]).map(wlOf), result.protocol.wl)]
    ]),
    ['product tau, wide grid', result => onEdge(Object.values(result.product.rechosen.heldOutTaus), result.protocol.wideTau)],
    ['upkeep theta', result => onEdge(settings(result.upkeep).map(key => Number(key.split('|')[2])), result.protocol.theta.map(Number))],
    ['upkeep word weight', result => onEdge(settings(result.upkeep).map(wlOf), result.protocol.wl)],
    ['product attach theta', result => onEdge(Object.values(result.attach.withVectors.heldOutThetas).map(Number), result.protocol.theta.map(Number))]
  ];
}

async function report(dir) {
  const found = readResults(dir);
  if (!found.some(({ result }) => result.table === REFERENCE)) throw new Error(`${dir} has no result for ${REFERENCE}: measure the reference first`);
  await checkFingerprints(found);
  const tables = found.map(({ result }) => result);
  const reference = tables.find(result => result.table === REFERENCE);
  const stale = tables.filter(result => JSON.stringify(result.protocol) !== JSON.stringify(reference.protocol));
  if (stale.length) throw new Error(`Measured with other settings than ${REFERENCE}: ${stale.map(result => result.table).join(', ')}`);
  tables.sort((a, b) => (b === reference) - (a === reference));
  const candidates = tables.slice(1);

  const comparisons = Object.fromEntries(candidates.map(result => {
    const rows = Object.fromEntries(COMPARED.map(([key, , pick]) => [key, paired(pick(result), pick(reference))]));
    const ruleOn = Object.fromEntries(GRIDS.map(([grid]) => {
      const { mean: gain, interval, perWindow } = rows[grid];
      return [grid, gain > GAIN && interval[0] > 0 && MIXED.every(name => perWindow[name] >= -TIE)];
    }));
    return [result.table, { ...rows, ruleOn, ruleMet: Object.values(ruleOn).every(Boolean) }];
  }));
  fs.writeFileSync(path.join(dir, 'report.json'), `${JSON.stringify({ reference: REFERENCE, rule: RULE, comparisons, tables }, null, 2)}\n`);

  const f = value => (Number.isFinite(value) ? value.toFixed(3) : 'n/a');
  const signed = value => (Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(3)}` : 'n/a');
  const mb = value => `${(value / 1e6).toFixed(2)} MB`;
  const met = value => (value ? 'MET' : 'NOT MET');
  const names = reference.protocol.windows;
  const lines = ['# Word tables for the local engine', '', '## Decision rule', '', RULE, ''];
  if (!candidates.length) lines.push(`No candidate measured: only ${REFERENCE}.`);
  for (const [name, c] of Object.entries(comparisons)) {
    const grids = GRIDS.map(([grid, label]) => `${label} ${met(c.ruleOn[grid])} (${signed(c[grid].mean)}, interval ${signed(c[grid].interval[0])} to ${signed(c[grid].interval[1])}; ${MIXED.map(window => `${window} ${signed(c[grid].perWindow[window])}`).join(', ')})`);
    lines.push(`- ${name}: rule ${met(c.ruleMet)}. ${grids.join('; ')}.`);
  }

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
    for (const name of names) lines.push(`| ${[name, ...tables.map(result => f(pick(result).perWindow[name]))].join(' | ')} |`);
  };
  const edges = gridEdges();
  const edgeOf = (grid, result) => edgeText(edges.find(([label]) => label === grid)[1](result));

  section('Held-out choices on the edge of a grid', 'With the number of windows that chose that value. A choice on an edge may be cut off by the grid.');
  header('Table', edges.map(([label]) => label));
  for (const result of tables) lines.push(`| ${[result.table, ...edges.map(([, of]) => edgeText(of(result)))].join(' | ')} |`);

  for (const [grid, label, taus] of GRIDS) {
    section(`Protocol: clusters as groups, ${label}`, `Tasked tabs; all settings chosen leave-one-window-out, tau from ${taus.join(', ')}.${grid === 'earlier' ? ' This grid is kept for comparison with embedders.md.' : ''} In-sample: the one best setting over all windows (optimistic).`);
    scoreTable(result => result.cluster[grid].heldOut, ['in-sample, all', 'in-sample setting', 'tau on an edge'], result => [f(result.cluster[grid].inSample.all), result.cluster[grid].inSample.setting.replaceAll('|', ', '), edgeOf(`protocol tau, ${label}`, result)]);
    lines.push('');
    perWindow(result => result.cluster[grid].heldOut);
  }

  section('Protocol: plan upkeep', 'Held-out F1 by share of tabs hidden, from gold groups (optimistic).');
  header('Table', [...SHARES.map(share => `${share * 100}%`), ...SHARES.map(share => `${share * 100}% mixed`)]);
  for (const result of tables) lines.push(`| ${[result.table, ...result.upkeep.heldOut.map(row => f(row.all)), ...result.upkeep.heldOut.map(row => f(row.mixed))].join(' | ')} |`);

  const onWords = channels => Object.entries(channels).filter(([, channel]) => channel === 'words').map(([name]) => name).join(', ') || 'none';
  section('Product as shipped', `clusterTabs with its fixed thresholds, vectors from embedWindow on the packaged table. The threshold (tau ${LOCAL_SETTINGS.vectors.tau}) was tuned for ${REFERENCE}; a new table would ship with its own. "On words" lists windows where the vectors were dropped for title words.`);
  lines.push('Tasked tabs:', '');
  scoreTable(result => result.product.tasked, ['on words'], result => [onWords(Object.fromEntries(Object.entries(result.product.windows).map(([name, w]) => [name, w.channel])))]);
  lines.push('', 'All tabs:', '');
  scoreTable(result => result.product.all);
  lines.push('');
  perWindow(result => result.product.tasked);
  const disagree = tables.filter(result => Object.values(result.product.windows).some(w => !w.planLocallyAgrees)).map(result => result.table);
  lines.push('', `planLocally gives the groups of clusterTabs: ${disagree.length ? `NO for ${disagree.join(', ')}` : 'yes on every window'}.`);

  section('Product, threshold re-chosen', `clusterTabs of a temporary copy of src with only LOCAL_SETTINGS.vectors.tau replaced, tau chosen leave-one-window-out on tasked tabs over the wide grid. The rest of the product code is as shipped, so the oversize fallback and the rule for other scripts apply. That rule's scale of title words follows tau, as it would in the product.`);
  lines.push('Tasked tabs:', '');
  scoreTable(result => result.product.rechosen.tasked, ['on words', 'tau on an edge'], result => [onWords(result.product.rechosen.channels), edgeOf('product tau, wide grid', result)]);
  lines.push('', 'All tabs:', '');
  scoreTable(result => result.product.rechosen.all);
  lines.push('', 'Per window, tasked tabs:', '');
  perWindow(result => result.product.rechosen.tasked);
  lines.push('', 'Per window, all tabs:', '');
  perWindow(result => result.product.rechosen.all);
  lines.push('', 'Tau chosen for each window held out:', '');
  header('Window', tables.map(result => result.table));
  for (const name of names) lines.push(`| ${[name, ...tables.map(result => result.product.rechosen.heldOutTaus[name])].join(' | ')} |`);

  section('Product upkeep (attachTabs, tasked tabs)', `Shipped: title words only at theta ${LOCAL_SETTINGS.attach.theta}, so it does not depend on the table. With vectors: an evaluation-only path of attachTabs, theta chosen leave-one-window-out.`);
  header('Table', [...SHARES.map(share => `shipped ${share * 100}%`), ...SHARES.map(share => `vectors ${share * 100}%`)]);
  for (const result of tables) lines.push(`| ${[result.table, ...result.attach.shipped.map(row => f(row.all)), ...result.attach.withVectors.heldOut.map(row => f(row.all))].join(' | ')} |`);

  section(`Paired with ${REFERENCE}`, `Candidate minus reference over windows, each table with its own chosen settings. Better and worse: by more than ${TIE}. Interval: 95% percentile bootstrap over windows, ${RESAMPLES} resamples, seed ${BOOTSTRAP_SEED}.`);
  header('Table and measure', ['mean difference', 'interval', 'better', 'worse', ...MIXED]);
  for (const [name, c] of Object.entries(comparisons)) {
    for (const [key, label] of COMPARED) {
      const row = c[key];
      lines.push(`| ${[`${name}: ${label}`, signed(row.mean), `${signed(row.interval[0])} to ${signed(row.interval[1])}`, row.better, row.worse, ...MIXED.map(window => signed(row.perWindow[window]))].join(' | ')} |`);
    }
  }
  for (const [key, label] of COMPARED) {
    lines.push('', `Per window, ${label}:`, '');
    header('Window', candidates.map(result => result.table));
    for (const name of names) lines.push(`| ${[name, ...candidates.map(result => signed(comparisons[result.table][key].perWindow[name]))].join(' | ')} |`);
  }

  section('Cost', 'Times are medians of 9 on the measuring computer; they are disturbed when other processes run beside them. Heap and array buffers: what the worker holds once the table is parsed (needs --expose-gc).');
  header('Table', ['dimension', 'packaged', 'deflated', 'parse', 'embed 100 tabs', 'embed 500 tabs', 'heap', 'array buffers']);
  for (const { table, dim, cost } of tables) {
    lines.push(`| ${[table, dim, mb(cost.bytes), mb(cost.deflatedBytes), `${cost.parseMs.toFixed(1)} ms`, `${cost.embedMs[100].toFixed(1)} ms`, `${cost.embedMs[500].toFixed(1)} ms`, cost.memory ? mb(cost.memory.heap) : 'n/a', cost.memory ? mb(cost.memory.arrayBuffers) : 'n/a'].join(' | ')} |`);
  }

  section('Controls');
  for (const result of tables) {
    const { ablationMaxDifference: difference, ablationMaxWindowDifference: single, matchesPackagedTable: packaged } = result.controls;
    if (difference !== undefined) {
      // local-embedders.mjs refuses a baseline that is further off than this.
      const older = Math.max(difference, single) > 5e-5 ? ' The code before this change gives the same values, so the record is older than the present windows and word rules.' : '';
      lines.push(`- ${result.table}: distance from results/ablation.json (held-out clusters on the earlier grid, and upkeep): largest of the means ${difference.toFixed(4)}, largest of a single window ${single.toFixed(4)}.${older}`);
    }
    if (packaged !== undefined) lines.push(`- ${result.table}: packaged bytes ${packaged ? 'equal' : 'DIFFER FROM'} models/potion-base-4M.int8.bin (sha256).`);
    const copy = result.product.rechosen.copyAgreesAtShippedTau;
    if (copy !== undefined) lines.push(`- ${result.table}: the copy of src at tau ${LOCAL_SETTINGS.vectors.tau} ${copy ? 'scores as' : 'DOES NOT score as'} the product.`);
  }

  section('Model files', 'sha256 of the files each table was measured from. Code and fixtures of every result equal those here.');
  header('Table', MODEL_FILES);
  for (const { table, fingerprint } of tables) lines.push(`| ${[table, ...fingerprint.model.map(entry => entry.sha256)].join(' | ')} |`);

  fs.writeFileSync(path.join(dir, 'report.md'), `${lines.join('\n')}\n`);
  console.log(`wrote ${path.join(dir, 'report.md')} and report.json`);
  for (const [name, c] of Object.entries(comparisons)) console.log(`${name}: decision rule ${c.ruleMet ? 'met' : 'not met'}`);
  for (const { table, fingerprint } of tables) console.log(`${table}: ${fingerprint.model.map(entry => `${entry.file} ${entry.sha256}`).join(', ')}`);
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

if (reportDir && !label && !argv.length) await report(reportDir);
else if (!reportDir && label && outDir && argv.length === 1) await measure(argv[0], label, outDir, keepTable);
else {
  console.error(USAGE);
  process.exit(2);
}
