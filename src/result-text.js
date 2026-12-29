/**
 * What a cleanup, Apply or Ungroup did, as one line of text. Pure: it reads
 * fixed fields and counts of a result and calls nothing in Chrome, so the popup
 * that waited for a result and one opened later say the same.
 */

/** Why the chosen engine's answer was not used, by the cleanup's fixed fallback code. */
export const FALLBACK_REASONS = {
  quota: 'the engine\'s quota is used up',
  auth: 'the API key is missing or was rejected',
  origin: 'Ollama refused the extension',
  timeout: 'the engine did not answer in time',
  permission: 'access to the engine is not allowed in Chrome',
  refusal: 'the provider declined this window',
  max_tokens: 'the engine\'s answer was cut off',
  rejected: 'the provider rejected the request',
  network: 'the provider could not be reached'
};

/** The start setting that lets the extension use an Ollama server. */
export const OLLAMA_ORIGINS_SETTING = 'OLLAMA_ORIGINS=chrome-extension://*';

/** Sources of a result that kept or put back an earlier grouping instead of planning anew. */
const REUSED_SOURCES = new Set(['exact-cache', 'stored-plan', 'plan-upkeep', 'kept-changes']);
/** What to look at after a cleanup, by quality code; 'oversized' alone is a diagnostic. */
const REVIEW_NOTES = {
  generic: 'At least one has a very general name, so you may want to rename it.',
  regional: 'At least one is named after a region but holds other tabs too, so you may want to check it.',
  too_many: 'That is a lot of groups, so you may want to merge some.'
};

export const plural = (n, one, many) => `${Number(n).toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const whole = value => Math.max(0, Math.floor(Number(value) || 0));
const groupsPhrase = n => plural(n, 'group', 'groups');

export const isReusedResult = result => REUSED_SOURCES.has(result?.source);

/**
 * The closures Chrome confirmed, beside the number announced before the click
 * (`expectedClosures`, when one was) if the two differ. Refused tabs were asked
 * to close and did not: Chrome refused, or the page asked first. Of unknown
 * ones Chrome did not say whether they closed.
 */
function closures({ duplicateTabsClosed, duplicateTabsRefused, duplicateTabsUnknown, expectedClosures }) {
  const closed = whole(duplicateTabsClosed);
  const refused = whole(duplicateTabsRefused);
  const unknown = whole(duplicateTabsUnknown);
  const announced = Number.isInteger(expectedClosures) ? expectedClosures : closed;
  const lead = closed > 0 ? ` Closed ${plural(closed, 'duplicate tab', 'duplicate tabs')}` : ' Closed no duplicate tabs';
  if (refused > 0 || unknown > 0) {
    const parts = [
      announced > closed ? `${announced} expected` : '',
      refused > 0 ? `${plural(refused, 'tab', 'tabs')} did not close when asked and ${refused === 1 ? 'stays' : 'stay'} open` : '',
      unknown > 0 ? `Chrome did not say whether ${unknown === 1 ? '1 more' : `${unknown} more`} closed` : '',
      announced - closed - refused - unknown > 0 ? 'the rest were left open' : ''
    ];
    return `${lead} (${parts.filter(Boolean).join('; ')}).`;
  }
  if (announced > closed) return `${lead} (${announced} expected; the rest changed or were protected, so they stay open).`;
  if (closed > announced) return `${lead} (${closed - announced} more than announced).`;
  return closed > 0 ? `${lead}.` : '';
}

/** Why the engine's answer was not used, with what to do and what may have left the browser. */
function engineReason({ fallbackCode, fallbackHttpStatus, fallbackReason, dispatched, engineName }) {
  if (fallbackCode === 'permission') {
    return dispatched
      ? `access to ${engineName || 'the engine'} was withdrawn while the request was running, so tab data may already have been sent; allow it in Settings`
      : `${FALLBACK_REASONS.permission}, so nothing was sent; allow it in Settings`;
  }
  // The number alone, never the wording it stood in.
  const httpStatus = whole(fallbackHttpStatus ?? /\bHTTP ([1-5]\d{2})\b/.exec(String(fallbackReason || ''))?.[1]);
  // Ollama has no account and no key: only its own setting lets the extension in.
  if (fallbackCode === 'origin') return `${FALLBACK_REASONS.origin}, HTTP 403; start it with ${OLLAMA_ORIGINS_SETTING} and try again`;
  if (httpStatus === 402) return 'the credit of your provider account is used up, HTTP 402';
  return `${FALLBACK_REASONS[fallbackCode] || 'the engine failed'}${httpStatus ? `, HTTP ${httpStatus}` : ''}`;
}

/** A late grouping that will not come, and why when that is known. */
export function describeLateFailure({ code = null, httpStatus = null, engineName } = {}) {
  const reason = code ? ` (${engineReason({ fallbackCode: code, fallbackHttpStatus: httpStatus, dispatched: true, engineName })})` : '';
  return { type: 'warning', text: `The late grouping did not come through${reason}; the local grouping stays.` };
}

/** Why a waiting late grouping cannot be applied now: it belongs to another engine, model or strategy. */
export function describeOfferOrigin({ madeWith, engineName, sameEngine, sameStrategy }) {
  const engine = engineName || 'another engine';
  const how = !sameStrategy ? `${madeWith?.strategy === 'site' ? 'By site category' : 'By task'} and ${engine}`
    : sameEngine ? `another ${engineName || 'engine'} model`
      : engine;
  return `This grouping was made with ${how}. Switch back to apply it.`;
}

/** The upkeep line: the last plan kept or put back, and its new tabs placed on this device. Only what happened. */
function upkeepLine(r) {
  const attached = whole(r.upkeepAttached);
  const review = whole(r.upkeepReview);
  // Tabs that Chrome refused are named on their own.
  const loose = Math.max(0, whole(r.unplacedTabs) - whole(r.upkeepFailed));
  const created = whole(r.groupsCreated);
  const added = [
    attached > 0 ? `${plural(attached, 'new tab', 'new tabs')} to existing groups` : '',
    review > 0 ? `${plural(review, 'tab', 'tabs')} to Review Later` : ''
  ].filter(Boolean);
  const clauses = [
    added.length > 0 ? `Added ${added.join(', ')}` : '',
    loose > 0 ? `${plural(loose, 'tab', 'tabs')} left ungrouped` : ''
  ].filter(Boolean);
  const made = created > 0 ? `Placed ${groupsPhrase(created)}` : '';
  if (clauses.length === 0) return `${made || 'Kept the groups'}; no request sent.`;
  return `${made ? `${made}. ` : ''}${clauses.join('; ')}; no request sent.`;
}

/** What exists and what is missing after Chrome took only part of a grouping. */
function shortfall(r) {
  const created = whole(r.groupsCreated);
  const total = Math.max(whole(r.groupsAttempted), created);
  // Chrome refused the name and colour: a group that was there keeps those it had.
  const notUpdated = Math.min(whole(r.titlesKept), whole(r.titlesFailed));
  const unnamed = whole(r.titlesFailed) - notUpdated;
  // Tabs that Chrome refused are named on their own, and the upkeep line has its own count.
  const loose = whole(r.unplacedTabs) - whole(r.ungroupFailed) - whole(r.upkeepFailed);
  const byUpkeep = r.source === 'plan-upkeep' && total <= created;
  const missing = [
    unnamed > 0 ? `${plural(unnamed, 'group has', 'groups have')} no name yet.` : '',
    notUpdated > 0 ? `${plural(notUpdated, 'group', 'groups')} could not be updated.` : '',
    whole(r.upkeepFailed) > 0 ? `${plural(whole(r.upkeepFailed), 'new tab', 'new tabs')} could not be added.` : '',
    whole(r.ungroupFailed) > 0 ? `${plural(whole(r.ungroupFailed), 'tab', 'tabs')} could not be ungrouped.` : '',
    !byUpkeep && loose > 0 ? `${plural(loose, 'tab', 'tabs')} left ungrouped.` : ''
  ].filter(Boolean);
  let lead = '';
  if (total > created && created === 0 && r.source === 'plan-upkeep') lead = 'The groups already here were kept.';
  else if (total > created) lead = created > 0 ? `${created} of ${total} groups placed.` : 'Chrome refused the grouping, so no groups were created.';
  else if (byUpkeep) lead = upkeepLine(r);
  else if (created > 0) lead = `${groupsPhrase(created)} placed.`;
  if (total <= created && missing.length === 0) missing.push('Chrome did not make every change.');
  return [lead, ...missing].filter(Boolean).join(' ');
}

function describeCleanup(r) {
  const groups = whole(r.groupsCreated);
  const closedNote = closures(r);
  const looseNote = whole(r.unplacedTabs) > 0 ? ` ${plural(whole(r.unplacedTabs), 'tab', 'tabs')} left ungrouped.` : '';
  const lateNote = r.planPending ? ' The model is still answering; its grouping will be offered here.'
    : r.lateFailure ? ` ${describeLateFailure({ ...r.lateFailure, engineName: r.engineName }).text}` : '';
  const type = r.lateFailure ? 'warning' : 'success';
  const unchanged = closedNote.trim() || 'Nothing changed.';

  if (r.planOffer) return { type: 'warning', text: `${unchanged} A late grouping for this window is waiting below.` };
  if (r.outcome === 'partial' || r.outcome === 'failed') {
    const engineNote = r.fallbackUsed ? ` The engine was not used: ${engineReason(r)}.` : '';
    return {
      type: r.outcome === 'failed' ? 'error' : 'warning',
      text: `${shortfall(r)}${engineNote}${closedNote}${lateNote}${r.planPending ? '' : ' Try again.'}`
    };
  }
  if (r.source === 'plan-upkeep') return { type, text: `${upkeepLine(r)}${closedNote}` };
  if (r.source === 'kept-changes') return { type, text: `Kept the groups as you arranged them; nothing was sent.${closedNote}${looseNote}` };
  if (isReusedResult(r)) return { type, text: `Reused the earlier grouping for unchanged tabs; nothing was sent.${closedNote}${looseNote}` };
  if (groups === 0) {
    if (r.planPending) return { type: 'warning', text: `${unchanged}${lateNote}` };
    if (whole(r.duplicateTabsClosed) > 0) return { type, text: `Cleanup complete.${closedNote}${looseNote}${lateNote}` };
    const tooFew = Number.isFinite(r.totalTabs) && r.totalTabs < 2;
    return { type: 'warning', text: `${tooFew ? `There are too few tabs to group.${closedNote}` : unchanged}${looseNote}${lateNote}` };
  }
  const sorted = `Sorted into ${groupsPhrase(groups)}`;
  const notes = `${closedNote}${looseNote}${lateNote}`;
  // A valid answer, not a provider failure: the model filed everything under Review Later.
  if (r.planReviewOnly) return { type: 'warning', text: `${sorted} on this device, because the model's answer held no group that could be used.${notes}` };
  if (r.fallbackUsed) return { type: 'warning', text: `${sorted} on this device (${engineReason(r)}).${notes}` };
  const review = (r.qualityCodes || []).filter(code => Object.hasOwn(REVIEW_NOTES, code)).map(code => ` ${REVIEW_NOTES[code]}`).join('');
  const where = r.source === 'cloud-plan' ? ` from ${r.engineName || 'the model'}'s plan` : ' on this device';
  return { type: review ? 'warning' : type, text: `${sorted}${where}.${review}${notes}` };
}

function describeApply(r) {
  const groups = whole(r.groupsCreated);
  if (r.reason === 'changed') return { type: 'warning', text: 'The window changed, so the late grouping was dropped. Run a cleanup again.' };
  if (r.reason === 'settings-changed') return { type: 'warning', text: 'The late grouping was made with another engine, model or strategy. Switch back to apply it.' };
  if (r.reason === 'failed' || r.outcome === 'partial' || r.outcome === 'failed') {
    if (groups === 0) {
      return { type: 'error', text: `Chrome refused the late grouping, so it was not applied. ${r.offerKept ? 'You can apply it again.' : 'It no longer waits. Run a cleanup again.'}` };
    }
    return { type: 'warning', text: `${shortfall(r)} ${r.offerKept ? 'Apply again to finish.' : 'Run a cleanup again to finish.'}` };
  }
  if (r.success === false || r.reason) return { type: 'warning', text: 'No late grouping is waiting for this window.' };
  if (groups === 0) return { type: 'warning', text: 'The late grouping changed nothing.' };
  return { type: 'success', text: `Applied the late grouping: ${groupsPhrase(groups)}.` };
}

function describeUngroup(r) {
  if (r.outcome === 'partial' || r.outcome === 'failed') {
    const done = whole(r.ungroupedCount);
    return {
      type: r.outcome === 'failed' ? 'error' : 'warning',
      text: `${plural(whole(r.remainingGroups), 'group remains', 'groups remain')}${done > 0 ? ` (${plural(done, 'tab', 'tabs')} ungrouped)` : ''}. Try Ungroup again.`
    };
  }
  return { type: 'success', text: Number.isFinite(r.ungroupedCount) ? `Ungrouped ${plural(r.ungroupedCount, 'tab', 'tabs')}.` : 'Groups removed.' };
}

// Each kind in a sentence that says it stopped, and what may have changed by then.
const STOPPED = {
  cleanup: { what: 'the cleanup', next: 'Some tabs may already be grouped. You can run it again.' },
  apply: { what: 'applying the late grouping', next: 'Some tabs may already be grouped. You can try again.' },
  ungroup: { what: 'ungrouping', next: 'Some tabs may already be ungrouped. You can try again.' }
};
const FAILURE_CAUSES = {
  'window-closed': 'This window is no longer open',
  storage: 'Foldnex could not read or save its data',
  'chrome-refused': 'Chrome refused a change',
  setup: 'The chosen engine is not set up'
};

/** An operation that did not finish, by the worker's fixed code. */
function describeFailure(kind, r) {
  if (r.code === 'busy') return { type: 'warning', text: 'Foldnex is still busy. Wait for it to finish, then try again.' };
  const { what, next } = STOPPED[kind] || STOPPED.cleanup;
  const cause = FAILURE_CAUSES[r.code];
  const lead = cause ? `${cause}, so ${what} stopped.` : `${what[0].toUpperCase()}${what.slice(1)} stopped before it finished.`;
  // It never got as far as every announced tab, so the two numbers are not compared.
  const closedNote = closures({ duplicateTabsClosed: r.duplicateTabsClosed });
  const then = r.code === 'window-closed' ? '' : r.code === 'setup' ? ` Check it in Settings. ${next}` : ` ${next}`;
  return { type: 'error', text: `${lead}${closedNote}${then}` };
}

/**
 * The line for a finished operation. `kind` is cleanup, apply or ungroup.
 * `result` is the operation's result, or the summary the worker kept of it with
 * its `outcome`. A failure carries a `code` of FAILURE_CODES. The caller may add
 * `dispatched`, `engineName` (of the result's provider), `expectedClosures`
 * (announced before the click), `planPending` and `lateFailure`.
 * @returns {{type: 'success'|'warning'|'error', text: string}}
 */
export function describeResult(kind, result) {
  const r = result || {};
  if (r.outcome === 'interrupted') {
    return {
      type: 'warning',
      text: `The last ${kind} was interrupted when the extension restarted. It was not resumed; some tabs may already have changed. Run it again if needed.`
    };
  }
  if (r.code) return describeFailure(kind, r);
  const { type, text } = (kind === 'apply' ? describeApply : kind === 'ungroup' ? describeUngroup : describeCleanup)(r);
  const moreClosed = Number.isInteger(r.expectedClosures) && whole(r.duplicateTabsClosed) > r.expectedClosures;
  return {
    type: type === 'success' && (r.notRemembered || moreClosed) ? 'warning' : type,
    text: `${text}${r.notRemembered ? ' This result could not be saved, so the next cleanup plans again.' : ''}`
  };
}
