// Plain descriptions of what Foldnex does now, beside what is saved, and of
// what a recorded run did and did not check. Fixed words only: nothing here
// reads a title, address or group name.

const STATE_LINES = {
  autoGroup: {
    off: ['Off', 'New tabs are not filed into groups automatically.'],
    site: ['Inactive', 'Saved on, but Auto-group works only in By task. It does nothing while By site category is selected.'],
    on: ['On', 'Each new tab joins a matching existing group as it loads.']
  },
  toolbar: {
    off: ['Off', 'The toolbar icon opens the popup.'],
    waiting: ['Awaiting setup', 'Saved on, but the icon still opens the popup until you answer setup there.'],
    on: ['On', 'The toolbar icon cleans up the current window immediately.']
  }
};

const line = ([word, detail]) => ({ word, detail });

/** Auto-group's effective state for the saved switch and strategy. */
export function describeAutoGroup({ enabled, strategy }) {
  if (!enabled) return line(STATE_LINES.autoGroup.off);
  return line(strategy === 'site' ? STATE_LINES.autoGroup.site : STATE_LINES.autoGroup.on);
}

/** Direct toolbar mode: saved on counts only once the setup card has been answered. */
export function describeToolbar({ enabled, setupAnswered }) {
  if (!enabled) return line(STATE_LINES.toolbar.off);
  return line(setupAnswered ? STATE_LINES.toolbar.on : STATE_LINES.toolbar.waiting);
}

/**
 * The line beside the button that lets an engine chosen on another computer be used
 * on this one. `unnoted`: it was chosen here, but Chrome refused the record of that.
 */
export function describeEngineElsewhere(name, { unnoted = false } = {}) {
  const origin = unnoted ? `${name} is saved for By task, but Chrome did not store that it was chosen on this computer.`
    : `${name} was chosen for By task on another computer.`;
  return `${origin} Tabs on this computer are grouped on this device, and nothing is sent to ${name}, until you choose to use it here too.`;
}

const FALLBACK_REASONS = {
  permission: 'Chrome access for this engine was not allowed',
  refusal: 'The provider declined this window',
  max_tokens: 'The answer was cut off at its output limit',
  timeout: 'The provider took too long',
  quota: 'The provider reported that a rate limit, a quota or the credit is used up',
  origin: 'Ollama refused the extension',
  auth: 'The provider did not accept the key',
  network: 'The request could not be sent',
  rejected: 'The provider rejected the request',
  provider_error: 'The provider reported an error'
};
const FIXED_DETAILS = new Set([
  'Host access for this engine is not allowed in Chrome',
  'The provider declined this window',
  'The answer was cut off at its output limit',
  'Provider timed out',
  'Provider quota or rate limit reached',
  'Provider authentication failed',
  'Provider request could not be sent',
  'Provider answer could not be used',
  'Provider request failed'
]);

/** Plain fallback reason from a stored class and detail; free text is never shown. */
export function describeFallback(code, detail) {
  const reason = Object.hasOwn(FALLBACK_REASONS, code) ? FALLBACK_REASONS[code] : null;
  if (!reason) return 'None';
  const known = typeof detail === 'string'
    && (/^Provider returned HTTP [1-5]\d{2}$/.test(detail) || FIXED_DETAILS.has(detail)) ? detail : null;
  return `Used local grouping instead: ${reason}${known && known !== reason ? ` (${known})` : ''}`;
}

const number = value => (Number(value) || 0).toLocaleString('en-GB');
const counted = (value, one) => `${number(value)} ${Number(value) === 1 ? one : `${one}s`}`;

// What each recorded source did, for the person who reads it.
const RUN_SOURCES = {
  'site-category': 'Grouped by site category',
  offline: 'Grouped on this device',
  local: 'Grouped on this device',
  'offline-fallback': 'Local grouping, because the engine gave no usable plan',
  'cloud-plan': 'New plan from the engine',
  'plan-pending': 'Local grouping for now, because the engine’s plan is late',
  'plan-failed': 'Local grouping, because the late plan failed',
  'plan-offer': 'A late plan that you chose to apply',
  'plan-upkeep': 'Kept the earlier plan and placed new tabs',
  'exact-cache': 'Reused the last result',
  'stored-plan': 'Reused the last plan',
  'kept-changes': 'Kept the changes you made to the groups',
  'duplicates-only': 'Closed duplicates only'
};
const MODEL_SOURCES = ['cloud-plan', 'plan-pending', 'plan-failed'];
const LOCAL_BY_FAILURE = ['offline-fallback', 'plan-failed'];

const isOlderRun = run => !Object.hasOwn(RUN_SOURCES, String(run?.source));

/** What a recorded run did. Sources that earlier versions wrote are not explained. */
export function describeRunSource(run) {
  return isOlderRun(run) ? 'Older record: details not shown' : RUN_SOURCES[run.source];
}

/** The fallback line of a run, which also says when its reason is missing. */
export function describeRunFallback(run) {
  const described = describeFallback(run?.fallbackCode, run?.fallbackDetail);
  const text = described === 'None' && LOCAL_BY_FAILURE.includes(run?.source)
    ? 'Used local grouping instead: The reason was not recorded' : described;
  // The outcome says that Chrome applied none of it.
  return run?.outcome === 'failed' ? text.replace(/^Used/, 'Tried') : text;
}

/**
 * What the tab strip shows after a run, from the numbers Chrome confirmed. A
 * partial or refused result says so; a limit is named only when it was reached.
 */
export function describeRunOutcome(run) {
  const groups = Number(run?.groupsCreated) || 0;
  const attempted = Number(run?.groupsAttempted) || 0;
  const duplicates = Number(run?.duplicateTabsClosed) || 0;
  const parts = [];
  if (run?.outcome === 'failed') {
    parts.push(attempted > 0 ? `Chrome applied none of ${counted(attempted, 'group')}` : 'Chrome applied none of the changes');
  } else {
    if (run?.outcome === 'partial') {
      parts.push(attempted > groups ? `Chrome applied ${number(groups)} of ${counted(attempted, 'group')}`
        : 'Chrome applied only part of the changes');
    }
    if (groups > 0) parts.push(`${counted(run.tabsGrouped, 'tab')} in ${counted(groups, 'group')}`);
    else if (run?.outcome !== 'partial' && run?.source !== 'duplicates-only') parts.push('No changes to the groups');
  }
  if (Number(run?.tabsUnplaced) > 0) parts.push(`${counted(run.tabsUnplaced, 'tab')} left ungrouped`);
  if (duplicates > 0) parts.push(`${counted(duplicates, 'duplicate')} closed`);
  if (Number.isFinite(run?.groupLimit) && groups >= run.groupLimit) parts.push(`limit of ${counted(run.groupLimit, 'group')} reached`);
  return parts.join(' · ') || 'No changes';
}

/** Tokens and reasoning of a run: what was sent, and what the provider reported about it. */
export function describeRunRequest(run) {
  // A newer record says whether the provider reported usage, so a reported zero differs from none reported.
  const reported = run?.usageReported === true || ['promptTokens', 'completionTokens', 'cachedTokens', 'cacheWriteTokens', 'reasoningTokens']
    .some(key => Number(run?.[key]) > 0);
  if (!reported && !(Number(run?.modelCalls?.plan) > 0) && !MODEL_SOURCES.includes(run?.source)) {
    // An older record can have sent something that its numbers do not show.
    return isOlderRun(run) ? { tokens: 'Not recorded', effort: 'Not recorded', reasoningTokens: 'Not recorded' }
      : { tokens: 'None: nothing was sent', effort: 'Not used', reasoningTokens: 'Not used' };
  }
  // Until the answer to a late plan is in, its record holds no answer time.
  const running = run.source === 'plan-pending' && !(Number(run.providerLatencyMs) > 0);
  const effort = String(run.reasoningEffort || '');
  return {
    tokens: reported ? `${number(run.promptTokens)} in · ${number(run.completionTokens)} out · ${number(run.cachedTokens)} cached`
      : running ? 'Not reported yet: the late plan is still running' : 'Not reported by the provider',
    effort: effort ? effort[0].toUpperCase() + effort.slice(1) : 'Provider default',
    reasoningTokens: Number.isFinite(run.reasoningTokens) ? number(run.reasoningTokens) : 'Not reported'
  };
}

/** How long a run took, in milliseconds or, from one second, in seconds. */
export function describeRunTime(ms) {
  if (!(Number(ms) > 0)) return 'Not recorded';
  return ms < 1000 ? `${number(ms)} ms` : `${(ms / 1000).toLocaleString('en-GB', { maximumFractionDigits: 1 })} s`;
}

/**
 * Whether a quality assessment ran. New records say so; an older record with
 * no marker only proves one ran when it holds a flag.
 * @returns {'assessed'|'unchecked'|'unknown'}
 */
export function qualityCoverage(run, flagCount = 0) {
  if (run?.qualityAssessed === true) return 'assessed';
  if (run?.qualityAssessed === false || run?.strategy === 'site') return 'unchecked';
  return flagCount > 0 ? 'assessed' : 'unknown';
}

/** The quality line: flags when there are any, otherwise what is known about the check. */
export function describeQualityStatus(run, lines) {
  const coverage = qualityCoverage(run, lines.length);
  if (lines.length) return lines.join(' · ');
  if (coverage === 'assessed') return 'Checked · nothing to report';
  if (coverage === 'unchecked') {
    return run?.strategy === 'site' ? 'Not checked · grouping by site is not assessed' : 'Not checked';
  }
  return 'Nothing recorded · older record, perhaps not checked';
}

const TIER_NAMES = { default: 'standard', priority: 'priority', fast: 'fast', flex: 'flex', auto: 'auto', unknown: 'not reported' };

/** Known service tiers of the cumulative HTTP attempts, or null when none are recorded. */
export function describeServiceTiers(tiers) {
  const parts = Object.entries(tiers && typeof tiers === 'object' ? tiers : {})
    .filter(([key, value]) => Object.hasOwn(TIER_NAMES, key) && Number(value) > 0)
    .map(([key, value]) => `${TIER_NAMES[key]}: ${Number(value).toLocaleString('en-GB')}`);
  return parts.length ? parts.join(' · ') : null;
}
