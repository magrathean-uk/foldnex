// Fixed quality codes for run records. A record stores only these codes and
// numeric values; plain descriptions are rendered where they are shown, so no
// group name or page content reaches storage.

export const QUALITY_CODES = Object.freeze([
  'no_free_slot', 'plan_review_only', 'plan_over_limit', 'plan_timeout',
  'regional', 'generic', 'oversized', 'too_many', 'table_unavailable'
]);

const KNOWN = new Set(QUALITY_CODES);

/** Plain description for a code and its numeric value (when it has one). */
export function describeQualityCode(code, value) {
  const n = Number.isFinite(Number(value)) && value !== null ? Number(value) : null;
  switch (code) {
    case 'no_free_slot': return 'Locked groups filled every slot, so other tabs were left ungrouped';
    case 'plan_review_only': return 'The model placed every tab in Review Later';
    case 'plan_over_limit': return 'The model plan had more groups than fit and was trimmed';
    case 'plan_timeout': return 'The model plan arrived too late for this click';
    case 'table_unavailable': return 'The word table could not be read, so tabs were grouped by shared words only';
    case 'regional': return 'A regional group held tabs from outside its label';
    case 'generic': return 'A vague group held more than two tabs';
    case 'oversized': return n === null ? 'A group was too broad' : `A group was too broad at ${n} tabs`;
    case 'too_many': return n === null ? 'There were more groups than the maximum' : `${n} groups exceeded the maximum`;
    default: return null;
  }
}

/**
 * Reduce a stored quality list to fixed codes. Known codes pass through. Older
 * records held free-text descriptions (which could include group names): known
 * sentence shapes map to a code (and number); anything else is dropped and
 * counted as `unrecognised`, never shown.
 */
export function normaliseQuality(flags, values) {
  const codes = [];
  const numbers = {};
  let unrecognised = 0;
  const add = (code, value) => {
    if (!codes.includes(code)) codes.push(code);
    if (Number.isFinite(value)) numbers[code] = value;
  };
  for (const flag of Array.isArray(flags) ? flags : []) {
    if (typeof flag !== 'string') { unrecognised++; continue; }
    if (KNOWN.has(flag)) { add(flag); continue; }
    let m;
    if ((m = /^The group ".*" is too broad at (\d{1,4}) tabs$/s.exec(flag))) add('oversized', Number(m[1]));
    else if ((m = /^(\d{1,4}) groups exceed the maximum of \d{1,3}$/.exec(flag))) add('too_many', Number(m[1]));
    else if (/^The vague group ".*" contains more than two tabs$/s.test(flag)) add('generic');
    else if (/^The regional group ".*" contains .* tabs outside its label;/s.test(flag)
      || /^The group ".*" is an arbitrary cross-region country pair;/s.test(flag)) add('regional');
    else unrecognised++;
  }
  if (values && typeof values === 'object') {
    for (const code of codes) {
      const v = values[code];
      if (typeof v === 'number' && Number.isFinite(v)) numbers[code] = v;
    }
  }
  return { codes, values: numbers, unrecognised };
}
