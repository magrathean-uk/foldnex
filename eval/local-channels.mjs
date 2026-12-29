// The similarity channels of local-ablation.mjs and their scores on every window: clusters as
// groups and plan upkeep. In its own module so that a test can count the scoring calls, because
// local-ablation.mjs starts working when it is imported. Not product code.
import { titleTokens } from '../src/planner.js';
import { clusterAssignment, cut, dendrogram } from './local-cluster.mjs';
import { REPS, attachCandidates, hiddenSet, upkeepScore } from './local-upkeep.mjs';
import { cosineMatrix, embed, pairScore, sparseMatrix, urlWords } from './lib.mjs';

// The switches of run-local.mjs.
const EMBEDS = [{ idf: false, center: false }, { idf: true, center: false }, { idf: false, center: true }, { idf: true, center: true }];

const meanOf = values => values.reduce((sum, value) => sum + value, 0) / (values.length || 1);

// --- lexical channels ----------------------------------------------------------------

/** sparseMatrix() over arbitrary token sets: idf-weighted overlap, identical arithmetic. */
function overlapMatrix(sets) {
  const n = sets.length;
  const df = new Map();
  for (const set of sets) for (const token of set) df.set(token, (df.get(token) || 0) + 1);
  const idf = token => Math.log((n + 1) / (df.get(token) + 0.5));
  const norms = sets.map(set => Math.sqrt([...set].reduce((sum, token) => sum + idf(token) ** 2, 0)) || 1);
  const out = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let dot = 0;
      for (const token of sets[i]) if (sets[j].has(token)) dot += idf(token) ** 2;
      out[i * n + j] = out[j * n + i] = dot / (norms[i] * norms[j]);
    }
  }
  return out;
}

export function lexicalMatrix(tabs, kind) {
  if (kind === 'title') return sparseMatrix(tabs);
  const sets = tabs.map(tab => {
    const set = new Set(titleTokens(tab));
    for (const word of urlWords(tab.url).split(' ')) if (word) set.add(word);
    return set;
  });
  return overlapMatrix(sets);
}

// --- scores ----------------------------------------------------------------------------

/** Affinities of a channel on one window: [{id, S, V, wl, sparse}]. */
function affinities(channel, tabs, models) {
  if (channel.lexical) {
    const S = lexicalMatrix(tabs, channel.lexical);
    return [{ id: channel.lexical, S, V: tabs.map(() => new Float64Array(1)), wl: 0, sparse: S }];
  }
  const model = models[channel.model];
  const pairs = tabs.map(tab => [tab.title, urlWords(tab.url)]);
  const sparse = sparseMatrix(tabs);
  const list = [];
  for (const e of EMBEDS) {
    const V = embed(model, pairs, e);
    const dense = cosineMatrix(V);
    for (const wl of channel.wls) {
      list.push({ id: `${e.idf ? 'idf' : 'raw'}${e.center ? '-ctr' : ''}-wl${wl}`, S: wl ? dense.map((value, index) => value + wl * sparse[index]) : dense, V, wl, sparse });
    }
  }
  return list;
}

/**
 * Scores channels one after the other: score(channel) gives {cluster, upkeep}, lists of
 * {key, perWindow} in the order of the grids. `calls` counts the scorings done so far.
 *
 * At a blend weight of zero the affinity is the dense matrix alone, so every channel of one model
 * has the same baseline there. Its scores are kept per model, window, switches and threshold, and
 * a later channel computes only the thresholds that its own grid adds.
 */
export function createChannelScorer({ windows, models = {}, shares, seeds }) {
  const calls = { cluster: 0, upkeep: 0 };
  const baselines = new Map();

  /** The scores already known for this affinity: shared at weight zero, otherwise a new, empty set. */
  function knownScores(channel, name, a) {
    if (!channel.model || a.wl !== 0) return { cluster: new Map(), upkeep: new Map() };
    const key = JSON.stringify([channel.model, name, a.id]);
    if (!baselines.has(key)) baselines.set(key, { cluster: new Map(), upkeep: new Map() });
    return baselines.get(key);
  }

  function score(channel) {
    const reps = channel.lexical ? REPS.filter(rep => rep !== 'centroid') : REPS;
    const cluster = new Map(); // key -> {perWindow}
    const upkeep = new Map(); // key -> {perWindow: name -> f1 per share}
    for (const name of Object.keys(windows).sort()) {
      const tabs = windows[name];
      const n = tabs.length;
      for (const a of affinities(channel, tabs, models)) {
        const known = knownScores(channel, name, a);
        // Made only when a score is missing.
        let tree;
        let perShare;
        for (const tau of channel.taus) {
          if (!known.cluster.has(tau)) {
            tree ??= dendrogram(a.S, n);
            calls.cluster++;
            known.cluster.set(tau, pairScore(clusterAssignment(cut(tree, n, tau), tabs), tabs).f1);
          }
          const key = `${a.id}-t${tau}`;
          if (!cluster.has(key)) cluster.set(key, { key, perWindow: {} });
          cluster.get(key).perWindow[name] = known.cluster.get(tau);
        }
        for (const rep of reps) {
          for (const theta of channel.thetas) {
            const setting = `${rep}|${theta}`;
            if (!known.upkeep.has(setting)) {
              perShare ??= shares.map((share, si) => Array.from({ length: seeds }, (_, seed) => {
                const hidden = hiddenSet(tabs, share, 1000 * (si + 1) + seed + 1);
                return { hidden, candidates: attachCandidates(tabs, hidden, a.S, a.V, a.sparse, a.wl) };
              }));
              known.upkeep.set(setting, perShare.map(runs => meanOf(runs.map(run => {
                calls.upkeep++;
                return upkeepScore(tabs, run.hidden, run.candidates, rep, theta).f1;
              }))));
            }
            const key = `${a.id}|${setting}`;
            if (!upkeep.has(key)) upkeep.set(key, { key, perWindow: {} });
            upkeep.get(key).perWindow[name] = known.upkeep.get(setting);
          }
        }
      }
    }
    return { cluster: [...cluster.values()], upkeep: [...upkeep.values()] };
  }

  return { calls, score };
}
