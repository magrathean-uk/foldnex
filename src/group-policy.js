/**
 * Foldnex - Group policy
 *
 * The rules every kind of cleanup shares: Chrome's group colours, how many
 * groups a window gets, names that say nothing or name the wrong country, and
 * the check of a finished result.
 *
 * This module imports nothing, so the local engine, the providers and the
 * stored results can all use it without an import cycle.
 */

/** The colours Chrome offers for a tab group. */
export const CHROME_GROUP_COLORS = [
  'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'
];

// A window never gets more than this many groups in task mode.
export const MAX_GROUPS = 10;

/**
 * Preferred compactness target: about sqrt(2n), capped at MAX_GROUPS, with
 * at least two tabs per group on average. Distinct subjects may exceed this
 * target rather than being merged into an unrelated folder.
 */
export function groupCeiling(n) {
  const count = Number(n) || 0;
  if (count < 2) return 0;
  return Math.max(1, Math.min(MAX_GROUPS, Math.floor(Math.sqrt(2 * count)), Math.floor(count / 2)));
}

export function getAdaptiveGroupRange(tabCount) {
  return { min: 1, max: Math.max(1, groupCeiling(tabCount)) };
}

function getMaxGroupSize(tabCount) {
  const ratio = tabCount > 80 ? 0.2 : 0.28;
  return Math.max(8, Math.ceil(tabCount * ratio));
}

const GENERIC_GROUP_NAMES = new Set([
  'general', 'other', 'misc', 'miscellaneous', 'work', 'research',
  'tabs', 'browsing', 'stuff', 'various', 'mixed', 'unsorted', 'technology', 'tech'
]);

export function isGenericGroupName(name) {
  return GENERIC_GROUP_NAMES.has(String(name || '').trim().toLowerCase());
}

const REGION_LABEL_RULES = [
  { pattern: /\bsouthern europe\b|\bsouth(?:ern)? europe\b/i, codes: ['ad', 'cy', 'es', 'gr', 'it', 'mt', 'pt', 'sm', 'va'] },
  { pattern: /\bcentral europe\b/i, codes: ['at', 'ch', 'cz', 'de', 'hu', 'li', 'pl', 'si', 'sk'] },
  { pattern: /\beastern europe\b/i, codes: ['bg', 'by', 'md', 'ro', 'ru', 'ua'] },
  { pattern: /\bbaltics?\b/i, codes: ['ee', 'lt', 'lv'] },
  { pattern: /\bnordics?\b|\bscandinavia\b/i, codes: ['dk', 'fi', 'fo', 'is', 'no', 'se'] },
  { pattern: /\bbenelux\b/i, codes: ['be', 'lu', 'nl'] }
];

const COUNTRY_LABEL_RULES = [
  { pattern: /\baustria\b/i, code: 'at' },
  { pattern: /\bbelgium\b/i, code: 'be' },
  { pattern: /\bbulgaria\b/i, code: 'bg' },
  { pattern: /\bbelarus\b/i, code: 'by' },
  { pattern: /\bswitzerland\b/i, code: 'ch' },
  { pattern: /\bcyprus\b/i, code: 'cy' },
  { pattern: /\bczech(?:ia| republic)?\b/i, code: 'cz' },
  { pattern: /\bgermany\b/i, code: 'de' },
  { pattern: /\bdenmark\b/i, code: 'dk' },
  { pattern: /\bestonia\b/i, code: 'ee' },
  { pattern: /\bspain\b/i, code: 'es' },
  { pattern: /\bfinland\b/i, code: 'fi' },
  { pattern: /\bfrance\b/i, code: 'fr' },
  { pattern: /\bgreece\b/i, code: 'gr' },
  { pattern: /\bhungary\b/i, code: 'hu' },
  { pattern: /(?<!\bnorthern[\s-]+)\bireland\b/i, code: 'ie' },
  { pattern: /\biceland\b/i, code: 'is' },
  { pattern: /\bitaly\b/i, code: 'it' },
  { pattern: /\blithuania\b/i, code: 'lt' },
  { pattern: /\bluxembourg\b/i, code: 'lu' },
  { pattern: /\blatvia\b/i, code: 'lv' },
  { pattern: /\bmoldova\b/i, code: 'md' },
  { pattern: /\bmalta\b/i, code: 'mt' },
  { pattern: /\bnetherlands\b/i, code: 'nl' },
  { pattern: /\bnorway\b/i, code: 'no' },
  { pattern: /\bpoland\b/i, code: 'pl' },
  { pattern: /\bportugal\b/i, code: 'pt' },
  { pattern: /\bromania\b/i, code: 'ro' },
  { pattern: /\bsweden\b/i, code: 'se' },
  { pattern: /\bslovenia\b/i, code: 'si' },
  { pattern: /\bslovakia\b/i, code: 'sk' },
  { pattern: /\bukraine\b/i, code: 'ua' },
  { pattern: /\bunited kingdom\b|\bbritain\b|\buk\b/i, code: 'uk' }
];

const COUNTRY_CODE_NAMES = new Map([
  ['at', 'Austrian'], ['be', 'Belgian'], ['bg', 'Bulgarian'], ['by', 'Belarusian'],
  ['ch', 'Swiss'], ['cy', 'Cypriot'], ['cz', 'Czech'], ['de', 'German'],
  ['dk', 'Danish'], ['ee', 'Estonian'], ['es', 'Spanish'], ['fi', 'Finnish'],
  ['fr', 'French'], ['gr', 'Greek'], ['hu', 'Hungarian'], ['ie', 'Irish'],
  ['is', 'Icelandic'], ['it', 'Italian'], ['lt', 'Lithuanian'], ['lu', 'Luxembourgish'],
  ['lv', 'Latvian'], ['md', 'Moldovan'], ['mt', 'Maltese'], ['nl', 'Dutch'],
  ['no', 'Norwegian'], ['pl', 'Polish'], ['pt', 'Portuguese'], ['ro', 'Romanian'],
  ['se', 'Swedish'], ['si', 'Slovenian'], ['sk', 'Slovak'], ['ua', 'Ukrainian'],
  ['uk', 'UK']
]);

const COUNTRY_REGION_FAMILIES = new Map([
  ...['dk', 'fi', 'is', 'no', 'se'].map(code => [code, 'nordic']),
  ...['ee', 'lt', 'lv'].map(code => [code, 'baltic']),
  ...['at', 'ch', 'cz', 'de', 'hu', 'pl', 'si', 'sk'].map(code => [code, 'central']),
  ...['ad', 'cy', 'es', 'gr', 'it', 'mt', 'pt'].map(code => [code, 'southern']),
  ...['be', 'fr', 'ie', 'lu', 'nl', 'uk'].map(code => [code, 'western']),
  ...['bg', 'by', 'md', 'ro', 'ua'].map(code => [code, 'eastern'])
]);

function countryCodeFromTab(tab) {
  try {
    const hostname = new URL(tab?.url || tab?.pendingUrl || '').hostname.toLowerCase();
    const code = hostname.split('.').at(-1);
    return COUNTRY_CODE_NAMES.has(code) ? code : null;
  } catch {
    return null;
  }
}

/**
 * Return one issue string per group whose regional or country name contradicts
 * its members' country-code domains. A region name is contradicted by any
 * member outside it. A country name is contradicted only when no member has
 * that country's domain and more than half belong to one other country: a trip
 * or a project may hold a page from elsewhere. Empty when every name is accurate.
 */
export function findRegionalLabelIssues(groups, tabs) {
  if (!Array.isArray(tabs)) return [];
  const tabsById = new Map(tabs.map(tab => [Number(tab.id), tab]));
  const issues = [];

  for (const group of groups || []) {
    const name = String(group.name || '').trim();
    const matchedRegionRules = REGION_LABEL_RULES.filter(rule => rule.pattern.test(name));
    const matchedCountryRules = COUNTRY_LABEL_RULES.filter(rule => rule.pattern.test(name));
    if (matchedRegionRules.length === 0 && matchedCountryRules.length === 0) continue;

    const allowedCodes = new Set([
      ...matchedRegionRules.flatMap(rule => rule.codes),
      ...matchedCountryRules.map(rule => rule.code)
    ]);
    const memberIds = group.tabIds || [];
    const codeCounts = new Map();
    for (const tabId of memberIds) {
      const code = countryCodeFromTab(tabsById.get(Number(tabId)));
      if (code) codeCounts.set(code, (codeCounts.get(code) || 0) + 1);
    }
    let outlierCodes = [...codeCounts.keys()].filter(code => !allowedCodes.has(code));
    if (matchedRegionRules.length === 0) {
      const hasNamedCountry = outlierCodes.length < codeCounts.size;
      outlierCodes = hasNamedCountry ? [] : outlierCodes.filter(code => codeCounts.get(code) * 2 > memberIds.length);
    }

    if (outlierCodes.length > 0) {
      const outliers = outlierCodes.map(code => COUNTRY_CODE_NAMES.get(code)).join(', ');
      issues.push(`The regional group "${name}" contains ${outliers} tabs outside its label; move them to the correct region or merge under an accurate broader name`);
    }

    if (matchedRegionRules.length === 0 && matchedCountryRules.length > 1) {
      const families = new Set(matchedCountryRules.map(rule => COUNTRY_REGION_FAMILIES.get(rule.code)).filter(Boolean));
      if (families.size > 1) {
        issues.push(`The group "${name}" is an arbitrary cross-region country pair; use separate groups or an accurate shared region`);
      }
    }
  }

  return issues;
}

/** A name the person chose: a rule's or Socials' locked group, or a remembered rename. */
function hasChosenName(group) {
  return group?.locked === true || group?.nameSource === 'user' || group?.nameSource === 'memory-user';
}

export function assessGroupingQuality(groups, tabsOrCount) {
  const tabs = Array.isArray(tabsOrCount) ? tabsOrCount : null;
  const tabCount = tabs ? tabs.length : Number(tabsOrCount || 0);
  const range = getAdaptiveGroupRange(tabCount);
  // Only names Foldnex or a model picked are judged; the size and count checks cover every group.
  const judged = (groups || []).filter(group => !hasChosenName(group));
  const issues = findRegionalLabelIssues(judged, tabs);
  const codes = new Set(issues.length > 0 ? ['regional'] : []);
  const values = {};
  const genericOversize = judged.find(group => (
    GENERIC_GROUP_NAMES.has(String(group.name || '').trim().toLowerCase()) &&
    (group.tabIds?.length || 0) > 2
  ));
  if (genericOversize) {
    issues.push(`The vague group "${genericOversize.name}" contains more than two tabs`);
    codes.add('generic');
  }
  const dominanceLimit = getMaxGroupSize(tabCount);
  const dominant = (groups || []).find(group => (group.tabIds?.length || 0) > dominanceLimit);
  if (dominant) {
    issues.push(`The group "${dominant.name}" is too broad at ${dominant.tabIds.length} tabs`);
    codes.add('oversized');
    values.oversized = dominant.tabIds.length;
  }
  // There is no lower bound: a less varied window correctly gets fewer groups.
  if ((groups || []).length > MAX_GROUPS) {
    issues.push(`${(groups || []).length} groups exceed the maximum of ${MAX_GROUPS}`);
    codes.add('too_many');
    values.too_many = groups.length;
  }
  return { passed: issues.length === 0, issues, codes: [...codes], values, range };
}
