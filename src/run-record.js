/**
 * Foldnex - Run record
 * The record of the last run that Settings and the popup read: how it is built,
 * written and completed.
 */

import { getRunScope } from './run-scope.js';
import { QUALITY_CODES, normaliseQuality } from './run-quality.js';

const RUN_KEY = 'foldnex_last_run';
// Earlier versions kept their last twenty runs here, which nothing showed.
const OLD_RUN_HISTORY_KEY = 'foldnex_run_history_v1';
export const RUN_CLEARED_KEY = 'foldnex_run_history_cleared_at';

// Changes to the run record read before they write, so they take turns: a late
// request that ends while a newer cleanup is recorded, or while Settings clears
// the record, overwrites and brings back nothing. The worker and Settings share
// no memory, so the turns are a lock of the browser where there is one.
let runRecordWrites = Promise.resolve();
function changeRunRecord(task) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request('foldnex-run-record', task);
  const turn = runRecordWrites.then(task);
  runRecordWrites = turn.catch(() => {});
  return turn;
}

/** Keep the record of the last run, in place of the one before it. */
export function recordRun(run) {
  return changeRunRecord(async () => {
    await chrome.storage.local.remove?.([RUN_CLEARED_KEY, OLD_RUN_HISTORY_KEY]);
    await chrome.storage.local.set({ [RUN_KEY]: run });
  });
}

/** Clear the last run, with the list that earlier versions kept, and note when. */
export function clearRunRecord() {
  return changeRunRecord(async () => {
    await chrome.storage.local.remove([RUN_KEY, OLD_RUN_HISTORY_KEY]);
    await chrome.storage.local.set({ [RUN_CLEARED_KEY]: Date.now() });
  });
}

/**
 * Complete the record of a cleanup whose plan was late, once the request has
 * ended. Only that cleanup's own record is changed, and only where it still
 * exists: a newer cleanup, or a record cleared meanwhile, stays as it is.
 */
export function completeLateRun(timestamp, changesFor) {
  return changeRunRecord(async () => {
    const record = (await chrome.storage.local.get(RUN_KEY))[RUN_KEY];
    if (record?.timestamp !== timestamp || record.source !== 'plan-pending') return;
    await chrome.storage.local.set({ [RUN_KEY]: { ...record, ...changesFor(record) } });
  });
}

/**
 * The record of one run. Every kind of run is built here, so that none lacks a
 * field that Settings or the popup reads. Only codes, counts and the engine:
 * no title, address, group name, prompt or answer. `tabsGrouped` counts the
 * tabs Chrome confirmed in a group, `tabsUnplaced` those left without one.
 */
export function runRecord(settings, { meta = null, ...run }) {
  const { provider, requestedModel, groupingStrategy } = getRunScope(settings);
  return {
    timestamp: Date.now(),
    source: 'unknown',
    outcome: 'unchanged',
    strategy: groupingStrategy,
    provider,
    model: groupingStrategy === 'task' ? meta?.model || requestedModel : null,
    reasoningEffort: null,
    groupsCreated: 0,
    groupsAttempted: 0,
    tabsGrouped: 0,
    tabsUnplaced: 0,
    duplicateTabsClosed: 0,
    ...usageFields(meta),
    latencyMs: 0,
    modelCalls: {},
    qualityAssessed: false,
    qualityFlags: [],
    qualityValues: {},
    groupCeiling: null,
    groupLimit: null,
    fallbackCode: null,
    fallbackDetail: null,
    ...run
  };
}

/**
 * Runs what is stored once the strip is regrouped, one write at a time. By then
 * a full disk costs only the memory of the result, never the cleanup, so a
 * failure is noted in `failed` and not thrown.
 */
export function createRemember() {
  const remember = async write => {
    try {
      await write();
    } catch (err) {
      remember.failed = true;
      console.error('[Foldnex] The tabs are grouped, but the result could not be stored:', err?.message);
    }
  };
  remember.failed = false;
  return remember;
}

/** What the provider reported for a request, as a run record keeps it. */
export function usageFields(meta) {
  const usage = meta?.usage || {};
  return {
    promptTokens: Number(usage.promptTokens || 0),
    completionTokens: Number(usage.completionTokens || 0),
    cachedTokens: Number(usage.cachedTokens || 0),
    cacheWriteTokens: Number(usage.cacheWriteTokens || 0),
    reasoningTokens: Number.isFinite(usage.reasoningTokens) ? usage.reasoningTokens : null,
    providerLatencyMs: Number(meta?.latencyMs || 0),
    usageReported: Boolean(meta?.usage)
  };
}

/** Remove what earlier versions kept in run records: the list of earlier runs, group names and quality descriptions. Idempotent; writes only on change. */
export function scrubRunRecordNames() {
  return changeRunRecord(async () => {
    await chrome.storage.local.remove?.(OLD_RUN_HISTORY_KEY);
    const record = (await chrome.storage.local.get(RUN_KEY))[RUN_KEY];
    if (!record || typeof record !== 'object') return;
    // The list of groups held their names, later only their sizes.
    const { groups, ...rest } = record;
    let next = groups === undefined ? null : rest;
    // Older quality entries were descriptions that could name groups: keep fixed codes only.
    const flags = record.qualityFlags;
    if (Array.isArray(flags) && flags.some(flag => typeof flag !== 'string' || !QUALITY_CODES.includes(flag))) {
      const quality = normaliseQuality(flags, record.qualityValues);
      next = { ...(next || record), qualityFlags: quality.codes, qualityValues: quality.values };
    }
    if (next) await chrome.storage.local.set({ [RUN_KEY]: next });
  });
}
