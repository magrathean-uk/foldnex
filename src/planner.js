/**
 * Foldnex - Deterministic group planner
 *
 * The shared local rules for groups: title tokens, the category a tab's
 * site or title implies, group names and their validation, names carried
 * over from memory, which groups the limit keeps, the finished plan
 * (assemblePlan) and the validator of a model plan (enforcePlan). Every tie is
 * broken by a stable key, so the same window always gives the same result.
 *
 * Pure module: no chrome.* calls, no storage and no clock.
 */

import { CHROME_GROUP_COLORS, findRegionalLabelIssues, isGenericGroupName, MAX_GROUPS } from './group-policy.js';
import { extractPatternKey, normalizeUserGroupName, sanitizeTitle } from './cache-engine.js';
import { describeSite, siteKeyForUrl } from './site-clusterer.js';
import {
  CATEGORY_BY_KEY,
  CATEGORY_KEYS,
  DECORATIVE_NAME_WORDS,
  DEMONYMS,
  FUNCTION_WORDS,
  GENERIC_TOPIC_TOKENS,
  GROUP_COLOUR_ORDER,
  GROUP_NAME_LIMIT,
  LABEL_CATEGORIES,
  REVIEW_GROUP_NAME,
  STOP_WORDS,
  TITLE_LEXICON,
  VAGUE_NAME_WORDS
} from './label-vocabulary.js';

export { REVIEW_GROUP_NAME };

const REVIEW_KEY = 'review';
const USER_FINGERPRINT_OVERLAP = 0.5;
// The shared tabs must also be at least one in this many of all tabs of both
// sides, or the name of two tabs would jump to the large group they came from.
const USER_FINGERPRINT_UNION = 3;

const CODE_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);
const GOVERNMENT_HOST = /(^|\.)(gov|gouv|gob|govt)(\.|$)/;
// A whole name that is an address. Source-file endings that are no country's
// are left out, so 'Node.js' and 'Deno.ts' stay names.
const BARE_DOMAIN = /^(?:https?:\/\/.*|(?:[\p{L}\p{N}-]+\.)+(?:com|org|net|io|ai|dev|co|app|(?!cs|go|js|kt|rb|ts)[a-z]{2})(?:[:/?#]\S*)?)$/iu;
// Everything before the first and after the last letter, mark or digit.
const OUTER_PUNCTUATION = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;
const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const SHORT_BY_NAME = new Map(LABEL_CATEGORIES.map(category => [category.name, category.short]));

// describeSite category names mapped to label keys. Search & Maps and
// Reading & News depend on the service and are handled in categoryFromSite.
const SITE_CATEGORY_BY_NAME = new Map([
  ['YouTube', 'video'], ['Video Production', 'video'], ['Entertainment', 'video'],
  ['Envato', 'design'], ['Creative Assets', 'design'], ['Design', 'design'],
  ['Tesla', 'cars'],
  ['AI · Assistants', 'ai'], ['AI · Platforms', 'ai'],
  ['Email', 'mail'],
  ['Code & Repositories', 'dev'], ['Apple Developer', 'dev'], ['Local Development', 'dev'],
  ['Cloud & Hosting', 'infra'], ['Network & Devices', 'infra'],
  ['Google Business', 'biz'],
  ['Work Projects', 'office'],
  ['Careers', 'jobs'],
  ['Fashion Shopping', 'shop'], ['Marketplaces', 'shop'],
  ['Travel', 'travel'],
  ['Property', 'home'],
  ['Finance & Payments', 'money'],
  ['Events', 'events'],
  ['Life Admin', 'admin'],
  ['Communities & Forums', 'read']
]);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function tabUrl(tab) {
  return String(tab?.url || tab?.pendingUrl || '');
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function lower(value) {
  return String(value ?? '').trim().toLocaleLowerCase();
}

function codePointLength(value) {
  return [...value].length;
}

export function clampName(name, limit = GROUP_NAME_LIMIT) {
  const chars = [...String(name || '').trim()];
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit).join('').trim();
}

function titleCaseWord(word) {
  if (!word) return word;
  const isLowerCase = word === word.toLocaleLowerCase() && word !== word.toLocaleUpperCase();
  if (!isLowerCase) return word;
  const [first, ...rest] = [...word];
  return first.toLocaleUpperCase() + rest.join('');
}

/** The most frequent key of a count map, ties by `order`: {key, count}. */
export function mostFrequent(counts, order) {
  let key = null;
  let count = 0;
  for (const candidate of order) {
    const value = counts.get(candidate) || 0;
    if (value > count) {
      key = candidate;
      count = value;
    }
  }
  return { key, count };
}

export function isLockedGroup(group) {
  return group?.locked === true || group?.kind === 'rule' || group?.kind === 'social';
}

export function isReviewGroup(group) {
  return group?.kind === 'review' || lower(group?.name) === lower(REVIEW_GROUP_NAME);
}

function groupSize(group) {
  if (Array.isArray(group?.tabIds)) return group.tabIds.length;
  return Number(group?.size) || 0;
}

/** Keep every constituent label: a dominant label must not erase a minority. */
function categoriesOf(group) {
  if (isReviewGroup(group)) return [];
  if (Array.isArray(group?.categories)) return group.categories.filter(key => CATEGORY_BY_KEY.has(key));
  const keys = new Set();
  for (const key of group?.keys || []) {
    const category = String(key).startsWith('cat:') ? String(key).slice(4) : null;
    if (CATEGORY_BY_KEY.has(category)) keys.add(category);
  }
  if (keys.size === 0 && CATEGORY_BY_KEY.has(group?.dominant)) keys.add(group.dominant);
  return CATEGORY_KEYS.filter(key => keys.has(key));
}

function lookupTab(tabsById, id) {
  if (!tabsById) return null;
  if (tabsById instanceof Map) return tabsById.get(id) ?? tabsById.get(Number(id)) ?? null;
  return tabsById[id] ?? null;
}

// ---------------------------------------------------------------------------
// Title tokens
// ---------------------------------------------------------------------------

let wordSegmenter;

function segmentWords(text) {
  if (wordSegmenter === undefined) {
    try {
      wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    } catch {
      wordSegmenter = null;
    }
  }
  if (!wordSegmenter) return text.match(/[\p{L}\p{N}]+/gu) || [];
  const words = [];
  for (const part of wordSegmenter.segment(text)) {
    if (part.isWordLike) words.push(part.segment);
  }
  return words;
}

function isNoiseToken(token, siteKey) {
  if (!token) return true;
  // Numbers and versions ('2026', '18.1', '1,299', 'v2.0.1') name no topic.
  if (!/\p{L}/u.test(token.replace(/^v(?=\p{N})/u, ''))) return true;
  const length = codePointLength(token);
  // CJK words carry a whole concept in two characters; Latin needs three.
  if (CJK_SCRIPT.test(token) ? length < 2 : length < 3) return true;
  return STOP_WORDS.has(token)
    || FUNCTION_WORDS.has(token)
    || GENERIC_TOPIC_TOKENS.has(token)
    || TITLE_LEXICON.has(token)
    || token === siteKey;
}

/**
 * Normalise one lower-case word: strip a plain plural, then fold demonyms so
 * 'Japanese recipes' and 'Japan trip' share the token 'japan'.
 */
function normalizeWord(word) {
  let token = word;
  let plural = false;
  if (codePointLength(token) > 4 && token.endsWith('s') && !token.endsWith('ss')) {
    token = token.slice(0, -1);
    plural = true;
  }
  const demonym = DEMONYMS.get(token);
  return { token: demonym || token, surfaceKept: !demonym, plural };
}

function addSurface(surfaces, token, surface) {
  const forms = surfaces.get(token) || new Map();
  forms.set(surface, (forms.get(surface) || 0) + 1);
  surfaces.set(token, forms);
}

/**
 * Tokens plus their original spellings, for task and split names.
 * siteMention is true when the title names the tab's own site ('Tesla' on
 * tesla.com); the token itself is still dropped from the topic set.
 */
function tokenizeTab(tab) {
  const tokens = new Set();
  const surfaces = new Map();
  const url = tabUrl(tab);
  const siteKey = siteKeyForUrl(url);
  let siteMention = false;

  for (const word of segmentWords(sanitizeTitle(tab?.title))) {
    const lowerWord = word.toLocaleLowerCase();
    const { token, surfaceKept } = normalizeWord(lowerWord);
    if (siteKey && (lowerWord === siteKey || token === siteKey)) {
      siteMention = true;
      addSurface(surfaces, siteKey, word);
      continue;
    }
    if (isNoiseToken(lowerWord, siteKey) || isNoiseToken(token, siteKey)) continue;
    tokens.add(token);
    if (surfaceKept) addSurface(surfaces, token, word);
  }

  // A repository name is the clearest topic a code host offers.
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    if (CODE_HOSTS.has(host)) {
      const repo = extractPatternKey(url).split('/')[2];
      const token = repo && repo !== '*' ? repo.toLocaleLowerCase() : '';
      if (token && !isNoiseToken(token, siteKey)) {
        tokens.add(token);
        addSurface(surfaces, token, repo);
      }
    }
  } catch {
    // No URL, no repo token.
  }

  return { tokens, surfaces, siteKey, siteMention };
}

/**
 * Normalised topic tokens of a tab title: sanitised, word-segmented, without
 * numbers or version strings, short words, stop words, generic topics, lexicon
 * words or the tab's own site name. Plurals are stripped and demonyms folded.
 */
export function titleTokens(tab) {
  return tokenizeTab(tab).tokens;
}

/** titleTokens plus the original spellings of each token, for local names. */
export function titleTokenDetails(tab) {
  const { tokens, surfaces } = tokenizeTab(tab);
  return { tokens, surfaces };
}

// ---------------------------------------------------------------------------
// Category from site and title
// ---------------------------------------------------------------------------

/** Category key implied by a known site, or null when the site says nothing. */
export function categoryFromSite(url) {
  const raw = String(url || '');
  if (!raw) return null;
  const site = describeSite(raw);
  if (site.known) {
    if (site.name === 'Search & Maps') return site.serviceName === 'Maps' ? 'travel' : null;
    if (site.name === 'Reading & News') {
      if (site.serviceName === 'Wikipedia') return 'learn';
      if (site.serviceName === 'Medium' || site.serviceName === 'Internet Archive') return 'read';
      return 'news';
    }
    return SITE_CATEGORY_BY_NAME.get(site.name) || null;
  }
  try {
    return GOVERNMENT_HOST.test(new URL(raw).hostname.toLowerCase()) ? 'admin' : null;
  } catch {
    return null;
  }
}

/** Category with the most TITLE_LEXICON hits in a title; ties by vocabulary order. */
export function categoryFromTitle(title) {
  const text = sanitizeTitle(title);
  if (!text) return null;
  const hits = new Map();
  for (const word of segmentWords(text)) {
    const key = TITLE_LEXICON.get(word.toLocaleLowerCase());
    if (key) hits.set(key, (hits.get(key) || 0) + 1);
  }
  return mostFrequent(hits, CATEGORY_KEYS).key;
}

/** The leading category, how many tabs support it, and how many do so by site alone. */
export function leadingCategory(tabs) {
  const counts = new Map();
  const fromSite = new Map();
  for (const tab of tabs) {
    // The site taxonomy, then title words: what a tab says about itself.
    const site = categoryFromSite(tabUrl(tab));
    const key = site || categoryFromTitle(tab?.title);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
    if (site) fromSite.set(site, (fromSite.get(site) || 0) + 1);
  }
  const { key, count } = mostFrequent(counts, CATEGORY_KEYS);
  return { key, count, fromSite: fromSite.get(key) || 0 };
}

// ---------------------------------------------------------------------------
// Naming
// ---------------------------------------------------------------------------

/**
 * Name for t after it absorbs s. Distinct subjects remain visible even when
 * one side has more tabs. Existing mixed names retain all of their parts.
 */
export function mergedName(t, s) {
  const a = { name: String(t?.name || ''), size: groupSize(t) };
  const b = { name: String(s?.name || ''), size: groupSize(s) };
  const [big, small] = a.size >= b.size ? [a, b] : [b, a];
  if (!small.name || big.name === small.name) return big.name || small.name;
  const partsOf = name => SHORT_BY_NAME.has(name)
    ? [SHORT_BY_NAME.get(name)]
    : name.split(' & ').map(part => part.trim()).filter(Boolean);
  const parts = [...new Set([...partsOf(big.name), ...partsOf(small.name)])];
  const combined = parts.join(' & ');
  if (combined.length <= GROUP_NAME_LIMIT) return combined;
  if (parts.length > 8) return REVIEW_GROUP_NAME;
  // Keep both subjects visible when their custom names cannot fit together.
  const budget = Math.max(1, Math.floor((GROUP_NAME_LIMIT - 3 * (parts.length - 1)) / parts.length));
  return parts.map(part => clampName(part, budget)).join(' & ');
}

export function surfaceName(token, entries) {
  const counts = new Map();
  for (const entry of entries) {
    for (const [surface, count] of entry.surfaces.get(token) || []) {
      counts.set(surface, (counts.get(surface) || 0) + count);
    }
  }
  let best = null;
  let bestCount = 0;
  for (const [surface, count] of counts) {
    if (count > bestCount || (count === bestCount && compareStrings(surface, best) < 0)) {
      best = surface;
      bestCount = count;
    }
  }
  return clampName(titleCaseWord(best || token));
}

function isUsableDeterministicName(name) {
  return Boolean(name) && !isGenericGroupName(name) && lower(name) !== lower(REVIEW_GROUP_NAME);
}

/**
 * Clean a model or memory name, or return null when it must not be used:
 * NFKC, only letters, digits, space and & ' ’ · - . , : / + # ( ) ! ? %,
 * 2-30 characters, at most 4 words, not generic, not vague or decorative, not
 * a bare domain, not Review Later, not contradicted by its members' country
 * domains (findRegionalLabelIssues), and not already taken in the window.
 */
function isVagueName(words) {
  const keys = words.map(word => lower(word).replace(OUTER_PUNCTUATION, '')).filter(Boolean);
  if (keys.some(key => DECORATIVE_NAME_WORDS.has(key))) return true;
  return keys.every(key => VAGUE_NAME_WORDS.has(key));
}

// A raw name longer than this is rejected before any normalising.
export const RAW_GROUP_NAME_LIMIT = 200;
const NAME_EDGE = /[\s&'’·,:/-]/;

/** Trim spaces and joiners from both ends in one pass each (no regex backtracking). */
function trimNameEdges(text) {
  let start = 0;
  let end = text.length;
  while (start < end && NAME_EDGE.test(text[start])) start++;
  while (end > start && NAME_EDGE.test(text[end - 1])) end--;
  return text.slice(start, end);
}

export function validateGroupName(raw, group = null, tabsById = null, takenNames = []) {
  if (typeof raw !== 'string' || raw.length > RAW_GROUP_NAME_LIMIT) return null;
  const normalized = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const name = trimNameEdges(normalized
    .replace(/[^\p{L}\p{M}\p{N} &'’·.,:/+#()!?%-]+/gu, '')
    // Marks are kept for scripts that need them, but not orphaned ones such as
    // an emoji's variation selector left behind after the emoji is stripped.
    .replace(/(^|[^\p{L}\p{M}\p{N}])\p{M}+/gu, '$1')
    .replace(/\s+/g, ' '));
  const length = codePointLength(name);
  if (length < 2 || length > GROUP_NAME_LIMIT) return null;
  const words = name.split(' ').filter(word => /[\p{L}\p{N}]/u.test(word));
  if (words.length === 0 || words.length > 4) return null;
  // Punctuation around a name must not carry a refused one through ('Other!').
  const core = name.replace(OUTER_PUNCTUATION, '');
  if (BARE_DOMAIN.test(core)) return null;
  if (!isUsableDeterministicName(core)) return null;
  if (isVagueName(words)) return null;

  const namedCategory = LABEL_CATEGORIES.find(category =>
    lower(category.name) === lower(core) || lower(category.short) === lower(core));
  if (namedCategory && group?.kind !== 'task') {
    const categories = categoriesOf(group);
    if (categories.some(key => key !== namedCategory.key)) return null;
  }

  if (group && tabsById) {
    const tabs = (group.tabIds || []).map(id => lookupTab(tabsById, id)).filter(Boolean);
    if (findRegionalLabelIssues([{ name, tabIds: group.tabIds || [] }], tabs).length > 0) return null;
  }

  const taken = new Set([...(takenNames || [])].map(lower));
  if (taken.has(lower(name))) return null;
  return name;
}

function dominantSiteName(group, tabsById) {
  const counts = new Map();
  for (const id of group.tabIds || []) {
    const tab = lookupTab(tabsById, id);
    if (!tab || !siteKeyForUrl(tabUrl(tab))) continue;
    const { siteName } = describeSite(tabUrl(tab));
    if (siteName && !isGenericGroupName(siteName)) counts.set(siteName, (counts.get(siteName) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [name, count] of counts) {
    if (count > bestCount || (count === bestCount && compareStrings(name, best) < 0)) {
      best = name;
      bestCount = count;
    }
  }
  return best;
}

function numberedName(name, taken) {
  for (let index = 2; ; index++) {
    const suffix = ` ${index}`;
    const candidate = `${clampName(name, GROUP_NAME_LIMIT - suffix.length)}${suffix}`;
    if (!taken.has(lower(candidate))) return candidate;
  }
}

/**
 * Make names unique. Locked groups keep theirs; of the others the smaller
 * duplicate becomes 'Name · Site' when that fits in 30 characters, else
 * 'Name 2'.
 */
export function ensureUniqueNames(groups, { tabsById = null } = {}) {
  const out = (groups || []).map(group => ({ ...group, tabIds: [...(group.tabIds || [])] }));
  const taken = new Set(out.filter(isLockedGroup).map(group => lower(group.name)));
  const unlocked = out
    .filter(group => !isLockedGroup(group))
    .sort((a, b) => groupSize(b) - groupSize(a) || compareStrings(String(a.key || a.name), String(b.key || b.name)));
  for (const group of unlocked) {
    const nameKey = lower(group.name);
    if (!taken.has(nameKey)) {
      taken.add(nameKey);
      continue;
    }
    const site = tabsById ? dominantSiteName(group, tabsById) : null;
    const withSite = site ? `${group.name} · ${site}` : '';
    group.name = withSite && withSite.length <= GROUP_NAME_LIMIT && !taken.has(lower(withSite))
      ? withSite
      : numberedName(group.name, taken);
    taken.add(lower(group.name));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Names from memory
// ---------------------------------------------------------------------------

function isNameable(group) {
  return !isLockedGroup(group) && group?.kind !== 'review';
}

/** Whether `overlap` shared tabs are a fair part of two sides of these sizes taken together. */
function sharesEnough(overlap, storedSize, groupSize) {
  return overlap * USER_FINGERPRINT_UNION >= storedSize + groupSize - overlap;
}

/**
 * Pair user rename records with groups as a set (D34): a pair qualifies when
 * the overlap is more than half of the smaller side and at least a third of
 * both sides together, and its strength is the Jaccard of the two fingerprint
 * sets. Each record names only its single
 * strongest group across all groups; a tie there names nothing. Records that
 * want the same group are settled by strength, then recency, and a record
 * that loses never falls through to a weaker group.
 */
function matchUserRecordsAsSet(order, userRecords, fingerprintOf, apply) {
  const groupPrints = order.map(group => ({ group, prints: new Set((group.tabIds || []).map(fingerprintOf).filter(Boolean)) }))
    .filter(entry => entry.prints.size > 0);
  const choices = [];
  userRecords.forEach((record, recency) => {
    const stored = new Set(Array.isArray(record.f) ? record.f : []);
    let best = null;
    let tied = false;
    for (const { group, prints } of groupPrints) {
      const smaller = Math.min(stored.size, prints.size);
      if (smaller === 0) continue;
      let overlap = 0;
      for (const fingerprint of stored) if (prints.has(fingerprint)) overlap++;
      if (overlap <= USER_FINGERPRINT_OVERLAP * smaller || !sharesEnough(overlap, stored.size, prints.size)) continue;
      const strength = overlap / (stored.size + prints.size - overlap);
      if (!best || strength > best.strength) { best = { group, record, recency, strength }; tied = false; }
      else if (strength === best.strength) tied = true;
    }
    if (best && !tied) choices.push(best);
  });
  choices.sort((a, b) => b.strength - a.strength || a.recency - b.recency);
  const doneGroups = new Set();
  for (const choice of choices) {
    if (doneGroups.has(choice.group)) continue;
    if (apply(choice.group, choice.record)) doneGroups.add(choice.group);
  }
}

/**
 * Carry the names people gave their groups over from PlanMemory, when the tab
 * fingerprints of a rename cover at least half of the smaller side and a third
 * of both sides together. Newest records win. The name only needs
 * normalizeUserGroupName (the rule it was stored under) and must not collide
 * with another group, since generic words are the person's choice.
 * With `userMatch: 'set'` (a cached result, D34), renames are matched to
 * all groups at once: each record names only its single strongest group, with
 * more than half of the smaller side and a third of both shared; a tie, or a group a stronger record
 * took, names nothing.
 */
export function transferNames(groups, memory, { fingerprintById = null, userMatch = 'order' } = {}) {
  const out = (groups || []).map(group => ({ ...group }));
  const records = (memory?.names || [])
    .filter(record => record?.s === 'user' && typeof record.n === 'string')
    .sort((a, b) => (Number(b.t) || 0) - (Number(a.t) || 0));
  if (records.length === 0) return out;

  const order = out
    .filter(isNameable)
    .sort((a, b) => groupSize(b) - groupSize(a) || compareStrings(String(a.key || a.name), String(b.key || b.name)));
  const used = new Set();

  const apply = (group, record) => {
    const name = normalizeUserGroupName(record.n);
    if (!name || out.some(other => other !== group && lower(other.name) === lower(name))) return false;
    group.name = name;
    group.nameSource = 'memory-user';
    if (CHROME_GROUP_COLORS.includes(record.c)) { group.color = record.c; group.colorExplicit = true; }
    used.add(record);
    return true;
  };

  const fingerprintOf = id => (fingerprintById instanceof Map ? fingerprintById.get(id) : fingerprintById?.[id]);
  if (userMatch === 'set') matchUserRecordsAsSet(order, records, fingerprintOf, apply);
  else for (const group of order) {
    const fingerprints = new Set((group.tabIds || []).map(fingerprintOf).filter(Boolean));
    if (fingerprints.size === 0) continue;
    for (const record of records) {
      if (used.has(record)) continue;
      const stored = new Set(Array.isArray(record.f) ? record.f : []);
      const smaller = Math.min(stored.size, fingerprints.size);
      if (smaller === 0) continue;
      let overlap = 0;
      for (const fingerprint of stored) if (fingerprints.has(fingerprint)) overlap++;
      if (overlap >= USER_FINGERPRINT_OVERLAP * smaller && sharesEnough(overlap, stored.size, fingerprints.size)
        && apply(group, record)) break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The finished plan
// ---------------------------------------------------------------------------

/**
 * The groups that stay within `limit`, in the order given: the largest, and of
 * equal ones the first by `breakTie`, then by order. Review Later takes one
 * place as soon as one of the `total` tabs is in no group that stays.
 */
export function keepLargest(groups, limit, total, breakTie = () => 0) {
  const grouped = groups.reduce((sum, group) => sum + group.tabIds.length, 0);
  const room = Math.max(0, grouped < total || groups.length > limit ? limit - 1 : limit);
  if (groups.length <= room) return [...groups];
  const kept = new Set([...groups]
    .sort((a, b) => b.tabIds.length - a.tabIds.length || breakTie(a, b))
    .slice(0, room));
  return groups.filter(group => kept.has(group));
}

/**
 * The groups of a finished plan: the locked groups as they are, the `named`
 * ones with the names the person gave them, then Review Later for the
 * `unassigned` tab IDs, each under a name of its own.
 */
export function assemblePlan({ locked = [], named = [], unassigned = [], memory = null, tabsById = null, fingerprintById = null }) {
  const review = unassigned.length ? [{
    name: REVIEW_GROUP_NAME, color: 'grey', tabIds: [...unassigned], key: REVIEW_KEY, keys: [REVIEW_KEY],
    dominant: null, kind: 'review', nameSource: 'deterministic'
  }] : [];
  return ensureUniqueNames([
    ...locked.map(group => ({ ...group, tabIds: [...group.tabIds], locked: true })),
    ...transferNames(named, memory, { fingerprintById }),
    ...review
  ], { tabsById });
}

// ---------------------------------------------------------------------------
// Model plans
// ---------------------------------------------------------------------------

const PLAN_FALLBACK_NAME = 'Folder';

function ownValue(object, key) {
  return object && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;
}

/** The title word most tabs share, as a name, when at least two and half of them hold it. */
function sharedWordName(tabs) {
  const entries = tabs.map(tokenizeTab);
  const counts = new Map();
  for (const { tokens } of entries) for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
  const shared = [...counts]
    .filter(([, count]) => count >= 2 && count * 2 >= tabs.length)
    .sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]));
  for (const [token] of shared) {
    const name = validateGroupName(surfaceName(token, entries));
    if (name) return name;
  }
  return null;
}

/**
 * The deterministic local name and colour of a plan folder: the category, else
 * the site, of at least half of its tabs, else a shared title word. Only a
 * category of more than half is dominant, which can refuse a model name.
 */
function localFolderIdentity(tabs, tabsById) {
  const { key: top, count: covered } = leadingCategory(tabs);
  if (top && covered * 2 >= tabs.length) {
    const category = CATEGORY_BY_KEY.get(top);
    return { name: category.name, color: category.color, dominant: covered * 2 > tabs.length ? top : null };
  }
  const site = dominantSiteName({ tabIds: tabs.map(tab => tab.id) }, tabsById);
  const onSite = site ? tabs.filter(tab => describeSite(tabUrl(tab)).siteName === site).length : 0;
  const siteName = onSite * 2 >= tabs.length && isUsableDeterministicName(clampName(site)) ? clampName(site) : null;
  return { name: siteName || sharedWordName(tabs) || PLAN_FALLBACK_NAME, color: null, dominant: null };
}

/**
 * Turn a raw plan answer {folders: [{name, ids}]} into groups under the
 * evaluation's policy (eval/scoring.mjs applyGroups). `tabs` are the rows
 * sent, in order: an id is a row ordinal. Each tab is in at most one folder
 * (first placement wins); unknown, non-integer and out-of-range ids are
 * dropped; a folder named Review Later (any case) is no group. At most
 * `limit` groups (MAX_GROUPS minus the locked groups): Review Later counts as
 * one when any tab is unassigned, the largest folders stay (ties by first
 * appearance) and the tabs of the rest join Review Later.
 *
 * Names go through validateGroupName; a rejected or duplicate name becomes
 * the deterministic local name. User renames in `memory` win (assemblePlan).
 * Locked groups pass through first. Never throws on any answer.
 * Returns {groups, unassigned, dropped, folders, reviewOnly}: `folders`
 * counts the model folders applied (0 means the answer gave no usable group);
 * `reviewOnly` marks a valid answer from which no model folder survives.
 */
export function enforcePlan(answer, tabs, {
  locked = [], tabsById = null, memory = null, fingerprintById = null, hardLimit = MAX_GROUPS
} = {}) {
  const rows = Array.isArray(tabs) ? tabs : [];
  const byId = tabsById || new Map(rows.map(tab => [tab.id, tab]));
  const lockedGroups = (locked || []).filter(group => (group?.tabIds || []).length > 0);
  const limit = Math.max(1, Math.floor(Number(hardLimit) || MAX_GROUPS) - lockedGroups.length);
  const rawFolders = ownValue(answer, 'folders');
  const folders = Array.isArray(rawFolders) ? rawFolders : [];

  // Work is bounded by the rows sent, whatever the answer holds: a usable
  // answer has one entry per row in at most MAX_GROUPS folders.
  const folderBudget = rows.length + MAX_GROUPS;
  let entryBudget = 2 * (rows.length + MAX_GROUPS);
  const placed = new Set();
  const kept = [];
  let reviewPlaced = 0;
  folders.slice(0, folderBudget).forEach(folder => {
    const rawIds = ownValue(folder, 'ids');
    const ids = [];
    const list = Array.isArray(rawIds) ? rawIds : [];
    const count = Math.min(list.length, Math.max(0, entryBudget));
    entryBudget -= count;
    for (let index = 0; index < count; index++) {
      const ordinal = list[index];
      if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal >= rows.length) continue;
      const id = rows[ordinal]?.id;
      if (id === undefined || id === null || placed.has(id)) continue;
      placed.add(id);
      ids.push(id);
    }
    const rawName = ownValue(folder, 'name');
    const name = typeof rawName === 'string' ? rawName : '';
    if (ids.length && lower(name) === lower(REVIEW_GROUP_NAME)) reviewPlaced += ids.length;
    else if (ids.length) kept.push({ rawName: name, tabIds: ids });
  });
  const applied = keepLargest(kept, limit, rows.length);
  const assigned = new Set(applied.flatMap(folder => folder.tabIds));
  const unassigned = rows.map(tab => tab.id).filter(id => !assigned.has(id));

  const taken = [...lockedGroups.map(group => group.name), REVIEW_GROUP_NAME];
  const planned = applied.map((folder, index) => {
    const memberTabs = folder.tabIds.map(id => byId instanceof Map ? byId.get(id) : byId[id]).filter(Boolean);
    const local = localFolderIdentity(memberTabs, byId);
    const group = {
      name: local.name,
      color: local.color || GROUP_COLOUR_ORDER[index % GROUP_COLOUR_ORDER.length],
      tabIds: folder.tabIds,
      key: `plan:${index}`,
      keys: [`plan:${index}`],
      dominant: local.dominant,
      kind: 'folder',
      nameSource: 'deterministic'
    };
    const name = validateGroupName(folder.rawName, group, byId, taken);
    if (name) {
      group.name = name;
      group.nameSource = 'model';
    }
    if (group.nameSource === 'model') taken.push(group.name);
    return group;
  });
  return {
    groups: assemblePlan({ locked: lockedGroups, named: planned, unassigned, memory, tabsById: byId, fingerprintById }),
    unassigned,
    dropped: kept.length - applied.length,
    folders: applied.length,
    // A valid answer from which no model folder survives (Review Later only,
    // or its folders lost the free slots to Review Later), as opposed to an
    // unusable one.
    reviewOnly: applied.length === 0 && (reviewPlaced > 0 || kept.length > 0)
  };
}
