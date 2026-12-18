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

const FALLBACK_REASONS = {
  permission: 'Chrome access for this engine was not allowed',
  refusal: 'The provider declined this window',
  max_tokens: 'The answer was cut off at its output limit',
  timeout: 'The provider took too long',
  quota: 'The provider quota or rate limit was reached',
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

/**
 * The group count a run recorded, in words that keep a target, a limit and a
 * ceiling apart. By site category enforces no ceiling, so older records that
 * stored one for it show nothing.
 */
export function describeGroupBounds(run) {
  if (run?.strategy === 'site') return '';
  const parts = [];
  if (Number.isFinite(run?.groupCeiling)) parts.push(`preferred target ${run.groupCeiling}`);
  if (Number.isFinite(run?.groupLimit)) parts.push(`limit ${run.groupLimit} groups`);
  return parts.join(' · ');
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
  if (coverage === 'assessed') return 'Assessment completed · nothing flagged';
  if (coverage === 'unchecked') {
    return run?.strategy === 'site' ? 'Not checked · site grouping is not assessed' : 'Not checked · no assessment ran';
  }
  return 'No flags recorded · older record, not known to be checked';
}

const TIER_NAMES = { default: 'standard', priority: 'priority', fast: 'fast', flex: 'flex', auto: 'auto', unknown: 'not reported' };

/** Known service tiers of the cumulative HTTP attempts, or null when none are recorded. */
export function describeServiceTiers(tiers) {
  const parts = Object.entries(tiers && typeof tiers === 'object' ? tiers : {})
    .filter(([key, value]) => Object.hasOwn(TIER_NAMES, key) && Number(value) > 0)
    .map(([key, value]) => `${TIER_NAMES[key]}: ${Number(value).toLocaleString()}`);
  return parts.length ? parts.join(' · ') : null;
}
