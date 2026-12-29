/**
 * Foldnex - rules, stored results, remembered group names, plans and offers.
 */

import { CHROME_GROUP_COLORS } from './group-policy.js';
import { CATEGORY_KEYS, GROUP_NAME_LIMIT, REVIEW_GROUP_NAME } from './label-vocabulary.js';

// Strict allowlist: Only retain non-sensitive semantic parameters relevant for grouping
const ALLOWED_SEMANTIC_PARAMS = new Set([
  'q', 'query', 'search', 'k', 'keyword', 'tab', 'view', 'cat', 'category', 'topic', 'id', 'p'
]);

// Sensitive parameter pattern guard as secondary defense
const SENSITIVE_PARAM_REGEX = /^(auth|token|access|session|code|key|secret|pass|cred|sig|jwt|bearer|user|email)/i;

const LEARNING_SCHEMA_KEY = 'foldnex_learning_schema_version';
const LEARNING_SCHEMA_VERSION = 2;
const LEGACY_RULES_BACKUP_KEY = 'foldnex_legacy_rules_backup';
const GROUP_PREFERENCES_KEY = 'foldnex_group_preferences_v2';
const EXACT_RESULTS_KEY = 'foldnex_exact_results_v1';
const EXACT_RESULT_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_EXACT_RESULTS = 12;
const MAX_GROUP_PREFERENCES = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
// Dev-only key from the unshipped TabAssignmentCache; removed, never read.
const LEGACY_TAB_ASSIGNMENTS_KEY = 'foldnex_tab_assignments_v1';
// The retired per-tab label cache: removed on update (settings.js); Reset
// still clears a leftover.
const TAB_LABELS_KEY = 'foldnex_tab_labels_v1';
const PLAN_MEMORY_KEY = 'foldnex_plan_memory_v1';
const PLAN_MEMORY_VERSION = 1;
const USER_NAME_TTL_MS = 90 * DAY_MS;
const MAX_NAME_RECORDS = 120;
const MAX_NAME_FINGERPRINTS = 60;
const MAX_NAME_KEYS = 32;
const RESET_EPOCH_KEY = 'foldnex_reset_epoch';
const WINDOW_PLAN_PREFIX = 'foldnex_window_plan_v1:';
const WINDOW_PLAN_VERSION = 1;
const PLAN_OFFER_PREFIX = 'foldnex_plan_offer_v1:';
const PLAN_OFFER_VERSION = 1;
const CHROME_COLORS = new Set(CHROME_GROUP_COLORS);
const CATEGORY_KEY_SET = new Set(CATEGORY_KEYS);
export const MAX_RULE_PATTERN_LENGTH = 200;
/** Records below this confidence are left out of the matching index. */
const RULE_MATCH_THRESHOLD = 0.6;
/** Longest group name a rule keeps; normaliseRule shortens anything longer. */
export const MAX_RULE_CATEGORY_LENGTH = 40;

// Endings under which unrelated sites live, so no rule may cover all of one.
// Close to the lists in site-clusterer.js, kept here because importing that
// module would create an import cycle.
const REGISTRY_LABELS = new Set([
  'com', 'co', 'org', 'or', 'net', 'ne', 'edu', 'ac', 'sch', 'mil',
  'gov', 'govt', 'gob', 'gub', 'gouv', 'go'
]);
const SHARED_HOST_ENDINGS = new Set([
  'github.io', 'gitlab.io', 'blogspot.com', 'vercel.app', 'netlify.app',
  'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com', 'herokuapp.com',
  'onrender.com', 'fly.dev', 'azurewebsites.net', 'cloudfront.net',
  'amazonaws.com', 'me.uk', 'ltd.uk', 'plc.uk', 'id.au', 'uk.com', 'eu.org'
]);

/**
 * Read-modify-write caches share one chain in each extension context to stop
 * a slower writer from dropping a faster one's entries. The origin epoch also
 * keeps a queued pre-reset operation from writing as a new-generation result.
 */
let storageWriteChain = Promise.resolve();

function serializeWrite(task) {
  const run = storageWriteChain.then(task);
  storageWriteChain = run.catch(() => {});
  return run;
}

/** Let reads observe writes that were queued before them. */
function settledWrites() {
  return storageWriteChain;
}

/**
 * resetRules runs on the options page, whose module instance has its own write
 * chain, so it cannot wait for the service worker's writes. It bumps this epoch
 * instead. Every read-modify-write reads the epoch with its record and drops its
 * write when the epoch moved. Plan memory, group preferences and exact
 * results and session window plans are stamped with the epoch (g), so a write
 * that still lands just after a reset reads as empty. Learned rules are a plain
 * array the options page writes directly, so they only get the check.
 */
function epochOf(value) {
  const epoch = Number(value);
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : 0;
}

function resetEpochOf(data) {
  return epochOf(data?.[RESET_EPOCH_KEY]);
}

/** Capture the generation before asynchronous work whose results may be saved. */
export async function readResetEpoch() {
  return resetEpochOf(await chrome.storage.local.get(RESET_EPOCH_KEY));
}

function writeOrigin(options) {
  // Fingerprint maps and exact-cache contexts are reusable data, not proof of
  // when a model or Chrome operation began. Its caller supplies that epoch.
  const epoch = options?.epoch;
  return epoch === undefined ? readResetEpoch()
    : Promise.resolve(Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : NaN);
}

/** Write unless a reset landed after the caller read its record at `epoch`. */
async function setUnlessReset(epoch, values, area = chrome.storage.local) {
  if (await readResetEpoch() !== epoch) return false;
  await area.set(values);
  return true;
}

/**
 * Clean & sanitize URL to retain semantic paths while stripping noise, tokens & auth credentials.
 * The path is cut to maxPath characters for prompts; rule matching passes Infinity.
 * @param {string} rawUrl
 * @returns {string}
 */
export function sanitizeUrl(rawUrl, { maxPath = 80 } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    // Only process http/https
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return parsed.protocol.replace(':', '');
    }

    // Strip basic authentication credentials
    parsed.username = '';
    parsed.password = '';

    // Filter query parameters using strict allowlist
    const cleanParams = new URLSearchParams();
    for (const [k, v] of parsed.searchParams.entries()) {
      const lowerKey = k.toLowerCase();
      if (ALLOWED_SEMANTIC_PARAMS.has(lowerKey) && !SENSITIVE_PARAM_REGEX.test(lowerKey)) {
        // Keep non-sensitive query params but truncate values to avoid prompt bloat
        cleanParams.append(lowerKey, v.length > 40 ? v.slice(0, 40) + '…' : v);
      }
    }

    // A final dot names the same host.
    let host = parsed.hostname.replace(/^www\./, '').replace(/\.$/, '').toLowerCase();
    let pathname = parsed.pathname.replace(/\/+$/, ''); // strip trailing slashes
    if (pathname.length > maxPath) {
      pathname = pathname.slice(0, maxPath) + '…';
    }

    const queryStr = cleanParams.toString();
    return `${host}${pathname}${queryStr ? '?' + queryStr : ''}`;
  } catch {
    // Fallback: Strip user:pass, queries, hashes, and protocol
    return rawUrl
      .replace(/^https?:\/\//i, '')
      .replace(/^[^/@]+@/, '') // Remove user:pass@
      .replace(/[?#].*$/, '')  // Strip all query parameters and hash fragments
      .replace(/^www\./i, '')
      .slice(0, 80);
  }
}

/**
 * Build the URL input for an exact-result cache fingerprint. Preserve the
 * complete path so a late path change invalidates the cache, while excluding
 * credentials, unapproved query parameters, and fragment state before hashing.
 */
function exactCacheUrlInput(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return sanitizeUrl(rawUrl);
    parsed.username = '';
    parsed.password = '';
    const cleanParams = new URLSearchParams();
    for (const [key, value] of parsed.searchParams) {
      const lowerKey = key.toLowerCase();
      if (ALLOWED_SEMANTIC_PARAMS.has(lowerKey) && !SENSITIVE_PARAM_REGEX.test(lowerKey)) {
        cleanParams.append(lowerKey, value);
      }
    }
    parsed.search = cleanParams.toString();
    parsed.hash = '';
    return parsed.href;
  } catch {
    return sanitizeUrl(rawUrl);
  }
}

/**
 * Trim title to remove redundant site names, boilerplate suffixes, and newlines.
 * @param {string} title
 * @returns {string}
 */
export function sanitizeTitle(title) {
  if (!title || typeof title !== 'string') return '';
  // Strip newlines, tabs, and carriage returns to prevent prompt injection breakouts
  let trimmed = title.replace(/[\r\n\t]+/g, ' ').trim();

  // ' – ' (en dash) is the suffix German Wikipedia uses.
  const suffixDelimiters = [' - ', ' | ', ' — ', ' – ', ' · ', ' • '];
  for (const delim of suffixDelimiters) {
    const idx = trimmed.lastIndexOf(delim);
    // If delimiter is in the last 40% of the title, trim off the brand suffix
    if (idx > 10 && idx >= trimmed.length * 0.4) {
      trimmed = trimmed.substring(0, idx).trim();
      break;
    }
  }

  return trimmed.length > 80 ? trimmed.slice(0, 80) + '…' : trimmed;
}

/**
 * Synchronous FNV-1a 32-bit hash over UTF-8 bytes, as 8 hex characters.
 * Used for stable local keys (task tokens, rule names); not a security boundary.
 * @param {string} str
 * @returns {string}
 */
export function hashToken(str) {
  const bytes = new TextEncoder().encode(String(str ?? ''));
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function normalizeCompleteTitle(title) {
  return String(title || '')
    .replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1000);
}

async function digestText(value) {
  if (globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(value);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  // Deterministic fallback for restricted test/runtime contexts. This value is
  // only a local cache key, not a security boundary.
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv-${(hash >>> 0).toString(16)}`;
}

// The digests made of a tab object, by the text digested, so that another title
// or address is digested anew. Chrome gives new objects with every read, so
// they last as long as one operation's snapshot of the window.
const tabDigests = new WeakMap();

function digestOnce(tab, text) {
  if (!tab || typeof tab !== 'object') return digestText(text);
  if (!tabDigests.has(tab)) tabDigests.set(tab, new Map());
  const known = tabDigests.get(tab);
  if (!known.has(text)) known.set(text, digestText(text));
  return known.get(text);
}

export async function fingerprintTab(tab) {
  return digestOnce(tab, `${normalizeCompleteTitle(tab?.title)}\n${exactCacheUrlInput(tab?.url || tab?.pendingUrl || '')}`);
}

/**
 * [address digest, title digest] of a tab, kept apart so that a tab on another
 * page can be told from a title that changes by itself. The address is the
 * full one without its fragment, which stays on the same document.
 */
export async function pageDigests(tab) {
  const address = String(tab?.url || tab?.pendingUrl || '').replace(/#.*$/, '');
  return Promise.all([digestOnce(tab, address), digestOnce(tab, normalizeCompleteTitle(tab?.title))]);
}

async function fingerprintTabs(tabs) {
  const fingerprints = await Promise.all((tabs || []).map(fingerprintTab));
  return (tabs || []).map((tab, index) => ({ tab, fingerprint: fingerprints[index] }));
}

async function buildGroupSignature(tabs) {
  const entries = await fingerprintTabs(tabs);
  return digestText(entries.map(entry => entry.fingerprint).sort().join('|'));
}

/**
 * Extract generalized pattern key from URL (e.g. "github.com/microsoft/vscode/*")
 * @param {string} rawUrl
 * @returns {string}
 */
export function extractPatternKey(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const segments = parsed.pathname.split('/').filter(Boolean);

    if (segments.length === 0) {
      return `${host}/*`;
    }

    // For code repos or multi-level apps (e.g. github.com/user/repo)
    if (['github.com', 'gitlab.com', 'bitbucket.org'].includes(host) && segments.length >= 2) {
      return `${host}/${segments[0]}/${segments[1]}/*`;
    }

    // Single segment prefix (e.g. docs.google.com/document, reddit.com/r/programming)
    if (segments.length >= 2 && ['reddit.com', 'medium.com'].includes(host)) {
      return `${host}/${segments[0]}/${segments[1]}/*`;
    }

    return `${host}/${segments[0]}/*`;
  } catch {
    return '';
  }
}

/**
 * Compile a case-insensitive wildcard matcher. Keep the historical helper
 * name and .test() interface, but never generate a backtracking expression.
 * Each literal segment is searched once, so separated '*' cannot cause an
 * exponential non-match. All punctuation other than '*' is literal.
 * @param {string} pattern
 * @returns {{test(value: string): boolean}|null}
 */
export function safeGlobToRegExp(pattern) {
  if (typeof pattern !== 'string') return null;
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > MAX_RULE_PATTERN_LENGTH || /[\u0000-\u001F\u007F-\u009F]/u.test(pattern)
    || /[\s\u0000-\u001F\u007F-\u009F]/u.test(trimmed)) return null;
  const cleanPattern = foldRuleCase(trimmed.replace(/\*+/g, '*'));
  const segments = cleanPattern.split('*');
  return Object.freeze({
    test(value) {
      const input = foldRuleCase(String(value));
      if (segments.length === 1) return input === cleanPattern;
      // Match the old '.' wildcard's line-terminator behavior.
      if (/[\r\n\u2028\u2029]/u.test(input)) return false;
      const first = segments[0];
      if (!input.startsWith(first)) return false;
      let position = first.length;
      for (let index = 1; index < segments.length - 1; index++) {
        const found = input.indexOf(segments[index], position);
        if (found < 0) return false;
        position = found + segments[index].length;
      }
      const last = segments[segments.length - 1];
      return input.length - last.length >= position && input.endsWith(last);
    }
  });
}

/** Preserve the case folding of the previous non-Unicode /i matcher. */
function foldRuleCase(value) {
  return value.replace(/[a-z\u0080-\uFFFF]/g, char => {
    const upper = char.toUpperCase();
    // Expanding a character, or folding a non-ASCII character into ASCII,
    // would give it matches the previous regular expression did not allow.
    return upper.length !== 1 || (char.charCodeAt(0) >= 128 && upper.charCodeAt(0) < 128)
      ? char : upper;
  });
}

function isValidRule(rule) {
  return rule && typeof rule === 'object' && !Array.isArray(rule)
    && typeof rule.category === 'string' && rule.category.trim().length > 0
    && Boolean(safeGlobToRegExp(rule.pattern));
}

/**
 * Show percent-encoded characters outside ASCII as themselves, as the address
 * bar does, so a path typed there and one copied from there compare equal.
 * Every other code keeps its meaning, and spaces and controls stay encoded.
 */
function decodeLetters(text) {
  return text.replace(/(?:%[89a-f][0-9a-f])+/gi, run => {
    try {
      return decodeURIComponent(run).replace(/[\s\u0080-\u009F]/g, char => encodeURIComponent(char));
    } catch {
      return run;
    }
  });
}

/**
 * Rules are compared under this key: the readable form in lower case. A letter
 * that the matcher does not take for its small form, such as the Turkish İ,
 * stays as it is, or the saved rule would no longer match its own address.
 */
function patternKey(pattern) {
  return decodeLetters(pattern).replace(/[A-Z\u0080-\uFFFF]/g, char => {
    const lower = char.toLowerCase();
    return lower.length === 1 && foldRuleCase(lower) === foldRuleCase(char) ? lower : char;
  });
}

/** Top-level names, registry endings such as co.uk, and hosts shared by many sites. */
function isPublicEnding(host) {
  const labels = host.split('.');
  if (labels.length < 2 || SHARED_HOST_ENDINGS.has(host)) return true;
  return labels.length === 2 && labels[1].length === 2 && REGISTRY_LABELS.has(labels[0]);
}

/**
 * The host part of a pattern: { base, below }, where `below` means that
 * "*.example.com" covers example.com and every host below it. A host that no
 * address can have, or that covers unrelated sites, gives { code, message }.
 */
function readPatternHost(pattern) {
  const host = pattern.split('/')[0].toLowerCase();
  const below = host.startsWith('*.');
  const base = below ? host.slice(2) : host;
  if (!base) return { code: 'host', message: 'Start with the host, for example "example.com/*".' };
  if (base.includes('*')) {
    return { code: 'host-wildcard',
      message: 'In the host a wildcard works only as "*." at the start: "*.example.com/*" covers example.com and everything below it. Other wildcards belong in the path.' };
  }
  let canonical = '';
  try { canonical = new URL(`https://${base}/`).hostname.replace(/^www\./, ''); } catch { /* handled below */ }
  if (canonical !== base) {
    return { code: 'host-form',
      message: 'The host must be written as the address bar shows it, without a scheme, "www.", port or path-like characters'
        + (canonical && !canonical.includes('*') ? `; try "${below ? '*.' : ''}${canonical}".` : '.') };
  }
  if (below && isPublicEnding(base)) {
    return { code: 'public-ending',
      message: `Many unrelated sites share the ending "${base}", so a rule cannot cover everything below it. Name the site, for example "*.example.${base}/*".` };
  }
  return { base, below };
}

/** A rule prepared for matching, or null when it never matches. */
function compileRule(rule) {
  if (!isValidRule(rule) || (rule.confidence ?? 1.0) < RULE_MATCH_THRESHOLD) return null;
  // As in readPage, the final dot of a host does not count.
  const pattern = decodeLetters(rule.pattern.trim().replace(/\*+/g, '*')).replace(/^([^/]*)\.(?=\/|$)/, '$1');
  const { base, below } = readPatternHost(pattern);
  if (!base) return null;
  // A rule for a site and everything below it is compared as if every address
  // were on the site itself.
  const local = below ? pattern.slice(2) : pattern;
  const page = local.replace(/\/\*$/, '');
  const wildcardPage = page.includes('*');
  return {
    ...rule,
    prefix: foldRuleCase(page),
    _base: base,
    _below: below,
    // "path" and "path/*" mean the same, so both rank as "path/*".
    _rank: wildcardPage ? local.length : page.length + 2,
    _regex: safeGlobToRegExp(local),
    // "a/*/b/*" covers the page "a/x/b" itself as well as the pages below it.
    _pageRegex: wildcardPage && page !== local ? safeGlobToRegExp(page) : null
  };
}

/** A tab's host and the rest of its address, with and without the query. */
function readPage(url) {
  if (!url) return null;
  const pageUrl = String(url).replace(/^view-source:/i, '');
  let host;
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, '').replace(/\.$/, '').toLowerCase();
  } catch {
    return null; // a non-standard URL
  }
  const address = sanitizeUrl(pageUrl, { maxPath: Infinity });
  if (!host || !address.startsWith(host)) return null;
  const rest = foldRuleCase(decodeLetters(address.slice(host.length)));
  return { host, rests: [rest, rest.split('?', 1)[0]] };
}

/** Whether a compiled rule covers a page. */
function ruleCovers(rule, page) {
  if (page.host !== rule._base && !(rule._below && page.host.endsWith(`.${rule._base}`))) return false;
  const base = foldRuleCase(rule._base);
  return page.rests.some(rest => {
    const address = base + rest;
    return address === rule.prefix || address.startsWith(rule.prefix + '/')
      || rule._regex?.test(address) || rule._pageRegex?.test(address);
  });
}

/** The paths a compiled rule covers, as globs in the matcher's letter case. */
function pathGlobs(rule) {
  const page = rule.prefix.slice(rule._base.length);
  return page.includes('*') && !rule._pageRegex ? [page] : [page, `${page}/*`];
}

/** Texts that two globs may both match; a caller tests them with the matcher. */
function sharedTexts(first, second) {
  const a = first.split('*');
  const b = second.split('*');
  if (a.length === 1 || b.length === 1) return [first, second].filter(glob => !glob.includes('*'));
  // Between its first and last wildcard each glob takes any text, so the two
  // meet whenever their beginnings agree and their endings agree.
  const longer = (x, y) => (x.length > y.length ? x : y);
  const start = longer(a[0], b[0]);
  const end = longer(a.at(-1), b.at(-1));
  if (![a, b].every(parts => start.startsWith(parts[0]) && end.endsWith(parts.at(-1)))) return [];
  return [[start, ...a.slice(1, -1), ...b.slice(1, -1), end].join('a')];
}

/** Addresses, without the host, that two path globs may both match. An address has one "?". */
function sharedAddresses(a, b) {
  const [pathA, queryA] = a.split('?');
  const [pathB, queryB] = b.split('?');
  if (queryA === undefined && queryB === undefined) return sharedTexts(a, b);
  const queries = queryA === undefined || queryB === undefined
    // A pattern without a query matches whatever the query is.
    ? [(queryA ?? queryB).replace(/\*/g, 'a')]
    : sharedTexts(queryA, queryB);
  const joined = sharedTexts(pathA, pathB).flatMap(path => queries.map(query => `${path}?${query}`));
  // Its wildcard can also reach into the query of the other one.
  return queryA === undefined || queryB === undefined ? [...joined, ...sharedTexts(a, b)] : joined;
}

// Whether one page can match two compiled rules, `near` being for the same site
// as `far` or for one below it. Two wildcards can meet on a page that is typical
// of neither pattern: "/*/edit" and "/team/*" both match "/team/a/edit".
function rulesMeet(near, far) {
  // For the same hosts and without a wildcard, one covers the typical page of
  // the other or they never meet, and the caller has tried both typical pages.
  if (indexKey(near) === indexKey(far) && !near.prefix.includes('*') && !far.prefix.includes('*')) return false;
  return pathGlobs(near).some(a => pathGlobs(far).some(b => sharedAddresses(a, b).some(address => {
    const page = readPage(`https://${near._base}${address}`);
    return Boolean(page) && ruleCovers(near, page) && ruleCovers(far, page);
  })));
}

function indexKey(rule) {
  return rule._below ? `*.${rule._base}` : rule._base;
}

/** The index keys that can hold a rule for a host, the most specific first. */
function hostKeys(host) {
  const labels = host.split('.');
  return [host, ...labels.map((_, position) => `*.${labels.slice(position).join('.')}`)];
}

/** The rule for a page: the nearest host with a match, then the index order. */
function matchPage(page, domainIndex) {
  for (const key of hostKeys(page.host)) {
    const rule = domainIndex.get(key)?.find(candidate => ruleCovers(candidate, page));
    if (rule) return rule;
  }
  return null;
}

function savedAt(rule) {
  return Number(rule.updatedAt ?? rule.createdAt) || 0;
}

/** A stored record as text, whatever the order of its fields. */
function recordText(record) {
  return JSON.stringify(record && typeof record === 'object'
    ? Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)) : record);
}

/**
 * Cache & Learning Storage Manager
 */
export class LearningCache {
  static STORAGE_KEY = 'foldnex_learned_rules';
  static MAX_RULES = 300;

  static async ensureSchema() {
    const data = await chrome.storage.local.get([LEARNING_SCHEMA_KEY, this.STORAGE_KEY, RESET_EPOCH_KEY]);
    if (Number(data[LEARNING_SCHEMA_KEY]) >= LEARNING_SCHEMA_VERSION) return;

    const legacyRules = Array.isArray(data[this.STORAGE_KEY]) ? data[this.STORAGE_KEY] : [];
    const changes = {
      [LEARNING_SCHEMA_KEY]: LEARNING_SCHEMA_VERSION,
      [this.STORAGE_KEY]: []
    };
    if (legacyRules.length > 0) {
      changes[LEGACY_RULES_BACKUP_KEY] = {
        migratedAt: Date.now(),
        rules: legacyRules
      };
    }
    await setUnlessReset(resetEpochOf(data), changes);
  }

  /**
   * The stored rules that grouping can read
   * @returns {Promise<Array<{ pattern: string, category: string, color: string, confidence: number, matchCount: number }>>}
   */
  static async getRules() {
    return (await this.readStored()).stored.filter(isValidRule);
  }

  /**
   * Every stored record, including those that are not valid rules, for the list
   * in Settings. describeRules says why such a record never matches.
   */
  static async getStoredRules() {
    return (await this.readStored()).stored;
  }

  /**
   * The valid rules in the order of a file: the one saved last at the end,
   * because an import saves them in this order and the one saved last wins where
   * two of the same length match. Of two spellings of one pattern an import
   * takes the first, so the ones that do not win stand behind all the others.
   */
  static async getRulesForExport() {
    const rules = await this.getRules();
    const states = this.describeRules(rules);
    const items = rules.map((rule, index) => ({ rule, active: states[index].active }))
      .sort((a, b) => savedAt(a.rule) - savedAt(b.rule));
    const winners = new Map();
    for (const item of items) {
      const { pattern } = item.rule;
      const key = this.normaliseRule({ pattern, category: 'x' }).rule?.pattern ?? pattern;
      if (item.active || !winners.get(key)?.active) winners.set(key, item);
    }
    const wins = new Set(winners.values());
    return [...items.filter(item => wins.has(item)), ...items.filter(item => !wins.has(item))].map(item => item.rule);
  }

  /** The stored list plus the reset epoch it was read at, for read-modify-write. */
  static async readStored() {
    await this.ensureSchema();
    const data = await chrome.storage.local.get([this.STORAGE_KEY, RESET_EPOCH_KEY]);
    return { stored: Array.isArray(data[this.STORAGE_KEY]) ? data[this.STORAGE_KEY] : [], epoch: resetEpochOf(data) };
  }

  /**
   * Index the rules by host, or by "*.host" for a rule that also covers the
   * hosts below it. Each list is in the order in which its rules win: the
   * longer pattern, then the rule saved last, then the later one.
   */
  static buildDomainIndex(rules) {
    const domainMap = new Map();
    for (const rule of Array.isArray(rules) ? rules : []) {
      const compiled = compileRule(rule);
      if (!compiled) continue;
      const key = indexKey(compiled);
      if (domainMap.has(key)) domainMap.get(key).unshift(compiled);
      else domainMap.set(key, [compiled]);
    }
    for (const candidates of domainMap.values()) {
      candidates.sort((a, b) => b._rank - a._rank || savedAt(b) - savedAt(a));
    }
    return domainMap;
  }

  /**
   * Find the rule for a tab. A rule matches the address with its kept query
   * values or without any query, so a rule for a site or path holds whatever
   * the query. A rule for the exact host wins over one for a site above it, and
   * a nearer site over a farther one; on the same host the longer pattern wins,
   * then the rule saved last. A view-source: tab is matched by the page it shows.
   */
  static matchUrl(url, domainIndex) {
    const page = domainIndex ? readPage(url) : null;
    return page ? matchPage(page, domainIndex) : null;
  }

  /**
   * The groups that rules name, by lower-case name: { name, color } as the rule
   * saved last spells and colours them. The colour is null when none is known.
   */
  static groupLooks(rules) {
    const looks = new Map();
    for (const rule of Array.isArray(rules) ? rules : []) {
      if (!isValidRule(rule) || rule.source !== 'manual_rule') continue;
      const key = rule.category.trim().toLowerCase();
      const look = looks.get(key) || { name: null, color: null, namedAt: -Infinity, colouredAt: -Infinity };
      if (savedAt(rule) >= look.namedAt) Object.assign(look, { name: rule.category, namedAt: savedAt(rule) });
      if (CHROME_COLORS.has(rule.color) && savedAt(rule) >= look.colouredAt) Object.assign(look, { color: rule.color, colouredAt: savedAt(rule) });
      looks.set(key, look);
    }
    return looks;
  }

  /**
   * The colour of a group that rules name: the one of the rule saved last, or
   * null when no rule names the group. The rule form fills it in for a known name.
   */
  static groupColour(rules, name) {
    return this.groupLooks(rules).get(String(name ?? '').trim().toLowerCase())?.color ?? null;
  }

  /** Read the rules once when looking up colours for multiple names. */
  static groupColours(rules) {
    const looks = this.groupLooks(rules);
    return name => looks.get(String(name ?? '').trim().toLowerCase())?.color ?? null;
  }

  /**
   * Only explicitly authored URL rules may override a fresh semantic grouping.
   * AI observations and group renames are deliberately excluded. Rules whose
   * names differ only in case make one group.
   */
  static async classifyExplicit(tabs) {
    const rules = (await this.getRules()).filter(rule => rule.source === 'manual_rule'
      && (rule.confidence ?? 1.0) >= RULE_MATCH_THRESHOLD);
    const domainIndex = this.buildDomainIndex(rules);
    const looks = this.groupLooks(rules);
    const matchedGroups = new Map();
    const matchedTabIds = new Set();

    for (const tab of tabs || []) {
      const match = this.matchUrl(tab.url, domainIndex);
      if (!match) continue;
      const key = match.category.trim().toLowerCase();
      if (!matchedGroups.has(key)) {
        // Not the matching rule's own name and colour: older rules with this
        // name can differ, and then the order of the tabs would choose.
        const { name, color } = looks.get(key);
        matchedGroups.set(key, { name, color: color || 'blue', tabs: [] });
      }
      matchedGroups.get(key).tabs.push(tab);
      matchedTabIds.add(tab.id);
    }

    return { matchedGroups: Array.from(matchedGroups.values()), matchedTabIds };
  }

  /**
   * Shared normalisation and validation for a rule typed or imported. Returns
   * { rule } or { error }, with code 'reserved-name' for the name Review Later.
   */
  static normaliseRule(input) {
    if (!input || typeof input !== 'object') return { error: 'Each rule must be an object.' };
    if (typeof input.pattern !== 'string' || typeof input.category !== 'string'
      || !input.pattern.trim() || !input.category.trim()) {
      return { error: 'Please enter both a URL pattern and a group name.' };
    }
    const pattern = patternKey(input.pattern.trim())
      .replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\*{2,}/g, '*')
      // One spelling for a site and everything below it.
      .replace(/^\*\.[^/]+$/, '$&/*');
    if (!pattern || pattern === '*' || pattern === '/*') {
      return { error: 'Wildcard-only patterns ("*") are not allowed as they match all URLs.' };
    }
    if (/\s/.test(pattern)) return { error: 'URL patterns cannot contain whitespace.' };
    if (pattern.length < 3 || pattern.length > MAX_RULE_PATTERN_LENGTH) {
      return { error: `Pattern must be between 3 and ${MAX_RULE_PATTERN_LENGTH} characters.` };
    }
    if (!safeGlobToRegExp(pattern)) return { error: 'Invalid pattern syntax. Please check wildcards.' };
    const category = input.category.trim().slice(0, MAX_RULE_CATEGORY_LENGTH);
    // A rule's group is locked, so it would stand beside the real Review Later.
    if (category.replace(/\s+/g, ' ').toLowerCase() === REVIEW_GROUP_NAME.toLowerCase()) {
      return { code: 'reserved-name',
        error: `Foldnex uses the name "${REVIEW_GROUP_NAME}" for tabs that fit no group, so a rule cannot use it. Choose another group name.` };
    }
    const color = typeof input.color === 'string' && CHROME_COLORS.has(input.color.toLowerCase())
      ? input.color.toLowerCase() : 'blue';
    return { rule: { pattern, category, color } };
  }

  /**
   * Whether a pattern can ever reach the matcher, judged by the matcher's own
   * rules: the host is one that readPatternHost accepts, and the path is tested
   * against the sanitised address (trailing slashes, fragments and most query
   * values are removed first). Returns { ok: true } or { ok: false, code, message }.
   */
  static assessPattern(pattern) {
    if (!safeGlobToRegExp(pattern)) {
      return { ok: false, code: 'invalid', message: 'This is not a usable pattern. Check the length, spaces and wildcards.' };
    }
    const collapsed = pattern.trim().replace(/\*+/g, '*');
    const { code, message } = readPatternHost(collapsed);
    if (code) return { ok: false, code, message };
    const index = this.buildDomainIndex([{ pattern: collapsed, category: 'probe', confidence: 1 }]);
    if (!this.matchUrl(this.sampleUrl(collapsed), index)) {
      return { ok: false, code: 'path',
        message: 'No address can match this path. Foldnex drops trailing slashes, fragments and most query values before matching.' };
    }
    return { ok: true };
  }

  /** A typical address a pattern is meant to match, with each * standing for one letter. */
  static sampleUrl(pattern) {
    return `https://${String(pattern).trim().replace(/\*+/g, 'a')}`;
  }

  /**
   * The register's state for every stored record, from the real index rules:
   * { active, code, detail, shadowedBy, overlaps }. Only manual or imported
   * rules at or above the threshold ever reach grouping (classifyExplicit).
   * The winner is decided as for a tab: the exact host, then the nearest site
   * above it, then the longer pattern. Each pair is compared once.
   */
  static describeRules(rules) {
    const list = Array.isArray(rules) ? rules : [];
    const states = list.map(rule => {
      if (!isValidRule(rule)) {
        return { active: false, code: 'invalid', detail: 'Not a valid rule, so it is never matched.' };
      }
      const assessed = this.assessPattern(rule.pattern);
      if (!assessed.ok) return { active: false, code: assessed.code, detail: assessed.message };
      const confidence = rule.confidence ?? 1.0;
      if (confidence < RULE_MATCH_THRESHOLD) {
        return { active: false, code: 'threshold',
          detail: `Confidence ${Math.round(confidence * 100)}% is below the ${Math.round(RULE_MATCH_THRESHOLD * 100)}% needed to match.` };
      }
      if (rule.source !== 'manual_rule') {
        return { active: false, code: 'observed', detail: 'Observed from earlier grouping. Only rules you add or import lock groups.' };
      }
      return { active: true, code: 'active', detail: '', shadowedBy: null, overlaps: [] };
    });

    const activeIndexes = states.flatMap((state, i) => (state.active ? [i] : []));
    const index = this.buildDomainIndex(activeIndexes.map(i => list[i]));
    const prepared = new Map(activeIndexes.map(i => [i, {
      rule: compileRule(list[i]),
      page: readPage(this.sampleUrl(list[i].pattern)),
      key: foldRuleCase(list[i].pattern.trim().replace(/\*+/g, '*'))
    }]));
    const byKey = new Map();
    for (const [i, { rule }] of prepared) {
      const key = indexKey(rule);
      if (byKey.has(key)) byKey.get(key).push(i);
      else byKey.set(key, [i]);
    }
    for (const [i, { rule, page, key }] of prepared) {
      const winner = matchPage(page, index);
      if (winner && foldRuleCase(winner.pattern.trim().replace(/\*+/g, '*')) !== key) {
        states[i].shadowedBy = winner.pattern;
      }
      // Only rules of the same host and of the sites above it can overlap.
      const [own, ...above] = hostKeys(rule._base).slice(rule._below ? 1 : 0);
      const others = [...byKey.get(own).filter(j => j > i), ...above.flatMap(parent => byKey.get(parent) || [])];
      for (const j of others) {
        const other = prepared.get(j);
        if (other.key === key || !(ruleCovers(rule, other.page) || ruleCovers(other.rule, page) || rulesMeet(rule, other.rule))) continue;
        states[i].overlaps.push(list[j].pattern);
        states[j].overlaps.push(list[i].pattern);
      }
    }
    return states;
  }

  /**
   * The single write path for manual additions and imports. Existing records
   * are never discarded or truncated. A valid replacement of an existing pattern
   * is always allowed; a new pattern is refused once storage holds MAX_RULES
   * records (or more), so an over-limit store is never made larger. Every entry
   * is counted: added, updated, invalid, repeated (same pattern earlier in this
   * batch) and unprocessed (new pattern refused for capacity). `reserved` says
   * how many of the invalid entries used the name Review Later.
   * `accepted` holds the entries that were written.
   * Entries: { pattern, category, color?, confidence?, matchCount?, createdAt? }.
   * Without a usable confidence a replaced record keeps its own, so an entry
   * never activates a rule by leaving it out; a new pattern gets 1.
   * A group name has one colour: the colour chosen last goes to every rule with
   * that name. An entry without a known colour takes the one already in use.
   * `options.replaces` names the stored records, as getStoredRules returned them,
   * whose place the entry takes. Two older records can share one pattern, so the
   * pattern does not say which of them is meant. When it is given, also empty,
   * no other record is replaced: if one it names has changed or gone, or an entry
   * meets one it does not name, nothing is written and `conflict` is true.
   * `options.added` maps an entry to the record that an earlier write added. Its time
   * follows the file order if the record is unchanged.
   * `undo` in the result is what restoreRules needs to take a write back.
   */
  static async applyRules(entries, options = {}) {
    const result = { added: 0, updated: 0, invalid: 0, reserved: 0, repeated: 0, unprocessed: 0, total: 0, stale: false, conflict: false, accepted: [] };
    const list = Array.isArray(entries) ? entries : [];
    const origin = await writeOrigin(options);
    await serializeWrite(async () => {
      const { stored, epoch } = await this.readStored();
      result.total = stored.length;
      if (epoch !== origin) { result.stale = true; return; }

      const next = stored.slice();
      const indexByKey = new Map();
      next.forEach((rule, index) => {
        if (typeof rule?.pattern === 'string') indexByKey.set(patternKey(rule.pattern), index);
      });
      const seen = new Set();
      const colours = new Map();
      const storedColour = this.groupColours(stored);
      const accepted = [];
      const now = Date.now();
      // The entries are saved one after the other and after every stored rule, so
      // of two that overlap the later one wins, also when the clock stands behind.
      let time = Math.max(now, ...stored.map(rule => (rule ? savedAt(rule) + 1 : 0)).filter(Number.isSafeInteger));
      const placeOfText = new Map(options.added ? stored.map((rule, index) => [recordText(rule), index]) : []);
      let changed = false;
      const places = [];
      for (const record of options.replaces || []) {
        const place = next.findIndex((rule, index) => !places.includes(index) && recordText(rule) === recordText(record));
        if (place < 0) { result.conflict = true; return; }
        places.push(place);
      }
      // The first record named keeps its place when several have the new pattern.
      for (const place of [...places].reverse()) {
        if (typeof next[place]?.pattern === 'string') indexByKey.set(patternKey(next[place].pattern), place);
      }
      // These records go, so their slots count as free for the capacity check.
      const replaced = new Set(places.map(place => next[place]));

      for (const entry of list) {
        if (options.added?.has(entry)) {
          const place = placeOfText.get(recordText(options.added.get(entry)));
          if (place !== undefined) next[place] = { ...next[place], updatedAt: time++ };
          continue;
        }
        const { rule, code } = this.normaliseRule(entry);
        if (!rule) {
          result.invalid++;
          if (code === 'reserved-name') result.reserved++;
          continue;
        }
        if (seen.has(rule.pattern)) { result.repeated++; continue; }
        seen.add(rule.pattern);

        const index = indexByKey.get(rule.pattern);
        const previous = index === undefined ? null : next[index];
        if (previous && options.replaces && !replaced.has(previous)) {
          Object.assign(result, { added: 0, updated: 0, invalid: 0, reserved: 0, repeated: 0, unprocessed: 0, conflict: true });
          return;
        }
        if (previous === null && next.length - replaced.size >= this.MAX_RULES) { result.unprocessed++; continue; }

        const confidence = typeof entry.confidence === 'number' && entry.confidence >= 0 && entry.confidence <= 1
          ? entry.confidence : previous?.confidence ?? 1.0;
        const given = Number.isInteger(entry.matchCount) && entry.matchCount >= 0
          ? Math.min(entry.matchCount, 100000) : null;
        const priorCount = Number.isInteger(previous?.matchCount) ? previous.matchCount : 0;
        const matchCount = given ?? (previous ? Math.max(priorCount, 1) : 1);
        const name = rule.category.trim().toLowerCase();
        const chosen = typeof entry.color === 'string' && CHROME_COLORS.has(entry.color.toLowerCase());
        const color = chosen ? rule.color
          : colours.get(name) ?? storedColour(name) ?? (CHROME_COLORS.has(previous?.color) ? previous.color : 'blue');
        colours.set(name, color);
        const record = {
          ...rule,
          color,
          confidence,
          matchCount,
          userOverride: true,
          source: 'manual_rule',
          schemaVersion: LEARNING_SCHEMA_VERSION,
          createdAt: previous?.createdAt ?? (Number.isInteger(entry.createdAt) ? entry.createdAt : now),
          updatedAt: time++
        };
        if (previous) {
          next[index] = record;
          // Its slot is taken again, so it no longer counts as free.
          replaced.delete(previous);
          result.updated++;
        } else {
          indexByKey.set(rule.pattern, next.length);
          next.push(record);
          result.added++;
        }
        accepted.push(entry);
        changed = true;
      }

      let written = next;
      if (changed) written = next.filter(rule => !replaced.has(rule));
      written = written.map(rule => {
        const color = isValidRule(rule) ? colours.get(rule.category.trim().toLowerCase()) : undefined;
        return color && rule.color !== color ? { ...rule, color } : rule;
      });
      result.total = written.length;
      if (!changed) return;
      if (await setUnlessReset(epoch, { [this.STORAGE_KEY]: written })) {
        result.undo = { before: stored, after: written, epoch };
        result.accepted = accepted;
      } else {
        result.stale = true;
        result.total = stored.length;
      }
    });
    return result;
  }

  /**
   * Delete the rules with this pattern, or one stored record as getStoredRules
   * returned it, which also removes a record without a usable pattern. Every
   * other record stays as it is. A damaged record can be a bare text:
   * `options.record` says that the target is a record and not a pattern.
   * Returns what restoreRules needs to undo it, or null when nothing was removed.
   */
  static async deleteRule(target, options) {
    const byPattern = typeof target === 'string' && !options?.record;
    const wanted = byPattern ? target.toLowerCase() : recordText(target);
    return this.rewriteStored(options, stored => {
      if (byPattern) return stored.filter(rule => typeof rule?.pattern !== 'string' || rule.pattern.toLowerCase() !== wanted);
      const position = stored.findIndex(rule => recordText(rule) === wanted);
      return stored.filter((_, index) => index !== position);
    });
  }

  /**
   * Undo a change: put `before` back as the stored list, record by record as
   * it was. Both lists and the epoch come from the write itself, so a rule saved
   * elsewhere just before it is not lost. Nothing is written, and the answer is
   * false, when the rules changed or were cleared since.
   */
  static async restoreRules({ before, after, epoch }) {
    return Boolean(await this.rewriteStored({ epoch }, stored => (this.sameRules(stored, after) ? before : stored)));
  }

  /** Whether two lists hold the same stored records, whatever the order of their fields. */
  static sameRules(list, other) {
    return JSON.stringify(list.map(recordText)) === JSON.stringify(other.map(recordText));
  }

  /**
   * Write the list that `change` makes of the stored one, unless both are the
   * same. Returns both lists and their epoch, or null when nothing was written.
   * It fails only when nothing was written: the rules stand even if the cached
   * results stay, and ExactResultCache.clear tells a caller whether they did.
   */
  static async rewriteStored(options, change) {
    const origin = await writeOrigin(options);
    let written = null;
    await serializeWrite(async () => {
      const { stored, epoch } = await this.readStored();
      if (epoch !== origin) return;
      const next = change(stored);
      if (next === stored || (next.length === stored.length && next.every((rule, index) => rule === stored[index]))) return;
      if (!await setUnlessReset(epoch, { [this.STORAGE_KEY]: next })) return;
      written = { before: stored, after: next, epoch };
      try {
        if (await readResetEpoch() !== epoch) return;
        // Plan memory does not depend on rules: rules are applied as
        // locked groups at plan time, so only whole cached results go stale.
        await chrome.storage.local.remove(EXACT_RESULTS_KEY);
      } catch { /* The write above stands. */ }
    });
    return written;
  }

  /**
   * Reset all learned rules
   */
  static async resetRules() {
    // Queued behind this context's pending writes. Writes queued in another
    // context see the new epoch and drop, or land stamped as pre-reset.
    await serializeWrite(async () => {
      const data = await chrome.storage.local.get(RESET_EPOCH_KEY);
      await chrome.storage.local.set({ [RESET_EPOCH_KEY]: resetEpochOf(data) + 1 });
      await chrome.storage.local.remove([
        this.STORAGE_KEY,
        GROUP_PREFERENCES_KEY,
        EXACT_RESULTS_KEY,
        TAB_LABELS_KEY,
        PLAN_MEMORY_KEY,
        LEGACY_TAB_ASSIGNMENTS_KEY,
        LEGACY_RULES_BACKUP_KEY
      ]);
      // Session plans keep their origin stamp; get() rejects them after this
      // epoch bump, including old writes that land after the reset completes.
    });
    await chrome.storage.local.set({ [LEARNING_SCHEMA_KEY]: LEARNING_SCHEMA_VERSION });
  }

  /**
   * Remember a user rename only for the exact semantic cohort they renamed.
   * This cannot turn one Slack channel or Gmail message into a domain-wide rule.
   */
  static async learnGroupRename(tabs, category, color, options) {
    if (!tabs?.length || !category) return;
    const origin = await writeOrigin(options);
    const signature = await buildGroupSignature(tabs);
    await serializeWrite(async () => {
      const { preferences, epoch } = await readGroupPreferences();
      if (epoch !== origin) return;
      const next = preferences.filter(pref => pref.signature !== signature);
      next.unshift({
        signature,
        category: String(category).slice(0, 40),
        color: color || 'blue',
        updatedAt: Date.now(),
        g: epoch
      });
      if (!await setUnlessReset(epoch, {
        [GROUP_PREFERENCES_KEY]: next.slice(0, MAX_GROUP_PREFERENCES)
      })) return;
      if (await readResetEpoch() !== epoch) return;
      await chrome.storage.local.remove(EXACT_RESULTS_KEY);
    });
  }

  static async applyGroupPreferences(groups, tabs) {
    const { preferences } = await readGroupPreferences();
    if (preferences.length === 0) return groups;

    const preferenceMap = new Map(preferences.map(pref => [pref.signature, pref]));
    const tabMap = new Map((tabs || []).map(tab => [tab.id, tab]));
    const resolved = [];
    for (const group of groups || []) {
      const groupTabs = (group.tabIds || []).map(id => tabMap.get(id)).filter(Boolean);
      const signature = await buildGroupSignature(groupTabs);
      const preference = preferenceMap.get(signature);
      resolved.push(preference
        // The saved colour is deliberate, also when it equals the automatic one.
        ? { ...group, name: preference.category, ...(preference.color ? { color: preference.color, colorExplicit: true } : {}) }
        : group);
    }
    return resolved;
  }
}

/** Group preferences written since the last reset. */
async function readGroupPreferences() {
  const data = await chrome.storage.local.get([GROUP_PREFERENCES_KEY, RESET_EPOCH_KEY]);
  const epoch = resetEpochOf(data);
  const stored = Array.isArray(data[GROUP_PREFERENCES_KEY]) ? data[GROUP_PREFERENCES_KEY] : [];
  return { preferences: stored.filter(pref => epochOf(pref?.g) === epoch), epoch };
}

/** Exact results written since the last reset and still inside their TTL. */
async function readExactResults(now) {
  const data = await chrome.storage.local.get([EXACT_RESULTS_KEY, RESET_EPOCH_KEY]);
  const epoch = resetEpochOf(data);
  const stored = Array.isArray(data[EXACT_RESULTS_KEY]) ? data[EXACT_RESULTS_KEY] : [];
  const records = stored.filter(record =>
    epochOf(record?.g) === epoch && now - Number(record?.createdAt || 0) <= EXACT_RESULT_TTL_MS);
  return { records, epoch };
}

/**
 * Content-addressed reuse for an unchanged semantic tab set. Unlike learned URL
 * rules, a changed title or URL hint always produces a cache miss.
 */
export class ExactResultCache {
  static STORAGE_KEY = EXACT_RESULTS_KEY;

  static async makeContext(tabs, scope) {
    const entries = await fingerprintTabs(tabs);
    const signature = await digestText(`${scope}\n${entries.map(entry => entry.fingerprint).sort().join('|')}`);
    return { entries, signature, scope };
  }

  static async get(tabs, scope) {
    const context = await this.makeContext(tabs, scope);
    const { records } = await readExactResults(Date.now());
    const record = records.find(item => item.signature === context.signature && item.scope === scope);
    if (!record) return { groups: null, context };

    const idsByFingerprint = new Map();
    for (const entry of context.entries) {
      if (!idsByFingerprint.has(entry.fingerprint)) idsByFingerprint.set(entry.fingerprint, []);
      idsByFingerprint.get(entry.fingerprint).push(entry.tab.id);
    }

    const groups = [];
    const assigned = new Set();
    for (const cachedGroup of record.groups || []) {
      const { fingerprints = [] } = cachedGroup;
      const cachedDetails = { name: cachedGroup.name, color: cachedGroup.color, ...planGroupMetadata(cachedGroup) };
      const tabIds = [];
      for (const fingerprint of fingerprints) {
        const id = idsByFingerprint.get(fingerprint)?.shift();
        if (id !== undefined) {
          tabIds.push(id);
          assigned.add(id);
        }
      }
      if (tabIds.length > 0) groups.push({ ...cachedDetails, tabIds });
    }

    if (assigned.size !== tabs.length) return { groups: null, context };
    return { groups, context };
  }

  static async put(context, groups, options) {
    if (!context?.signature || !Array.isArray(groups)) return;
    const origin = await writeOrigin(options);
    const fingerprintById = new Map(context.entries.map(entry => [entry.tab.id, entry.fingerprint]));
    const cachedGroups = groups.map(group => ({
      name: group.name,
      color: group.color,
      ...planGroupMetadata(group),
      fingerprints: (group.tabIds || []).map(id => fingerprintById.get(id)).filter(Boolean)
    })).filter(group => group.fingerprints.length > 0);

    await serializeWrite(async () => {
      const { records: stored, epoch } = await readExactResults(Date.now());
      if (epoch !== origin) return;
      const records = stored.filter(record => record.signature !== context.signature);
      records.unshift({
        signature: context.signature,
        scope: context.scope,
        createdAt: Date.now(),
        g: epoch,
        groups: cachedGroups
      });
      await setUnlessReset(epoch, { [this.STORAGE_KEY]: records.slice(0, MAX_EXACT_RESULTS) });
    });
  }

  static async clear() {
    await chrome.storage.local.remove(this.STORAGE_KEY);
  }
}

function toList(values) {
  return Array.isArray(values) || values instanceof Set ? [...values] : [];
}

function isPlanKey(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

function uniqueStrings(values, limit, accept) {
  const out = [];
  for (const value of toList(values)) {
    if (out.length >= limit) break;
    if (typeof value === 'string' && value && accept(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

/** Sorted, de-duplicated candidate keys. */
function planKeyList(values, limit = Infinity) {
  return [...new Set(toList(values).filter(isPlanKey))].sort().slice(0, limit);
}

/** Only semantic identifiers and provenance, never title/URL/token payloads. */
function planGroupMetadata(group) {
  const metadata = {};
  if (isPlanKey(group?.key)) metadata.key = group.key;
  if (Array.isArray(group?.keys) || group?.keys instanceof Set) metadata.keys = planKeyList(group.keys, MAX_NAME_KEYS);
  if (Array.isArray(group?.categories) || group?.categories instanceof Set) {
    const categories = new Set(group.categories);
    metadata.categories = CATEGORY_KEYS.filter(key => categories.has(key));
  }
  if (group?.dominant !== undefined) metadata.dominant = CATEGORY_KEY_SET.has(group.dominant) ? group.dominant : null;
  if (group?.kind !== undefined) metadata.kind = ['task', 'category', 'folder', 'site', 'split', 'rule', 'social', 'review'].includes(group.kind) ? group.kind : null;
  if (typeof group?.locked === 'boolean') metadata.locked = group.locked;
  if (['deterministic', 'model', 'memory-user', 'user'].includes(group?.nameSource)) metadata.nameSource = group.nameSource;
  return metadata;
}

const TRAILING_JOINERS = /[\s&·|:;,/+\-\u2013\u2014\u200D]+$/u;

/**
 * A user's own group name as it is stored and re-applied: control characters
 * and runs of spaces collapsed, cut to GROUP_NAME_LIMIT before a word that
 * would not fit. Generic words, punctuation and emoji are the user's choice and
 * stay. Returns '' for an empty name or the reserved Review Later name, so
 * nothing is stored that would never be applied.
 */
export function normalizeUserGroupName(raw) {
  if (typeof raw !== 'string') return '';
  const name = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...name];
  let clamped = name;
  if (chars.length > GROUP_NAME_LIMIT) {
    const head = chars.slice(0, GROUP_NAME_LIMIT).join('');
    // Drop the partial last word; a single long word is cut where it is.
    const atWord = chars[GROUP_NAME_LIMIT] === ' ' ? head : head.replace(/\s\S*$/u, '');
    clamped = atWord.replace(TRAILING_JOINERS, '').trim() || head.trim();
  }
  if (clamped.toLocaleLowerCase() === REVIEW_GROUP_NAME.toLocaleLowerCase()) return '';
  return clamped;
}

/**
 * Shape a user rename for storage. Records of another source are names a model
 * chose in earlier versions; nothing uses them, so they are left out.
 */
function normalizeNameRecord(raw) {
  if (!raw || typeof raw !== 'object' || raw.s !== 'user') return null;
  const n = normalizeUserGroupName(raw.n);
  if (!n) return null;
  return {
    k: planKeyList(raw.k, MAX_NAME_KEYS),
    f: uniqueStrings(raw.f, MAX_NAME_FINGERPRINTS, value => value.length <= 80),
    n,
    c: CHROME_COLORS.has(raw.c) ? raw.c : null,
    s: 'user',
    t: Number(raw.t) || 0
  };
}

/**
 * What stays of an older rename beside a newer one. Two sets that share more
 * than half of all their tabs are the same group, so the newer name replaces
 * the older one. Otherwise tabs were taken out of the older group: it keeps its
 * name for the tabs the new name does not cover, and null means none are left.
 */
function withoutRenamedTabs(old, fingerprints) {
  const renamed = new Set(fingerprints);
  const left = old.f.filter(fingerprint => !renamed.has(fingerprint));
  const shared = old.f.length - left.length;
  if (shared === 0) return old;
  if (left.length === 0 || shared > 0.5 * (renamed.size + left.length)) return null;
  return { ...old, f: left };
}

/** Plan memory and the reset epoch it was read at. */
async function readPlanMemoryState(now) {
  const data = await chrome.storage.local.get([PLAN_MEMORY_KEY, RESET_EPOCH_KEY]);
  const epoch = resetEpochOf(data);
  return { memory: parsePlanMemory(data[PLAN_MEMORY_KEY], epoch, now), epoch };
}

function parsePlanMemory(record, epoch, now) {
  if (!record || record.v !== PLAN_MEMORY_VERSION || epochOf(record.g) !== epoch) {
    return { v: PLAN_MEMORY_VERSION, names: [] };
  }
  const names = (Array.isArray(record.names) ? record.names : [])
    .map(normalizeNameRecord)
    .filter(item => item && now - item.t <= USER_NAME_TTL_MS)
    .sort((a, b) => b.t - a.t);
  return { v: PLAN_MEMORY_VERSION, names };
}

/**
 * The names people gave their tab groups, with fingerprints of the tabs, kept
 * for 90 days. Stores no title words or URLs.
 */
export class PlanMemory {
  static STORAGE_KEY = PLAN_MEMORY_KEY;

  /** @returns {Promise<{v: number, names: object[]}>} newest first */
  static async read() {
    await settledWrites();
    return (await readPlanMemoryState(Date.now())).memory;
  }

  /**
   * Remember a user rename for the tabs it covered. transferNames in planner.js
   * decides which later group the name goes to.
   */
  static async recordUserRename({ tabs, name, color, keys } = {}, options) {
    const list = Array.isArray(tabs) ? tabs.filter(Boolean) : [];
    // Nothing from an incognito window is remembered.
    if (list.length === 0 || list.some(tab => tab.incognito)) return;
    const origin = await writeOrigin(options);
    const fingerprints = await Promise.all(list.map(fingerprintTab));
    const record = normalizeNameRecord({ k: keys, f: fingerprints, n: name, c: color, s: 'user', t: Date.now() });
    if (!record || record.f.length === 0) return;

    await serializeWrite(async () => {
      const { memory, epoch } = await readPlanMemoryState(record.t);
      if (epoch !== origin) return;
      const older = memory.names.map(old => withoutRenamedTabs(old, fingerprints)).filter(Boolean);
      const names = [record, ...older].sort((a, b) => b.t - a.t).slice(0, MAX_NAME_RECORDS);
      await setUnlessReset(epoch, { [PLAN_MEMORY_KEY]: { v: PLAN_MEMORY_VERSION, g: epoch, names } });
    });
  }
}

function sessionArea() {
  return globalThis.chrome?.storage?.session || null;
}

function toWindowId(windowId) {
  const id = Number(windowId);
  return Number.isInteger(id) && id >= 0 ? id : null;
}

/** Copy only the listed fields so no title, URL or token rides along. */
function copyWindowPlanGroups(groups) {
  return groups.map(group => ({
    name: typeof group?.name === 'string' ? group.name : '',
    color: CHROME_COLORS.has(group?.color) ? group.color : null,
    ...planGroupMetadata(group),
    keys: planKeyList(group?.keys, MAX_NAME_KEYS),
    tabIds: toList(group?.tabIds).filter(Number.isInteger),
    dominant: CATEGORY_KEY_SET.has(group?.dominant) ? group.dominant : null,
    kind: planGroupMetadata(group).kind || null
  }));
}

/**
 * The last model plan a window's upkeep counts against: each unlocked tab it
 * covered as [tabId, digest of title and address] and its groups. Digests
 * only, never a title or URL.
 */
function copyPlanBase(base) {
  if (!base || typeof base.scope !== 'string' || !Array.isArray(base.tabs) || !Array.isArray(base.groups)) return null;
  const tabs = base.tabs
    .filter(pair => Array.isArray(pair) && Number.isInteger(pair[0]) && isDigest(pair[1]))
    .map(([tabId, digest]) => [tabId, digest]);
  return { scope: base.scope, tabs, groups: copyWindowPlanGroups(base.groups) };
}

function isDigest(value) {
  return typeof value === 'string' && /^[0-9a-z-]{1,64}$/.test(value);
}

/**
 * The tabs Foldnex itself put in the tab group they are in, as [tabId,
 * groupId, address digest, title digest] of the page each was placed for.
 */
function copyPlacements(placements) {
  return toList(placements).filter(entry => Array.isArray(entry) && entry.length === 4
    && Number.isInteger(entry[0]) && Number.isInteger(entry[1]) && isDigest(entry[2]) && isDigest(entry[3]));
}

/**
 * The latest plan for each window, in storage.session: tab IDs, names and
 * semantic metadata only, cleared when the browser restarts. Used to repeat or
 * extend the plan, by auto-grouping and by the rename key lookup.
 */
export class WindowPlanStore {
  static KEY_PREFIX = WINDOW_PLAN_PREFIX;

  static keyFor(windowId) {
    return `${WINDOW_PLAN_PREFIX}${windowId}`;
  }

  /** @returns {Promise<{v: number, g: number, windowId: number, updatedAt: number, groups: object[]}|null>} */
  static async get(windowId) {
    const area = sessionArea();
    const id = toWindowId(windowId);
    if (!area || id === null) return null;
    await settledWrites();
    const key = this.keyFor(id);
    const record = (await area.get(key))[key];
    const epoch = await readResetEpoch();
    if (!record || record.v !== WINDOW_PLAN_VERSION || epochOf(record.g) !== epoch
      || record.windowId !== id || !Array.isArray(record.groups)) {
      return null;
    }
    return record;
  }

  /**
   * `plan.applied` is the applied plan an unchanged window may reuse:
   * {tabSet, scope, locked, groups}, the tab-set signature, engine scope and
   * locked partition it is bound to. `plan.base` is the last model plan that
   * upkeep counts new tabs against, with its engine scope (copyPlanBase); it
   * is kept apart from `applied`, so a later local result does not end it.
   * null clears either; leaving one out (the Auto-group refresh) keeps the
   * one already stored for this epoch. `plan.reviewGroupId` is the tab group
   * that is Review Later on the strip and `plan.placements` the tabs Foldnex
   * placed (copyPlacements); both describe the strip as this plan left it.
   */
  static async put(windowId, plan, options) {
    const area = sessionArea();
    const id = toWindowId(windowId);
    if (!area || id === null || !Array.isArray(plan?.groups)) return;
    const origin = await writeOrigin(options);
    const record = {
      v: WINDOW_PLAN_VERSION,
      g: origin,
      windowId: id,
      updatedAt: Date.now(),
      groups: copyWindowPlanGroups(plan.groups)
    };
    const applied = plan.applied;
    if (applied && typeof applied.tabSet === 'string' && typeof applied.scope === 'string'
      && typeof applied.locked === 'string' && Array.isArray(applied.groups)) {
      record.applied = { tabSet: applied.tabSet, scope: applied.scope, locked: applied.locked, groups: copyWindowPlanGroups(applied.groups) };
    }
    const base = copyPlanBase(plan.base);
    if (base) record.base = base;
    if (Number.isInteger(plan.reviewGroupId)) record.reviewGroupId = plan.reviewGroupId;
    const placements = copyPlacements(plan.placements);
    if (placements.length > 0) record.placements = placements;
    const key = this.keyFor(id);
    await serializeWrite(async () => {
      if (await readResetEpoch() !== origin) return;
      if (applied === undefined || plan.base === undefined) {
        const previous = (await area.get(key))[key];
        if (previous?.v === WINDOW_PLAN_VERSION && epochOf(previous.g) === origin && previous.windowId === id) {
          if (applied === undefined && previous.applied) record.applied = previous.applied;
          if (plan.base === undefined && previous.base) record.base = previous.base;
        }
      }
      await setUnlessReset(origin, { [key]: record }, area);
    });
  }

  static async remove(windowId) {
    const area = sessionArea();
    const id = toWindowId(windowId);
    if (!area || id === null) return;
    await area.remove(this.keyFor(id));
  }
}

/** A navigation the tab has not committed yet, when it leads elsewhere. */
function pendingNavigation(tab) {
  const pending = String(tab?.pendingUrl || '');
  return pending && pending !== String(tab?.url || '') ? `\n${pending}` : '';
}

/**
 * Identity of a window's tab set: each tab ID with a local digest of its full
 * URL (fragment included) and a pending navigation to another URL. A late plan
 * is bound to this, so a title that changes by itself (an unread count) does
 * not discard it. With `titles`, each tab's title counts too. Tab order does
 * not matter. Only the digest is ever stored; no URL or title is kept in clear.
 */
export async function tabSetSignature(tabs, { titles = false } = {}) {
  const list = tabs || [];
  const digests = await Promise.all(list.map(tab =>
    digestOnce(tab, `${titles ? normalizeCompleteTitle(tab?.title) : ''}\n${String(tab?.url || tab?.pendingUrl || '')}${pendingNavigation(tab)}`)));
  return digestText(list.map((tab, index) => `${tab?.id}:${digests[index]}`).sort().join('|'));
}

function planMembership(value) {
  return toList(value)
    .filter(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isInteger))
    .map(([tabId, groupId]) => [tabId, groupId]);
}

/**
 * A model plan that landed after its click, in storage.session per window:
 * the validated groups (tab IDs, names and semantic metadata only), the
 * signature of the tab set it was made for, the engine scope (also its
 * exact-cache scope) and locked partition it was made under, and the tab-group
 * membership after the local result was applied (tab and group IDs). Stamped
 * with the reset epoch.
 */
export class PlanOfferStore {
  static KEY_PREFIX = PLAN_OFFER_PREFIX;

  static keyFor(windowId) {
    return `${PLAN_OFFER_PREFIX}${windowId}`;
  }

  /** @returns {Promise<{v: number, g: number, windowId: number, createdAt: number, signature: string, scope: string, locked: string, membership: number[][], groups: object[]}|null>} */
  static async get(windowId) {
    const area = sessionArea();
    const id = toWindowId(windowId);
    if (!area || id === null) return null;
    await settledWrites();
    const key = this.keyFor(id);
    const record = (await area.get(key))[key];
    if (!record || record.v !== PLAN_OFFER_VERSION || epochOf(record.g) !== await readResetEpoch()
      || record.windowId !== id || !Array.isArray(record.groups) || typeof record.signature !== 'string') {
      return null;
    }
    return record;
  }

  static async put(windowId, offer, options) {
    const area = sessionArea();
    const id = toWindowId(windowId);
    if (!area || id === null || !Array.isArray(offer?.groups) || typeof offer.signature !== 'string') return false;
    const origin = await writeOrigin(options);
    const record = {
      v: PLAN_OFFER_VERSION,
      g: origin,
      windowId: id,
      // An offer stored again after a partial Apply is still the same answer.
      createdAt: Number.isFinite(offer.createdAt) ? offer.createdAt : Date.now(),
      signature: offer.signature,
      scope: typeof offer.scope === 'string' ? offer.scope : '',
      locked: typeof offer.locked === 'string' ? offer.locked : '',
      membership: planMembership(offer.membership),
      // Copy only the listed fields so no title, URL or token rides along.
      groups: offer.groups.map(group => ({
        name: typeof group?.name === 'string' ? group.name : '',
        color: CHROME_COLORS.has(group?.color) ? group.color : null,
        // A colour the user chose is not rotated beside an equal neighbour.
        ...(typeof group?.colorExplicit === 'boolean' ? { colorExplicit: group.colorExplicit } : {}),
        ...planGroupMetadata(group),
        tabIds: toList(group?.tabIds).filter(Number.isInteger)
      }))
    };
    let written = false;
    await serializeWrite(async () => {
      if (await readResetEpoch() !== origin) return;
      written = await setUnlessReset(origin, { [this.keyFor(id)]: record }, area);
    });
    return written;
  }

  static async remove(windowId) {
    const area = sessionArea();
    const id = toWindowId(windowId);
    if (!area || id === null) return;
    await area.remove(this.keyFor(id));
  }
}

export const CACHE_SCHEMA = Object.freeze({
  version: LEARNING_SCHEMA_VERSION,
  learningSchemaKey: LEARNING_SCHEMA_KEY,
  legacyBackupKey: LEGACY_RULES_BACKUP_KEY,
  groupPreferencesKey: GROUP_PREFERENCES_KEY
});
