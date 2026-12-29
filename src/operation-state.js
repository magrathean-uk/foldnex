/**
 * The worker's record of the one cleanup, Apply or Ungroup in progress, and of
 * the recent outcome for each window, so a popup that opens (or reopens) can
 * say what is happening instead of guessing from its own messages.
 *
 * It also holds the shared lock: starting a second operation while one runs is
 * refused, whatever its window.
 *
 * Privacy: nothing here holds a tab, title, address or group name. An
 * operation in a private window lives in worker memory only; ordinary windows
 * are mirrored to session storage (never local), which Chrome clears when the
 * browser closes. A worker that restarts finds an in-flight operation in
 * session storage, reports it as interrupted and never resumes it.
 */

import { QUALITY_CODES } from './run-quality.js';

export const OPERATION_STATE_KEY = 'foldnex_operation_state_v1';
/** How long a finished operation's outcome is offered to a reopened popup. */
export const RECENT_OUTCOME_MS = 10 * 60 * 1000;
/** A promised late reply is dropped from the record after this long without news (it lands within 30 s or never). */
export const LATE_REPLY_MS = 60 * 1000;
/** Outcomes kept for windows other than the one asked about (ordinary windows only). */
const MAX_RECENT = 8;

const KINDS = new Set(['cleanup', 'apply', 'ungroup']);
const PHASES = new Set(['starting', 'duplicates', 'planning', 'requesting', 'placing', 'applying', 'ungrouping']);
const OUTCOMES = new Set(['complete', 'partial', 'failed', 'unchanged', 'interrupted']);
/** Why an operation could not run or finish, as told to the popup. The raw error stays in the worker's console. */
export const FAILURE_CODES = Object.freeze(['busy', 'window-closed', 'storage', 'chrome-refused', 'setup', 'unexpected']);

/** The fixed code for an error thrown during an operation. */
export function classifyFailure(error) {
  if (FAILURE_CODES.includes(error?.code)) return error.code;
  const message = String(error?.message || '');
  if (/no window with id|no current window|window (?:was |is )?closed/i.test(message)) return 'window-closed';
  if (/tabs? cannot be|dragging a tab|no (?:tab|group) with id|cannot (?:group|move|edit)/i.test(message)) return 'chrome-refused';
  if (/quota|storage|IO error|corruption/i.test(message)) return 'storage';
  if (/not configured|API key|unsupported/i.test(message)) return 'setup';
  return 'unexpected';
}

let operationCounter = 0;

function newOperationId() {
  operationCounter += 1;
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
  return `op-${Date.now().toString(36)}-${operationCounter}-${random}`;
}

/** Only fixed, content-free fields of a result survive into the outcome. */
function summarise(result) {
  const summary = {};
  for (const key of ['groupsCreated', 'duplicateTabsClosed', 'duplicateTabsRefused', 'duplicateTabsUnknown', 'ungroupedCount', 'remainingGroups', 'unplacedTabs', 'upkeepAttached', 'upkeepReview',
    'tabsConfirmed', 'totalTabs', 'groupsFailed', 'titlesFailed', 'titlesKept', 'upkeepFailed', 'ungroupFailed']) {
    const value = Number(result?.[key]);
    if (Number.isFinite(value) && value >= 0) summary[key] = value;
  }
  for (const key of ['source', 'fallbackCode', 'provider', 'reason']) {
    if (typeof result?.[key] === 'string' && result[key].length <= 40) summary[key] = result[key];
  }
  for (const key of ['fallbackUsed', 'planReviewOnly', 'planOffer', 'planEngine', 'offerKept', 'notRemembered']) {
    if (result?.[key]) summary[key] = true;
  }
  // The status alone, never the wording it stood in.
  const httpStatus = Number(/\bHTTP (\d{3})\b/.exec(String(result?.fallbackReason || ''))?.[1]);
  if (httpStatus) summary.fallbackHttpStatus = httpStatus;
  const codes = (Array.isArray(result?.qualityCodes) ? result.qualityCodes : []).filter(code => QUALITY_CODES.includes(code));
  if (codes.length > 0) summary.qualityCodes = codes;
  if (Number.isFinite(Number(result?.groupsAttempted))) summary.groupsAttempted = Number(result.groupsAttempted);
  return summary;
}

/**
 * @param {object} [deps]
 * @param {() => number} [deps.now]
 * @param {() => object|null} [deps.session] chrome.storage.session, when available
 * @param {(windowId: number) => Promise<boolean|null>} [deps.isPrivate] true/false, null when unknown
 * @param {() => void} [deps.onChange] called after every change (the worker tells open popups)
 */
export function createOperationTracker({ now = () => Date.now(), session = () => globalThis.chrome?.storage?.session, isPrivate = async () => null, onChange = () => {} } = {}) {
  let active = null;        // the operation in flight, in this worker only
  let recent = new Map();   // windowId -> outcome
  let lateWaiting = new Map(); // windowId -> {operationId, incognito:false}: a reply was promised and has not landed
  let lateFailures = new Map(); // windowId -> {operationId, code, httpStatus, at}: a promised reply that will not come (ordinary windows only)
  let writeChain = Promise.resolve();
  let loading = true;
  let dirtyWhileLoading = false;

  /** Ordinary windows only are mirrored; an unknown window is treated as private. */
  function persist() {
    const store = session();
    if (!store?.set) return writeChain;
    if (loading) {
      dirtyWhileLoading = true;
      return writeChain;
    }
    const stored = {
      active: active && active.incognito === false ? publicActive(active) : null,
      recent: [...recent.entries()].filter(([, outcome]) => outcome.incognito === false).map(([windowId, outcome]) => ({ ...outcome, windowId })),
      lateFailures: [...lateFailures.entries()].map(([windowId, failure]) => ({ ...failure, windowId }))
    };
    writeChain = writeChain.then(() => store.set({ [OPERATION_STATE_KEY]: stored })).catch(() => {});
    return writeChain;
  }

  function publicActive(op) {
    const out = {
      operationId: op.operationId,
      kind: op.kind,
      windowId: op.windowId,
      incognito: op.incognito,
      phase: op.phase,
      startedAt: op.startedAt,
      updatedAt: op.updatedAt,
      dispatched: op.dispatched
    };
    // A provider is named only once a request has gone out.
    if (op.dispatched && op.provider) out.provider = op.provider;
    if (op.reuse) out.reuse = op.reuse;
    return out;
  }

  const changed = () => {
    persist();
    try { onChange(); } catch { /* nobody is listening */ }
  };

  function pruneRecent() {
    const cutoff = now() - RECENT_OUTCOME_MS;
    for (const [entries, timeOf] of [[recent, outcome => outcome.finishedAt], [lateFailures, failure => failure.at]]) {
      // Newest first by when they ended, not by their place in the map: what an
      // earlier worker left is added after this one's own first runs.
      const newest = [...entries].reverse().sort(([, a], [, b]) => timeOf(b) - timeOf(a));
      newest.forEach(([windowId, entry], index) => { if (index >= MAX_RECENT || timeOf(entry) < cutoff) entries.delete(windowId); });
    }
  }

  /** Read what an earlier worker left. Whatever was in flight is interrupted, never resumed. */
  const restored = (async () => {
    let data = null;
    try { data = (await session()?.get?.(OPERATION_STATE_KEY))?.[OPERATION_STATE_KEY]; } catch { /* nothing kept */ }
    loading = false;
    if (!data || typeof data !== 'object') {
      if (dirtyWhileLoading) await persist();
      return;
    }
    // Older entries go first so equal timestamps still favour this worker's outcomes.
    const earlierFailures = new Map();
    const earlierRecent = new Map();
    for (const entry of Array.isArray(data.lateFailures) ? data.lateFailures : []) {
      const { windowId, ...failure } = entry || {};
      if (Number.isInteger(windowId) && Number.isFinite(failure.at) && !recent.has(windowId)
        && !lateFailures.has(windowId) && active?.windowId !== windowId) earlierFailures.set(windowId, failure);
    }
    for (const entry of Array.isArray(data.recent) ? data.recent : []) {
      if (Number.isInteger(entry?.windowId) && OUTCOMES.has(entry.outcome) && entry.incognito === false && Number.isFinite(entry.finishedAt)) {
        const { windowId, ...outcome } = entry;
        if (!recent.has(windowId)) earlierRecent.set(windowId, outcome);
      }
    }
    const lost = data.active;
    const lostStartedAt = Number(lost?.startedAt) || now();
    // Only a later run, recorded by this worker, outranks the lost one; the
    // window's outcome from before it does not.
    if (lost && Number.isInteger(lost.windowId) && lost.incognito === false && KINDS.has(lost.kind)
      && !recent.has(lost.windowId)) {
      earlierRecent.delete(lost.windowId);
      earlierRecent.set(lost.windowId, {
        operationId: String(lost.operationId || ''),
        kind: lost.kind,
        incognito: false,
        outcome: 'interrupted',
        startedAt: lostStartedAt,
        finishedAt: now(),
        summary: {}
      });
    }
    recent = new Map([...earlierRecent, ...recent]);
    lateFailures = new Map([...earlierFailures, ...lateFailures]);
    // A reply promised before the restart can no longer arrive, so none is restored.
    pruneRecent();
    await persist();
  })();

  /**
   * Take the lock. Returns null when an operation is already running (the
   * caller refuses), otherwise a handle to report phases and finish.
   */
  function begin(kind, windowId) {
    if (!KINDS.has(kind)) throw new Error('Unknown operation');
    if (active) return null;
    // A new run on a window supersedes any reply promised to an earlier one.
    if (Number.isInteger(windowId)) {
      lateWaiting.delete(windowId);
      lateFailures.delete(windowId);
    }
    const startedAt = now();
    const op = {
      operationId: newOperationId(),
      kind,
      windowId: Number.isInteger(windowId) ? windowId : null,
      incognito: null,
      phase: 'starting',
      startedAt,
      updatedAt: startedAt,
      dispatched: false,
      provider: null,
      reuse: null
    };
    active = op;
    // A window not yet known to be ordinary is kept in memory only.
    const known = op.windowId === null ? Promise.resolve(null) : Promise.resolve().then(() => isPrivate(op.windowId)).catch(() => null);
    known.then(value => {
      if (active !== op || op.incognito !== null) return;
      op.incognito = value === null ? null : Boolean(value);
      if (op.incognito === false) persist();
    });
    try { onChange(); } catch { /* nobody is listening */ }

    const handle = {
      operationId: op.operationId,
      /** Whether a request has gone out to the provider. */
      dispatched: () => op.dispatched,
      /** Report progress; fixed fields only. */
      phase(update = {}) {
        if (active !== op) return;
        if (PHASES.has(update.phase)) op.phase = update.phase;
        if (typeof update.incognito === 'boolean') op.incognito = update.incognito;
        if (update.dispatched === true) {
          op.dispatched = true;
          if (typeof update.provider === 'string') op.provider = update.provider.slice(0, 40);
        }
        if (typeof update.reuse === 'string') op.reuse = update.reuse.slice(0, 30);
        op.updatedAt = now();
        changed();
      },
      /** Release the lock and record the outcome for the window. `code` says why it failed (FAILURE_CODES). */
      finish(result, { error = false, code = null, lateReply = false } = {}) {
        if (active !== op) return;
        active = null;
        let outcome;
        if (error) outcome = 'failed';
        else if (result?.success === false && result.reason === 'failed') outcome = Number(result.groupsCreated) > 0 ? 'partial' : 'failed';
        else if (result?.success === false && result.reason) outcome = 'unchanged'; // Apply: dropped or nothing waiting
        else if (result?.success === false) outcome = 'failed';
        else outcome = OUTCOMES.has(result?.outcome) ? result.outcome : 'complete';
        const record = {
          operationId: op.operationId,
          kind: op.kind,
          incognito: op.incognito === null ? true : op.incognito,
          outcome,
          startedAt: op.startedAt,
          finishedAt: now(),
          dispatched: op.dispatched,
          summary: summarise(result)
        };
        if (op.dispatched && op.provider) record.provider = op.provider;
        if (outcome === 'failed' && FAILURE_CODES.includes(code)) record.code = code;
        if (op.windowId !== null) {
          recent.delete(op.windowId);
          recent.set(op.windowId, record);
          // A reply that missed the click's deadline is still out: remember it
          // for this window (ordinary windows only; the worker never sends from a private one).
          if (lateReply && !op.lateSettled && record.incognito === false) lateWaiting.set(op.windowId, { operationId: op.operationId, since: now() });
          else lateWaiting.delete(op.windowId);
          if (lateReply && op.lateFailure && record.incognito === false) noteLateFailure(op.windowId, op.operationId, op.lateFailure);
        }
        pruneRecent();
        changed();
      }
    };
    return handle;
  }

  /** Keep why a promised reply will not come: a fixed fallback code and an HTTP status, or nothing known. */
  function noteLateFailure(windowId, operationId, failure) {
    const httpStatus = Number(failure.httpStatus);
    lateFailures.set(windowId, {
      operationId,
      code: typeof failure.code === 'string' && /^[a-z_-]{1,40}$/.test(failure.code) ? failure.code : null,
      httpStatus: Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : null,
      at: now()
    });
  }

  /** A promised late reply landed or was cancelled for the window, or failed (`failure`: { code, httpStatus }). */
  function lateSettled(windowId, failure = null) {
    // Settled before the click that promised it returned: that click must not wait for it.
    if (active && active.windowId === windowId) {
      active.lateSettled = true;
      active.lateFailure = failure;
    }
    const waiting = lateWaiting.get(windowId);
    if (!waiting) return;
    lateWaiting.delete(windowId);
    if (failure) noteLateFailure(windowId, waiting.operationId, failure);
    changed();
  }

  /** A popup has shown this operation's result: later popups are not given it again. */
  async function markShown(operationId) {
    await restored;
    if (typeof operationId !== 'string' || !operationId) return;
    let known = false;
    for (const results of [recent, lateFailures]) {
      for (const [windowId, entry] of results) if (entry.operationId === operationId) known = results.delete(windowId) || known;
    }
    // Popups are not told: the one that showed the result still has it on screen.
    if (known) await persist();
  }

  /**
   * The person cleared the last run: no ordinary window keeps how its last
   * operation ended. One in progress stays, and so does a reply still awaited.
   */
  async function clearFinished() {
    await restored;
    for (const [windowId, outcome] of recent) if (outcome.incognito === false) recent.delete(windowId);
    lateFailures.clear();
    await persist();
  }

  /** The window closed: nothing about it is kept. */
  function forgetWindow(windowId) {
    const forget = () => {
      const had = [recent, lateWaiting, lateFailures].map(entries => entries.delete(windowId)).some(Boolean);
      if (had) changed();
    };
    forget();
    // The closing can be what woke the worker, before it has read what an earlier one left.
    restored.then(forget);
  }

  /**
   * What a popup for `windowId` may know. `incognito` is the popup's own view
   * of its window: an entry recorded for the other kind of window is never
   * shown, even if Chrome reused the number.
   */
  async function snapshot(windowId, { incognito = null } = {}) {
    await restored;
    pruneRecent();
    const matches = entry => entry && (incognito === null || entry.incognito === Boolean(incognito) || entry.incognito === null);
    const out = { windowId: Number.isInteger(windowId) ? windowId : null, active: null, other: null, recent: null, lateReply: false, lateFailure: null, now: now() };
    if (active) {
      const view = publicActive(active);
      if (active.windowId === windowId && matches(active)) out.active = view;
      else out.other = { kind: active.kind, phase: active.phase, startedAt: active.startedAt };
    }
    const outcome = recent.get(windowId);
    if (outcome && matches(outcome)) out.recent = { ...outcome };
    const late = lateWaiting.get(windowId);
    out.lateReply = Boolean(late) && now() - late.since < LATE_REPLY_MS && !(incognito === true);
    const failure = lateFailures.get(windowId);
    if (failure && incognito !== true) out.lateFailure = { ...failure };
    return out;
  }

  return {
    begin,
    snapshot,
    lateSettled,
    markShown,
    clearFinished,
    forgetWindow,
    isBusy: () => active !== null,
    /** The window the running operation works on, or null. */
    activeWindow: () => active?.windowId ?? null
  };
}
