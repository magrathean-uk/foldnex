/**
 * Foldnex - Options & Settings Controller
 */

import { ExactResultCache, LearningCache } from '../src/cache-engine.js';
import { describeCommand } from '../src/shortcuts.js';
import {
  CHROME_GROUP_COLORS,
  DEFAULT_PROVIDER,
  PROVIDER_CATALOG,
  LEGACY_PROVIDERS,
  isLoopbackUrl,
  planReasoningEffort,
  isOpenAIResponsesOnlyModel,
  ANTHROPIC_HOST,
  ANTHROPIC_PROFILE_KEY,
  anthropicStoredProfile,
  clearAnthropicCatalogProfiles,
  publishAnthropicCatalogProfiles,
  CLOUD_PROVIDER_MODES,
  providerHostPermission,
  hasProviderHostAccess,
  requestProviderHostAccess,
  listProviderModels,
  planWindowWithCloud,
  providerSettingKey,
  resolveProvider,
  resolveProviderEndpoint
} from '../src/ai-engine.js';
import { isLocalOllama } from '../src/background-classifier.js';
import { enforcePlan } from '../src/planner.js';
import { hasOpenaiProfile, loadSettings as loadSavedSettings, saveEngineChoice, saveProviderSecrets } from '../src/settings.js';
import { describeQualityCode, normaliseQuality } from '../src/run-quality.js';
import {
  describeAutoGroup, describeToolbar, describeQualityStatus, describeRunFallback, describeRunOutcome,
  describeRunRequest, describeRunSource, describeRunTime, describeServiceTiers
} from '../src/effective-behaviour.js';
import { PROVIDER_USAGE_KEY, readProviderUsageSummary, clearProviderUsage } from '../src/provider-usage.js';

// DOM elements - Navigation
const navItems = document.querySelectorAll('.nav-item');
const tabPanels = document.querySelectorAll('.tab-panel');
const toast = document.getElementById('toast');

// Provider elements
const providerSelectorName = document.getElementById('providerSelectorName');
const providerSelectorDescription = document.getElementById('providerSelectorDescription');
const providerSelectorMode = document.getElementById('providerSelectorMode');
const providerList = document.getElementById('providerList');
const engineConfirm = document.getElementById('engineConfirm');
const engineConfirmText = document.getElementById('engineConfirmText');
const btnUseEngine = document.getElementById('btnUseEngine');
const panelGeminiDetails = document.getElementById('panel-gemini-details');
const panelCompatibleDetails = document.getElementById('panel-compatible-details');
const panelOfflineDetails = document.getElementById('panel-offline-details');

// Gemini fields
const geminiApiKey = document.getElementById('geminiApiKey');
const geminiModel = document.getElementById('geminiModel');
const geminiModelFull = document.getElementById('geminiModelFull');
const compatibleModelFull = document.getElementById('compatibleModelFull');
const geminiTestStatus = document.getElementById('geminiTestStatus');
const geminiSaveStatus = document.getElementById('geminiSaveStatus');
const compatibleTestStatus = document.getElementById('compatibleTestStatus');
const compatibleSaveStatus = document.getElementById('compatibleSaveStatus');
const geminiReasoningEffort = document.getElementById('geminiReasoningEffort');
const geminiReasoningHelp = document.getElementById('geminiReasoningHelp');
const geminiModelOptions = document.getElementById('geminiModelOptions');
const geminiCustomModel = document.getElementById('geminiCustomModel');
const geminiModelsStatus = document.getElementById('geminiModelsStatus');
const btnRefreshGeminiModels = document.getElementById('btnRefreshGeminiModels');
const btnToggleGeminiKey = document.getElementById('btnToggleGeminiKey');
const btnSaveGemini = document.getElementById('btnSaveGemini');
const btnTestGemini = document.getElementById('btnTestGemini');

// OpenAI-compatible provider fields
const compatibleProviderTitle = document.getElementById('compatibleProviderTitle');
const compatibleApiKeyLabel = document.getElementById('compatibleApiKeyLabel');
const compatibleApiKey = document.getElementById('compatibleApiKey');
const compatibleModel = document.getElementById('compatibleModel');
const compatibleReasoningEffort = document.getElementById('compatibleReasoningEffort');
const openaiPrioritySection = document.getElementById('openaiPrioritySection');
const prefOpenaiPriority = document.getElementById('prefOpenaiPriority');
const prefAutoGroup = document.getElementById('prefAutoGroup');
const autoGroupStatus = document.getElementById('autoGroupStatus');
const toolbarStatus = document.getElementById('toolbarStatus');
const usageTiers = document.getElementById('usageTiers');
// Whether the popup's setup card has been answered; direct toolbar mode waits for it.
let setupAnswered = false;
const compatibleReasoningHelp = document.getElementById('compatibleReasoningHelp');
const compatibleModelOptions = document.getElementById('compatibleModelOptions');
const compatibleCustomModel = document.getElementById('compatibleCustomModel');
const compatibleModelsStatus = document.getElementById('compatibleModelsStatus');
const btnRefreshCompatibleModels = document.getElementById('btnRefreshCompatibleModels');
const compatibleBaseUrl = document.getElementById('compatibleBaseUrl');
const compatibleModelNote = document.getElementById('compatibleModelNote');
const compatibleBaseUrlNote = document.getElementById('compatibleBaseUrlNote');
const openaiOAuthToken = document.getElementById('openaiOAuthToken');
const oauthSection = document.getElementById('oauthSection');
const btnToggleCompatibleKey = document.getElementById('btnToggleCompatibleKey');
const btnSaveCompatible = document.getElementById('btnSaveCompatible');
const btnTestCompatible = document.getElementById('btnTestCompatible');

// Rules elements
const rulesTableBody = document.getElementById('rulesTableBody');
const noRulesMsg = document.getElementById('noRulesMsg');
const noRuleMatches = document.getElementById('noRuleMatches');
const btnClearRulesSearch = document.getElementById('btnClearRulesSearch');
const searchRulesInput = document.getElementById('searchRulesInput');
const newRulePattern = document.getElementById('newRulePattern');
const newRuleCategory = document.getElementById('newRuleCategory');
const newRuleColor = document.getElementById('newRuleColor');
const btnAddRule = document.getElementById('btnAddRule');
const btnClearRules = document.getElementById('btnClearRules');
const btnExportRules = document.getElementById('btnExportRules');
const btnImportRules = document.getElementById('btnImportRules');
const importFileInput = document.getElementById('importFileInput');

// Behavior elements
const prefOneClickMode = document.getElementById('prefOneClickMode');
const prefCollapseGroups = document.getElementById('prefCollapseGroups');
const groupingStrategyInputs = document.querySelectorAll('input[name="groupingStrategy"]');
const diagEngine = document.getElementById('diagEngine');
const diagSource = document.getElementById('diagSource');
const diagOutcome = document.getElementById('diagOutcome');
const diagTokens = document.getElementById('diagTokens');
const diagLatency = document.getElementById('diagLatency');
const diagQuality = document.getElementById('diagQuality');
const btnClearDiagnostics = document.getElementById('btnClearDiagnostics');
const diagFallback = document.getElementById('diagFallback');
const diagReasoning = document.getElementById('diagReasoning');
const diagReasoningTokens = document.getElementById('diagReasoningTokens');
const usageRequests = document.getElementById('usageRequests');
const usageTokens = document.getElementById('usageTokens');
const usageCache = document.getElementById('usageCache');
const usageProviders = document.getElementById('usageProviders');
const usageReasoning = document.getElementById('usageReasoning');
const usageCoverage = document.getElementById('usageCoverage');
const btnClearProviderUsage = document.getElementById('btnClearProviderUsage');

// Ollama on this device: how long the model stays loaded (keep_alive)
const pendingEngineNote = document.getElementById('pendingEngineNote');
const onDeviceSettings = document.getElementById('onDeviceSettings');
const prefModelUnloadAfter = document.getElementById('prefModelUnloadAfter');

/** The stored rules as the list shows them: { key, rule, state, pattern, category }. */
let ruleEntries = [];

/**
 * Engines whose settings use the key panel: the OpenAI-compatible ones and
 * Anthropic, whose fixed endpoint is shown read-only like theirs.
 */
function usesKeyPanel(provider) {
  return ['compatible', 'anthropic'].includes(PROVIDER_CATALOG[provider]?.mode);
}

const HOST_ACCESS_DENIED = `Chrome did not allow access to ${ANTHROPIC_HOST}, so cleanups run locally and nothing is sent. Save or Test connection asks again.`;
let selectedCompatibleProvider = 'openai';
let selectedProvider = DEFAULT_PROVIDER;
// Engine whose settings are shown; differs from the saved one only while a cloud engine waits for a key.
let panelProvider = DEFAULT_PROVIDER;
let savedProvider = DEFAULT_PROVIDER;
let pendingCloudProvider = null;
// The draft began with a choice in the list, not with Cloud setup: another choice ends it.
let pendingDirectChoice = false;
let savedOllamaBaseUrl = '';
// 'loading', then 'read' or 'failed'. Until they are read, nothing on the page
// is presented as saved.
let settingsState = 'loading';
// Whether savedProvider is known, from storage or from a choice made here.
let engineKnown = false;
const catalogRevisions = { gemini: 0, compatible: 0 };
// The connection revision of the Test connection run in flight (null when none).
let compatibleTestRevision = null;
const connectionRevisions = { gemini: 0, compatible: 0 };
let compatibleLoadRevision = 0;
// A draft exists only after an interactive OpenAI choice on a profile with
// no evidence of a previous OpenAI configuration.
let canStartOpenaiDraft = false;
let openaiDraftRequested = false;
let openaiPriorityDraft = null;
let compatibleSaving = false;
// A form can be saved only once it was filled from storage: an empty field
// after a failed read must never replace a stored key.
let compatibleLoaded = false;
let geminiLoaded = false;
let geminiSaving = false;
const SETTINGS_UNREAD = 'Saved settings could not be read, so this form stays closed and nothing is overwritten. Try again.';
let savingPriority = null;
const MODEL_UNLOAD_VALUES = ['immediately', '2m', '5m', '15m', '60m', 'never'];
const OLLAMA_BASE_URL_KEY = providerSettingKey('ollama', 'baseUrl');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

/**
 * Display toast notification
 */
function showToast(msg, type = 'success') {
  clearTimeout(showToast.timer);
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  toast.classList.remove('hidden');
  showToast.timer = setTimeout(() => {
    toast.classList.add('hidden');
  }, 3500);
}

/** What the rules notice can still do: undo the last change, or settle the rules an import left waiting. */
let rulesUndo = null;
let importChoice = null;
const rulesNoticeList = document.getElementById('rulesNoticeList');
const btnKeepMine = document.getElementById('btnKeepMine');
const btnUseFile = document.getElementById('btnUseFile');
const btnUndoRules = document.getElementById('btnUndoRules');

/**
 * A result that must stay readable (rule imports and removals). Unlike a
 * toast it is not replaced by a later toast; it stays until dismissed or the
 * next rules action. `undo` is what the write returned for restoreRules;
 * `choice` holds the rules of a file that differ from the saved ones.
 */
function showRulesNotice(msg, type = 'success', { undo = null, choice = null } = {}) {
  const notice = document.getElementById('rulesNotice');
  const text = document.getElementById('rulesNoticeText');
  if (!notice || !text) { showToast(msg, type === 'error' ? 'error' : 'success'); return; }
  rulesUndo = undo;
  importChoice = choice;
  text.textContent = msg;
  rulesNoticeList.replaceChildren(...(choice?.differing || []).map(item => {
    const row = document.createElement('li');
    row.textContent = `${item.pattern}: ${item.changes}`;
    return row;
  }));
  rulesNoticeList.classList.toggle('hidden', !choice);
  btnKeepMine.classList.toggle('hidden', !choice);
  btnUseFile.classList.toggle('hidden', !choice);
  btnUndoRules.classList.toggle('hidden', !undo);
  notice.dataset.type = type;
  notice.setAttribute('role', type === 'error' ? 'alert' : 'status');
  notice.classList.remove('hidden');
}

function clearRulesNotice() {
  const notice = document.getElementById('rulesNotice');
  const text = document.getElementById('rulesNoticeText');
  rulesUndo = null;
  importChoice = null;
  if (text) text.textContent = '';
  notice?.classList.add('hidden');
}

const plural = (count, one, many = `${one}s`) => `${count.toLocaleString('en-GB')} ${count === 1 ? one : many}`;

const count = value => value.toLocaleString('en-GB');

/** One accurate sentence set for an imported file, from applyRules' counts and the comparison before it. */
function describeImport(result, label) {
  const done = [];
  if (result.added) done.push(`${plural(result.added, 'rule')} added`);
  if (result.updated) done.push(`${plural(result.updated, 'rule')} updated`);
  const refused = [];
  const invalid = result.invalid - result.reserved;
  if (invalid) refused.push(`${count(invalid)} invalid`);
  if (result.reserved) refused.push(`${count(result.reserved)} for “Review Later”, a name Foldnex keeps for tabs that fit no group`);
  if (result.repeated) refused.push(`${count(result.repeated)} repeated in the file`);
  if (result.unprocessed) {
    refused.push(`${count(result.unprocessed)} not processed because the limit of ${LearningCache.MAX_RULES} rules is full`);
  }
  let msg = `${label}: ${done.length ? done.join(', ') : 'no rules added'}.`;
  if (result.same) msg += ` ${plural(result.same, 'rule')} already the same.`;
  if (refused.length) msg += ` Not imported: ${refused.join(', ')}.`;
  msg += describeAltered(result);
  if (result.unmatched) msg += ` ${plural(result.unmatched, 'added rule')} can never match an address; see Status in the list.`;
  return `${msg} ${plural(result.total, 'rule')} saved.`;
}

/** What Foldnex changed in the imported names and colours, or nothing. */
function describeAltered({ shortened, recoloured, keptColours }) {
  const altered = [];
  if (shortened) altered.push(`${plural(shortened, 'name')} shortened to ${MAX_CATEGORY} characters`);
  if (recoloured) altered.push(`${plural(recoloured, 'unknown colour')} replaced`);
  if (keptColours) altered.push(`${plural(keptColours, 'rule')} took the colour your group already has`);
  return altered.length ? ` Changed: ${altered.join(', ')}.` : '';
}

/** Count what the saved entries of a file lost, and the ones no address can match; refused entries do not count. */
function countAlteredRules(entries) {
  const altered = { shortened: 0, recoloured: 0, unmatched: 0 };
  for (const entry of entries) {
    const { rule } = LearningCache.normaliseRule(entry);
    if (!rule || !ruleEntries.some(item => item.key === rule.pattern)) continue;
    if (entry.category.trim().length > MAX_CATEGORY) altered.shortened++;
    if (entry.color && !knownColour(entry.color)) altered.recoloured++;
    if (!LearningCache.assessPattern(rule.pattern).ok) altered.unmatched++;
  }
  return altered;
}

/** A Chrome group colour as stored, or null for anything else. */
function knownColour(value) {
  const colour = String(value ?? '').toLowerCase();
  return CHROME_GROUP_COLORS.includes(colour) ? colour : null;
}

/** What an entry of a rules file would change in the saved rule, in words, or nothing. */
function describeRuleChange(saved, entry, name) {
  const changes = [];
  const current = String(saved.category ?? '').trim();
  if (current !== name) changes.push(`“${current}” becomes “${name}”`);
  // A colour or confidence that the file leaves out changes nothing.
  const colour = knownColour(entry.color);
  if (colour && colour !== (saved.color || 'blue')) changes.push(`${saved.color || 'blue'} becomes ${colour}`);
  const confidence = saved.confidence ?? 1;
  if (typeof entry.confidence === 'number' && entry.confidence >= 0 && entry.confidence <= 1 && entry.confidence !== confidence) {
    changes.push(`confidence ${Math.round(confidence * 100)}% becomes ${Math.round(entry.confidence * 100)}%`);
  }
  if (saved.source !== 'manual_rule' && (entry.source ?? 'manual_rule') === 'manual_rule') changes.push('an observed rule becomes one of yours');
  return changes.join(', ');
}

/**
 * Sort the entries of a rules file by what they would do to the saved rules:
 * `fresh` can go in at once (applyRules refuses and counts the invalid ones),
 * `differing` would replace a rule, and the rest changes nothing.
 */
function compareImport(entries, stored) {
  const saved = new Map(stored.map(rule => [ruleKey(rule), rule]));
  const seen = new Set();
  const plan = { fresh: [], differing: [], same: 0, repeated: 0, keptColours: 0 };
  for (const entry of entries) {
    const { rule } = LearningCache.normaliseRule(entry);
    if (!rule) { plan.fresh.push(entry); continue; }
    if (seen.has(rule.pattern)) { plan.repeated++; continue; }
    seen.add(rule.pattern);
    const current = saved.get(rule.pattern);
    if (current) {
      // Only a colour that the file changes within the same group may change the
      // group; otherwise the group keeps its colour, also for a rule that joins it.
      const group = LearningCache.groupColour(stored, rule.category);
      const joins = String(current.category ?? '').trim().toLowerCase() !== rule.category.toLowerCase();
      const recolours = !joins && knownColour(entry.color) !== (current.color || 'blue');
      const taken = group && !recolours ? { ...entry, color: group } : entry;
      const changes = describeRuleChange(current, joins ? taken : entry, rule.category);
      if (changes) plan.differing.push({ entry: taken, pattern: rule.pattern, changes });
      else plan.same++;
      continue;
    }
    // A group has one colour, so a new rule for a group that exists takes that
    // colour instead of changing the rules already there.
    const used = LearningCache.groupColour(stored, rule.category);
    if (used && entry.color && knownColour(entry.color) !== used) plan.keptColours++;
    plan.fresh.push(used ? { ...entry, color: used } : entry);
  }
  return plan;
}

/**
 * Switch tabs in options layout
 */
function activateSettingsTab(item, { resetScroll = true } = {}) {
  navItems.forEach(navItem => {
    const active = navItem === item;
    navItem.classList.toggle('active', active);
    navItem.setAttribute('aria-selected', String(active));
    navItem.tabIndex = active ? 0 : -1;
  });
  tabPanels.forEach(panel => panel.classList.toggle('active', panel.id === `tab-${item.dataset.tab}`));
  // A deep link scrolls once to its own target; a reset here would race it.
  if (resetScroll) {
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    });
  }
}

navItems.forEach((item, index) => {
  item.addEventListener('click', () => activateSettingsTab(item));
  item.addEventListener('keydown', event => {
    let nextIndex;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % navItems.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + navItems.length) % navItems.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = navItems.length - 1;
    else return;
    event.preventDefault();
    activateSettingsTab(navItems[nextIndex]);
    navItems[nextIndex].focus();
  });
});

// The native disclosure keeps existing providers reachable in the same radio group.
const PROVIDER_GROUPS = [
  { id: 'providerGroupLocal', title: 'On this device', section: 'device' },
  { id: 'providerGroupCloud', title: 'Advanced cloud providers', section: 'cloud' },
  { id: 'providerGroupServer', title: 'Advanced · your own server', section: 'server' },
  { id: 'providerGroupLegacy', title: 'Legacy engines', section: 'legacy' }
];

function providerSection(id, provider) {
  if (LEGACY_PROVIDERS.includes(id)) return 'legacy';
  if (provider.mode === 'local') return 'device';
  return provider.local ? 'server' : 'cloud';
}

const engineStatusElements = new Map();
const engineTagElements = new Map();
// Status words per engine, from the saved credentials and Chrome's host access.
const engineStatuses = {};

function renderProviderList() {
  providerList.textContent = '';
  engineStatusElements.clear();
  engineTagElements.clear();
  for (const group of PROVIDER_GROUPS) {
    const legacy = group.section === 'legacy';
    const section = document.createElement(legacy ? 'details' : 'div');
    section.className = 'provider-group';
    if (legacy) section.id = 'providerLegacy';
    else section.setAttribute('role', 'group');
    section.setAttribute('aria-labelledby', group.id);
    const heading = document.createElement(legacy ? 'summary' : 'span');
    heading.className = 'provider-group-title';
    heading.id = group.id;
    heading.textContent = group.title;
    const rows = document.createElement('div');
    rows.className = 'provider-group-rows';

    Object.entries(PROVIDER_CATALOG).forEach(([id, provider]) => {
      if (providerSection(id, provider) !== group.section) return;
      const label = document.createElement('label');
      label.className = 'provider-row';

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'providerSelect';
      radio.value = id;
      radio.className = 'provider-radio';

      const copy = document.createElement('span');
      copy.className = 'provider-row-copy';
      const name = document.createElement('strong');
      name.textContent = provider.name;
      const description = document.createElement('span');
      description.textContent = provider.description;
      const tag = document.createElement('span');
      tag.className = 'engine-tag hidden';
      engineTagElements.set(id, tag);
      name.append(' ', tag);
      copy.append(name, description);
      // Each row ends in its status word (Ready, Configured, Access needed, Not set up).
      const status = document.createElement('span');
      status.className = 'status st-n';
      engineStatusElements.set(id, status);
      label.append(radio, copy, status);
      rows.append(label);
    });
    section.append(heading, rows);
    providerList.append(section);
  }
}

function getProviderRadios() {
  return document.querySelectorAll('input[name="providerSelect"]');
}

function providerPanel(provider) {
  const config = PROVIDER_CATALOG[provider];
  if (provider === 'gemini_api') return panelGeminiDetails;
  if (provider === 'offline') return panelOfflineDetails;
  if (usesKeyPanel(provider)) return panelCompatibleDetails;
  return null;
}

function syncProviderSelector(provider) {
  const config = PROVIDER_CATALOG[provider];
  if (!config) return;
  selectedProvider = provider;
  providerSelectorName.textContent = config.name;
  providerSelectorDescription.textContent = config.description;
  providerSelectorName.title = config.name;
  providerSelectorDescription.title = config.description;
  providerSelectorMode.textContent = LEGACY_PROVIDERS.includes(provider) || (provider === 'ollama' && !onDeviceProvider(provider))
    ? 'Legacy' : config.mode === 'local' ? 'Local' : config.local ? 'Your server' : 'Advanced';
}

/** The storage key that holds an engine's API key. */
function apiKeyStorageKey(provider) {
  return provider === 'gemini_api' ? 'geminiApiKey' : providerSettingKey(provider, 'apiKey');
}

// Stands for a value that is still being read; 'Unavailable' is for a read that failed.
const NOT_READ = '–';

const STATUS_CLASSES = ['st-ok', 'st-warn', 'st-n'];
/** An undefined status is still being read; null could not be read. */
function setStatusWord(element, status) {
  if (!element) return;
  element.textContent = status === undefined ? NOT_READ : status?.word || 'Unavailable';
  STATUS_CLASSES.forEach(name => element.classList.remove(name));
  element.classList.add(status?.tone || 'st-n');
}

/**
 * Work out each engine's status word from what is saved on this device:
 * Offline is always ready, keyed engines are configured once a key is saved,
 * and Anthropic also needs Chrome's host access.
 */
async function refreshEngineStatuses() {
  const keyNames = Object.keys(PROVIDER_CATALOG).map(apiKeyStorageKey);
  const orElse = (read, fallback) => read.catch(() => fallback);
  const [stored, storedSync, anthropicAccess] = await Promise.all([
    orElse(chrome.storage.local.get([...keyNames, 'openaiOAuthToken']), null),
    orElse(chrome.storage.sync.get(['openaiModel']), {}),
    orElse(hasProviderHostAccess('anthropic'), false)
  ]);
  for (const [id, config] of Object.entries(PROVIDER_CATALOG)) {
    if (!stored) {
      engineStatuses[id] = null;
      continue;
    }
    const hasKey = Boolean(stored[apiKeyStorageKey(id)]) || (id === 'openai' && Boolean(stored.openaiOAuthToken));
    let status;
    if (config.mode === 'local') status = { word: 'Ready', tone: 'st-ok' };
    else if (config.keyOptional) {
      status = hasKey || savedProvider === id || (id === 'ollama' && savedOllamaBaseUrl)
        ? { word: 'Configured', tone: 'st-ok' } : settingsState === 'read' ? { word: 'Not set up', tone: 'st-n' } : null;
      // The same resolver the popup and the request path use: a refused address is not used.
      if (id === 'ollama' && status?.tone === 'st-ok' && !ollamaAddressAccepted(savedOllamaBaseUrl)) {
        status = { word: 'Address refused', tone: 'st-warn' };
      }
    } else if (!hasKey) {
      status = savedProvider === id ? { word: 'Key missing', tone: 'st-warn' } : { word: 'Not set up', tone: 'st-n' };
    } else if (id === 'openai' && storedSync.openaiModel && isOpenAIResponsesOnlyModel(storedSync.openaiModel)) {
      status = { word: 'Model unsupported', tone: 'st-warn' };
    } else if (providerHostPermission(id) && !anthropicAccess) status = { word: 'Access needed', tone: 'st-warn' };
    else status = { word: 'Configured', tone: 'st-ok' };
    engineStatuses[id] = status;
  }
  for (const [id, element] of engineStatusElements) setStatusWord(element, engineStatuses[id]);
  renderFigures();
}

/** True when the endpoint resolver accepts the saved Ollama address (an empty one means the default). */
function ollamaAddressAccepted(savedBaseUrl) {
  try {
    resolveProviderEndpoint('ollama', savedBaseUrl);
    return true;
  } catch {
    return false;
  }
}

// Undefined while the value is being read, null when it could not be read.
let lastRunAt;
let runHistoryCleared = false;
const RUN_CLEARED_KEY = 'foldnex_run_history_cleared_at';
let providerUsageCalls;
let rulesLoaded = false;
let rulesFailed = false;

function formatRunDate(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  try {
    return new Date(timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return null;
  }
}

function setFigure(id, text, unitId, unit) {
  const element = document.getElementById(id);
  if (element) element.textContent = text;
  const unitElement = unitId ? document.getElementById(unitId) : null;
  if (unitElement) {
    unitElement.textContent = unit || '';
    unitElement.classList.toggle('hidden', !unit);
  }
}

/** The four band figures on each section, from the same data the page shows below them. */
function renderFigures() {
  renderEngineTags();
  const engine = resolveProvider(savedProvider);
  const unread = settingsState === 'failed' ? 'Unavailable' : NOT_READ;
  setFigure('figEngine', engineKnown ? PROVIDER_CATALOG[engine].name : unread);
  setStatusWord(document.getElementById('figEngineStatus'),
    engineKnown ? engineStatuses[engine] : settingsState === 'failed' ? null : undefined);
  setCountFigure('figRequests', providerUsageCalls, 'request');
  const runDate = lastRunAt === undefined ? NOT_READ : lastRunAt === null ? 'Unavailable'
    : formatRunDate(lastRunAt) || (runHistoryCleared ? 'Cleared' : 'None');
  setFigure('figEngineLastRun', runDate);
  setFigure('figBehaviourLastRun', runDate);

  const countRules = rules => (rulesFailed ? null : rulesLoaded ? rules.length : undefined);
  setCountFigure('figRulesSaved', countRules(ruleEntries), 'rule');
  setCountFigure('figRulesActive', countRules(ruleEntries.filter(entry => entry.state.active)), 'rule');

  if (settingsState !== 'read') {
    for (const id of ['figStrategy', 'figToolbar', 'figAutoGroup']) setFigure(id, unread);
    const note = settingsState === 'failed' ? 'Now: unavailable. The saved setting could not be read.' : '';
    if (toolbarStatus) toolbarStatus.textContent = note;
    if (autoGroupStatus) autoGroupStatus.textContent = note;
    return;
  }
  const strategy = Array.from(groupingStrategyInputs).find(input => input.checked)?.value;
  setFigure('figStrategy', strategy === 'site' ? 'By site' : 'By task');
  const toolbar = describeToolbar({ enabled: prefOneClickMode.checked, setupAnswered });
  const autoGroup = describeAutoGroup({ enabled: prefAutoGroup.checked, strategy });
  setFigure('figToolbar', toolbar.word);
  setFigure('figAutoGroup', autoGroup.word);
  if (toolbarStatus) toolbarStatus.textContent = `Now: ${toolbar.word}. ${toolbar.detail}`;
  if (autoGroupStatus) autoGroupStatus.textContent = `Now: ${autoGroup.word}. ${autoGroup.detail}`;
}

/** A figure that counts something; its unit is `one` with an s unless the count is one. */
function setCountFigure(id, value, one) {
  const known = Number.isFinite(value);
  setFigure(id, known ? count(value) : value === null ? 'Unavailable' : NOT_READ, `${id}Unit`,
    !known ? '' : value === 1 ? one : `${one}s`);
}

const readFailure = document.getElementById('readFailure');

/** One message for everything saved that could not be read, with Try again beside it. */
function renderReadFailure() {
  const parts = [];
  if (settingsState === 'failed') {
    parts.push('Saved settings could not be read, so this page cannot show the active engine or what is switched on. Cleanups keep using what is saved.');
  }
  if (rulesFailed) parts.push('Saved rules could not be read, so the list may be missing or out of date. No rule was deleted.');
  document.getElementById('readFailureText').textContent = parts.join(' ');
  readFailure.classList.toggle('hidden', parts.length === 0);
}

document.getElementById('btnReadAgain').addEventListener('click', async event => {
  const button = event.target;
  button.disabled = true;
  try {
    await Promise.all([settingsState === 'failed' && loadSettings(), rulesFailed && loadLearnedRules()]);
  } finally {
    button.disabled = false;
  }
});

function focusProviderDetails(provider) {
  const panel = providerPanel(provider);
  if (!panel || !document.getElementById('tab-providers')?.classList.contains('active')) return;

  requestAnimationFrame(() => {
    let target = panel;
    if (provider === 'gemini_api') target = geminiApiKey;
    if (usesKeyPanel(provider)) {
      target = PROVIDER_CATALOG[provider].keyOptional ? compatibleModel : compatibleApiKey;
    }
    // A field that is still loading cannot take focus; its panel can.
    if (target.disabled) target = panel;
    target.focus({ preventScroll: true });
    panel.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
  });
}

/**
 * The register stays open: mark the chosen engine in the band and the detail
 * head, open the Legacy disclosure when it holds that engine, and optionally
 * move focus to its settings (an engine choice, deep links from the popup).
 */
function showSelectedEngine(provider, { focusDetails = false } = {}) {
  syncProviderSelector(provider);
  if (LEGACY_PROVIDERS.includes(provider)) {
    const legacy = document.getElementById('providerLegacy');
    if (legacy) legacy.open = true;
    const change = document.getElementById('engineChange');
    if (change) change.open = true;
  }
  renderFigures();
  if (focusDetails) focusProviderDetails(provider);
}

function modelUi(provider) {
  if (provider === 'gemini_api') {
    return {
      input: geminiModel,
      options: geminiModelOptions,
      custom: geminiCustomModel,
      full: geminiModelFull,
      status: geminiModelsStatus,
      button: btnRefreshGeminiModels
    };
  }
  return {
    input: compatibleModel,
    options: compatibleModelOptions,
    custom: compatibleCustomModel,
    full: compatibleModelFull,
    status: compatibleModelsStatus,
    button: btnRefreshCompatibleModels
  };
}

function catalogSlot(provider) {
  return provider === 'gemini_api' ? 'gemini' : 'compatible';
}

function catalogProviderCurrent(provider) {
  return panelProvider === provider && (provider === 'gemini_api' || selectedCompatibleProvider === provider);
}

/**
 * The endpoint shown and used for a provider. Only Ollama keeps a saved URL
 * (checked by resolveProviderEndpoint before any request); every other engine
 * always uses its own endpoint, whatever Sync holds.
 */
function providerEndpoint(provider, saved) {
  const config = PROVIDER_CATALOG[provider];
  return provider === 'ollama' ? String(saved || '').trim() || config.baseUrl : config.baseUrl || '';
}

/** Describe remote or refused Ollama addresses without changing their settings. */
function renderEndpointNote(provider) {
  let endpoint;
  try {
    endpoint = resolveProviderEndpoint(provider, compatibleBaseUrl.value);
  } catch {
    compatibleBaseUrlNote.textContent = 'The saved address, shown under Details, is not used: Ollama needs HTTPS, or HTTP on this device, with no credentials, query or fragment. Cleanup runs locally with Offline smart mode.';
    compatibleBaseUrlNote.classList.remove('hidden');
    return;
  }
  const remote = provider === 'ollama' && !isLoopbackUrl(endpoint);
  compatibleBaseUrlNote.textContent = remote
    ? `Legacy remote Ollama sends eligible tab titles and a short site hint to ${new URL(endpoint).host} during By task cleanup in regular windows.`
    : '';
  compatibleBaseUrlNote.classList.toggle('hidden', !remote);
}

// These request snapshots stay in this page's memory. Credentials never enter
// model catalog storage, diagnostics, or UI messages.
function catalogContext(provider) {
  const config = PROVIDER_CATALOG[provider];
  return {
    provider,
    apiKey: provider === 'gemini_api'
      ? geminiApiKey.value.trim()
      : compatibleApiKey.value.trim() || (provider === 'openai' ? openaiOAuthToken.value.trim() : ''),
    baseUrl: provider === 'gemini_api' ? '' : providerEndpoint(provider, compatibleBaseUrl.value)
  };
}

function catalogContextCurrent(context) {
  if (!catalogProviderCurrent(context.provider)) return false;
  const current = catalogContext(context.provider);
  return current.apiKey === context.apiKey && current.baseUrl === context.baseUrl;
}

/** Inline outcome for Test or Save, kept apart from the model catalogue status. */
function setOutcome(element, text, warning = false) {
  // The same text again would be announced again, at every key typed.
  if (element.textContent !== text) element.textContent = text;
  element.classList.toggle('is-warning', Boolean(warning) && Boolean(text));
}

/**
 * Test and Save results describe the settings they ran with, so an edit removes
 * them. What takes the place of the Save result is whether the form has edits.
 */
function clearOutcomes(provider) {
  setOutcome(provider === 'gemini_api' ? geminiTestStatus : compatibleTestStatus, '');
  noteEdits(provider);
  renderUnsaved(provider);
}

// What storage holds for the fields of each engine's form, by storage key, once
// that form was filled; an empty text stands for nothing stored.
const storedFields = {};
// The last change that storage reported for a field. It can arrive while a form
// is still being read, and is then newer than what that read returns.
const reportedFields = {};
// Unsaved text by storage key, with the stored value it was typed over. It stays
// while the page is open, also when another engine is shown.
const fieldEdits = new Map();
// The values a Save is writing, to tell its own storage changes from others.
const writingFields = {};

function modelStorageKey(provider) {
  return provider === 'gemini_api' ? 'geminiModel' : providerSettingKey(provider, 'model');
}

/** The fields of an engine's form, by the storage key that each one fills. */
function formFields(provider) {
  if (provider === 'gemini_api') return { geminiApiKey, geminiModel };
  return {
    [apiKeyStorageKey(provider)]: compatibleApiKey,
    [modelStorageKey(provider)]: compatibleModel,
    ...(provider === 'openai' ? { openaiOAuthToken } : {})
  };
}

function formLoaded(provider) {
  return provider === 'gemini_api' ? geminiLoaded : compatibleLoaded && selectedCompatibleProvider === provider;
}

/** An empty model field stands for the engine's default model. */
function withDefault(provider, key, value) {
  return value || (key === modelStorageKey(provider) ? PROVIDER_CATALOG[provider].defaultModel || '' : '');
}

/** Note which fields of a filled form differ from what is stored. */
function noteEdits(provider) {
  if (!formLoaded(provider)) return;
  for (const [key, input] of Object.entries(formFields(provider))) {
    const value = input.value.trim();
    if (withDefault(provider, key, value) === withDefault(provider, key, storedFields[key])) fieldEdits.delete(key);
    else fieldEdits.set(key, { value, base: fieldEdits.get(key)?.base ?? storedFields[key] });
  }
}

function hasEdits(provider) {
  return Object.keys(formFields(provider)).some(key => fieldEdits.has(key));
}

/** Beside Save: whether the form has edits, and whether what they replace was changed elsewhere meanwhile. */
function renderUnsaved(provider) {
  const conflict = Object.keys(formFields(provider)).some(key => fieldEdits.has(key) && fieldEdits.get(key).base !== storedFields[key]);
  setOutcome(provider === 'gemini_api' ? geminiSaveStatus : compatibleSaveStatus,
    conflict ? 'Not saved. The saved value was changed elsewhere meanwhile; Save replaces it with yours.'
      : hasEdits(provider) ? 'Not saved.' : '', conflict);
}

/** Fill a form from storage; edits made earlier on this page go back into their fields. */
function fillForm(provider, settings) {
  for (const [key, input] of Object.entries(formFields(provider))) {
    storedFields[key] = (Object.hasOwn(reportedFields, key) ? reportedFields[key] : settings[key]) || '';
    input.value = fieldEdits.get(key)?.value ?? withDefault(provider, key, storedFields[key]);
  }
}

/** The form's values as Save stores them, and the ones among them that storage does not hold yet. */
function formValues(provider) {
  const values = {};
  const changed = {};
  for (const [key, input] of Object.entries(formFields(provider))) {
    values[key] = withDefault(provider, key, input.value.trim());
    if (values[key] !== storedFields[key]) changed[key] = values[key];
  }
  return { values, changed };
}

/** Saved: an edit that holds the written value is done, one typed meanwhile now replaces that value. */
function noteSaved(provider, written) {
  for (const [key, value] of Object.entries(written)) {
    storedFields[key] = value;
    const edit = fieldEdits.get(key);
    if (edit && withDefault(provider, key, edit.value) === value) fieldEdits.delete(key);
    else if (edit) edit.base = value;
  }
  noteEdits(provider);
}

/**
 * A stored key or model changed, on this device or through Sync. A field nobody
 * edited follows it, so a later Save cannot write the old value back; an edited
 * one keeps its text and the form says so. Models are synced and keys stay on
 * this device: an older version elsewhere can still sync a key, which is not ours.
 */
function followStoredFields(changes, areaName) {
  for (const provider of Object.keys(PROVIDER_CATALOG)) {
    if (provider !== 'gemini_api' && !usesKeyPanel(provider)) continue;
    const fields = formFields(provider);
    const reported = Object.keys(fields).filter(key => changes[key]
      && areaName === (key === modelStorageKey(provider) ? 'sync' : 'local'));
    for (const key of reported) reportedFields[key] = changes[key].newValue;
    const changed = reported.filter(key => Object.hasOwn(storedFields, key)
      && (changes[key].newValue || '') !== storedFields[key]);
    if (!changed.length) continue;
    noteEdits(provider);
    const followed = [];
    for (const key of changed) {
      storedFields[key] = changes[key].newValue || '';
      const edit = fieldEdits.get(key);
      if (edit && writingFields[key] === storedFields[key]) edit.base = storedFields[key];
      const shown = withDefault(provider, key, storedFields[key]);
      if (edit || !formLoaded(provider) || withDefault(provider, key, fields[key].value.trim()) === shown) continue;
      fields[key].value = shown;
      followed.push(key);
    }
    noteEdits(provider);
    if (!formLoaded(provider)) continue;
    if (followed.includes(modelStorageKey(provider))) {
      syncModelPicker(provider);
      renderReasoning(provider, fields[modelStorageKey(provider)].value);
    }
    if (followed.some(key => key !== modelStorageKey(provider))) invalidateModelCatalog(provider);
    if (followed.length) setOutcome(provider === 'gemini_api' ? geminiTestStatus : compatibleTestStatus, '');
    // While a Save runs, its own result follows.
    if (!(provider === 'gemini_api' ? geminiSaving : compatibleSaving)) renderUnsaved(provider);
  }
}

// A key is sent in a request header, which takes printable characters only; a
// copied key can hold an invisible space or the ellipsis of a shortened display.
const KEY_DAMAGED = 'The key contains a character that a key cannot have. Copy it again.';
const keyUsable = key => /^[\x21-\x7e]*$/.test(key);

// About what the closed model list shows of an ID in its narrowest place.
const LISTED_MODEL_FITS = 28;

/** A listed model ID that the closed list cuts off is written out beneath it; it is the tooltip of both controls. */
function syncModelReadout(provider) {
  const ui = modelUi(provider);
  const id = ui.input.value.trim();
  ui.full.textContent = id;
  ui.full.classList.toggle('hidden', ui.options.value !== id || id.length <= LISTED_MODEL_FITS);
  ui.options.title = id;
  ui.input.title = id;
}

/** Point the list at the model in the field, or at Custom model with its field open. */
function syncModelPicker(provider) {
  const ui = modelUi(provider);
  const selected = ui.input.value.trim();
  const listed = Boolean(selected) && Array.from(ui.options.children).some(option => option.value === selected);
  ui.options.value = listed ? selected : '';
  ui.custom.classList.toggle('hidden', listed);
  syncModelReadout(provider);
}

/** Keep the selector's last list visible; only a genuine connection change empties it. */
function ensureCustomEntryRoute(ui) {
  if (ui.options.children.length <= 1) ui.custom.classList.remove('hidden');
}

const renderedModelLists = new Map();

function renderModelOptions(provider, models, fetchedAt = 0) {
  if (!catalogProviderCurrent(provider)) return;
  const ui = modelUi(provider);
  // An identical list keeps its option elements; otherwise the new list is
  // built off-document and published in one step.
  const listKey = JSON.stringify(models);
  if (renderedModelLists.get(provider) !== listKey || ui.options.children.length !== models.length + 1) {
    const fragment = document.createDocumentFragment();
    const custom = document.createElement('option');
    custom.value = '';
    custom.textContent = 'Custom model…';
    fragment.append(custom);
    for (const model of models) {
      const option = document.createElement('option');
      option.value = model;
      option.textContent = model;
      option.title = model;
      fragment.append(option);
    }
    ui.options.replaceChildren(fragment);
    renderedModelLists.set(provider, listKey);
  }
  syncModelPicker(provider);
  if (!models.length) return;
  const age = fetchedAt ? ` · updated ${new Date(fetchedAt).toLocaleString('en-GB')}` : '';
  ui.status.classList.remove('is-warning');
  ui.status.textContent = `${models.length} model${models.length === 1 ? '' : 's'} from the provider${age}. Choose one or enter a custom ID; your model changes only when you save. A listed model can still fail a cleanup.`;
}

const KEYLESS_CATALOGUE = 'Add a key to load the provider’s live catalogue.';

/** Whether an engine lists its models only with a key, and the form has none. */
function catalogNeedsKey(provider) {
  const config = PROVIDER_CATALOG[provider];
  return !config.keyOptional && !config.modelListKeyOptional && !catalogContext(provider).apiKey;
}

function invalidateModelCatalog(provider) {
  if (!PROVIDER_CATALOG[provider] || !CLOUD_PROVIDER_MODES.includes(PROVIDER_CATALOG[provider].mode)) return;
  const slot = catalogSlot(provider);
  catalogRevisions[slot]++;
  connectionRevisions[slot]++;
  // Profiles listed for the old connection (key) are not the new one's.
  if (provider === 'anthropic') clearAnthropicCatalogProfiles();
  if (!catalogProviderCurrent(provider)) return;
  const ui = modelUi(provider);
  renderModelOptions(provider, []);
  ui.button.disabled = false;
  ui.button.textContent = 'Refresh models';
  ui.status.classList.remove('is-warning');
  ui.status.textContent = catalogNeedsKey(provider) ? KEYLESS_CATALOGUE : 'Catalogue needs refresh for the current connection settings.';
  setOutcome(provider === 'gemini_api' ? geminiTestStatus : compatibleTestStatus, '');
  const testButton = provider === 'gemini_api' ? btnTestGemini : btnTestCompatible;
  testButton.textContent = 'Test connection';
  testButton.disabled = provider === 'openai' && isOpenAIResponsesOnlyModel(ui.input.value.trim() || PROVIDER_CATALOG[provider].defaultModel);
}

/**
 * Store the chosen Claude model's capability profile (from the Models API
 * listing this page holds; no key in it) so the popup and the service worker
 * send the same thinking and effort fields as Test connection. A model the
 * listing never showed leaves a profile of another model alone, and removes
 * one that is stale for this model's slot.
 */
async function persistAnthropicProfile(model) {
  try {
    const profile = anthropicStoredProfile(model);
    if (profile) {
      await chrome.storage.local.set({ [ANTHROPIC_PROFILE_KEY]: profile });
      return;
    }
    const stored = (await chrome.storage.local.get(ANTHROPIC_PROFILE_KEY))[ANTHROPIC_PROFILE_KEY];
    if (stored && stored.model !== String(model).trim().toLowerCase()) await chrome.storage.local.remove(ANTHROPIC_PROFILE_KEY);
  } catch (error) {
    console.warn('[Foldnex] Could not store the model profile:', error?.message);
  }
}

async function refreshModelCatalog(provider) {
  const config = PROVIDER_CATALOG[provider];
  if (!config || !CLOUD_PROVIDER_MODES.includes(config.mode) || !catalogProviderCurrent(provider)) return false;
  if (!(provider === 'gemini_api' ? geminiLoaded : compatibleLoaded)) return false;

  const ui = modelUi(provider);
  const slot = catalogSlot(provider);
  const revision = ++catalogRevisions[slot];
  const context = catalogContext(provider);
  const isCurrent = () => catalogRevisions[slot] === revision && catalogContextCurrent(context);
  // A form without a key is an empty form, not a failed one: nothing is asked.
  // A damaged key could not be sent at all.
  const damaged = !keyUsable(context.apiKey);
  if (damaged || catalogNeedsKey(provider)) {
    ui.button.disabled = false;
    ui.button.textContent = 'Refresh models';
    ui.status.classList.toggle('is-warning', damaged);
    ui.status.textContent = damaged ? KEY_DAMAGED : KEYLESS_CATALOGUE;
    ensureCustomEntryRoute(ui);
    return false;
  }
  // Provider-only persistent caches can belong to a different account or
  // endpoint. Catalog GETs always refresh; the selected model and the last
  // list for this same connection stay in place until the answer arrives.

  ui.button.disabled = true;
  ui.button.textContent = 'Loading…';
  ui.status.classList.remove('is-warning');
  ui.status.textContent = 'Loading the live model catalogue…';
  try {
    let listedProfiles = null;
    const models = await listProviderModels(provider, { ...context, onProfiles: profiles => { listedProfiles = profiles; } });
    if (!models.length) throw new Error('The provider returned no models');
    if (!isCurrent()) return false;
    // Only a current request's capabilities become the page's profiles; the effort shown follows them.
    if (listedProfiles) {
      publishAnthropicCatalogProfiles(listedProfiles);
      renderReasoning(provider, ui.input.value.trim() || PROVIDER_CATALOG[provider].defaultModel);
    }
    renderModelOptions(provider, models, Date.now());
    if (provider === 'anthropic') {
      // The listing just showed the saved model's capabilities: keep them with the settings.
      const { anthropicModel } = await chrome.storage.sync.get('anthropicModel');
      const saved = anthropicModel || PROVIDER_CATALOG.anthropic.defaultModel;
      await persistAnthropicProfile(saved);
    }
    return true;
  } catch (error) {
    if (isCurrent()) {
      // A failed listing (access not allowed, rejected key, no answer) reads as a warning.
      ui.status.classList.add('is-warning');
      ui.status.textContent = connectionErrorMessage(error, 'Model catalogue request');
      ensureCustomEntryRoute(ui);
    }
    return false;
  } finally {
    if (isCurrent()) {
      ui.button.disabled = false;
      ui.button.textContent = 'Refresh models';
    }
  }
}

/**
 * Every cleanup and connection test sends one effort, chosen by Foldnex for the
 * model (planReasoningEffort). Nobody can choose it, so it is shown as text; a
 * preference that an earlier version stored is left as it is.
 */
function renderReasoning(provider, model) {
  const effort = planReasoningEffort(provider, model);
  const responsesOnly = provider === 'openai' && isOpenAIResponsesOnlyModel(model);
  const gemini = provider === 'gemini_api';
  if (!gemini) {
    btnSaveCompatible.disabled = responsesOnly || compatibleSaving || !compatibleLoaded;
    // A test in flight keeps its button disabled whatever the model is.
    btnTestCompatible.disabled = responsesOnly || compatibleTestRevision === connectionRevisions.compatible;
    compatibleModelNote.classList.toggle('hidden', !responsesOnly);
  }
  (gemini ? geminiReasoningEffort : compatibleReasoningEffort).textContent = responsesOnly
    ? 'Unavailable in Foldnex'
    : effort ? `${effort[0].toUpperCase()}${effort.slice(1)} · set by Foldnex` : 'Provider default';
  (gemini ? geminiReasoningHelp : compatibleReasoningHelp).textContent = responsesOnly ? ''
    : effort ? 'Foldnex chooses it for the model, to keep a cleanup fast. Cleanups and connection tests send it.'
      : 'Foldnex sends no effort for this model.';
}

geminiModel.addEventListener('input', () => {
  clearOutcomes('gemini_api');
  geminiModelOptions.value = '';
  syncModelReadout('gemini_api');
  renderReasoning('gemini_api', geminiModel.value.trim());
});
compatibleModel.addEventListener('input', () => {
  clearOutcomes(selectedCompatibleProvider);
  compatibleModelOptions.value = '';
  syncModelReadout('compatible');
  renderReasoning(selectedCompatibleProvider, compatibleModel.value.trim());
});

for (const provider of ['gemini_api', 'compatible']) {
  const ui = modelUi(provider);
  ui.options.addEventListener('change', () => {
    const id = provider === 'compatible' ? selectedCompatibleProvider : provider;
    const custom = !ui.options.value;
    ui.custom.classList.toggle('hidden', !custom);
    if (custom) ui.input.focus();
    else ui.input.value = ui.options.value;
    clearOutcomes(id);
    syncModelReadout(provider);
    renderReasoning(id, ui.input.value.trim());
  });
}

for (const [input, selected] of [
  [geminiApiKey, () => 'gemini_api'],
  [compatibleApiKey, () => selectedCompatibleProvider],
  [openaiOAuthToken, () => 'openai']
]) {
  // Retire old requests immediately, but fetch only when an edit is committed.
  input.addEventListener('input', () => {
    clearOutcomes(selected());
    invalidateModelCatalog(selected());
  });
  input.addEventListener('change', () => refreshModelCatalog(selected()));
}

/** A form whose saved values could not be read: the button beside the message reads them again. */
function showSettingsUnread(provider) {
  const ui = modelUi(provider);
  ui.button.disabled = false;
  ui.button.textContent = 'Try again';
  ui.status.classList.add('is-warning');
  ui.status.textContent = SETTINGS_UNREAD;
}

/** Gemini's form is filled by loadSettings, so it opens and closes with that read. */
function renderGeminiAvailability() {
  for (const field of [geminiApiKey, geminiModel, geminiModelOptions, btnSaveGemini, btnTestGemini]) field.disabled = !geminiLoaded;
  if (!geminiLoaded) showSettingsUnread('gemini_api');
}

async function loadCompatibleProvider(provider) {
  const config = PROVIDER_CATALOG[provider];
  if (!config || !usesKeyPanel(provider)) return;
  selectedCompatibleProvider = provider;
  const revision = ++compatibleLoadRevision;
  compatibleLoaded = false;
  invalidateModelCatalog(provider);
  // Nothing of the previous engine may stay on screen while this one loads:
  // its sections, labels, key visibility and outcomes go first.
  resetKeyVisibility(btnToggleCompatibleKey, compatibleApiKey);
  compatibleProviderTitle.textContent = `${config.name} configuration`;
  compatibleApiKeyLabel.textContent = config.keyOptional ? 'API key (optional)' : `${config.name} API key`;
  compatibleApiKey.placeholder = config.keyOptional ? 'Optional' : 'Paste provider key';
  oauthSection.classList.toggle('hidden', provider !== 'openai');
  openaiPrioritySection.classList.toggle('hidden', provider !== 'openai');
  compatibleBaseUrlNote.classList.add('hidden');
  setOutcome(compatibleSaveStatus, '');
  setOutcome(compatibleTestStatus, '');
  const loadingFields = [compatibleApiKey, compatibleModel, compatibleModelOptions, openaiOAuthToken, prefOpenaiPriority];
  loadingFields.forEach(field => { field.disabled = true; });
  btnSaveCompatible.disabled = true;
  btnTestCompatible.disabled = true;
  btnRefreshCompatibleModels.disabled = true;
  compatibleApiKey.value = '';
  openaiOAuthToken.value = '';
  compatibleBaseUrl.value = config.baseUrl || '';
  renderEndpointNote(provider);
  compatibleModel.value = config.defaultModel || '';
  renderModelOptions(provider, []);

  let syncData;
  try {
    syncData = await loadSavedSettings();
  } catch {
    if (revision !== compatibleLoadRevision || !catalogProviderCurrent(provider)) return;
    showSettingsUnread(provider);
    return;
  }

  if (revision !== compatibleLoadRevision || !catalogProviderCurrent(provider)) return;

  compatibleProviderTitle.textContent = `${config.name} configuration`;
  compatibleApiKeyLabel.textContent = config.keyOptional ? 'API key (optional)' : `${config.name} API key`;
  compatibleApiKey.placeholder = config.keyOptional ? 'Optional' : 'Paste provider key';
  fillForm(provider, syncData);
  loadingFields.forEach(field => { field.disabled = false; });
  compatibleLoaded = true;
  clearOutcomes(provider);
  renderReasoning(provider, compatibleModel.value);
  compatibleBaseUrl.value = providerEndpoint(provider, syncData[providerSettingKey(provider, 'baseUrl')]);
  renderEndpointNote(provider);
  oauthSection.classList.toggle('hidden', provider !== 'openai');
  openaiPrioritySection.classList.toggle('hidden', provider !== 'openai');
  if (provider === 'openai') {
    if (!openaiPriorityDraft && canStartOpenaiDraft && openaiDraftRequested && !hasOpenaiProfile(syncData)) {
      openaiPriorityDraft = { checked: false, touched: false };
    }
    prefOpenaiPriority.checked = openaiPriorityDraft?.checked ?? (syncData.openaiPriority !== false);
  }
  compatibleModelsStatus.textContent = 'Loading the provider’s model catalogue…';
  await refreshModelCatalog(provider);
}

/** Switch the single details area to the selected engine. */
function updateProviderPanels(provider) {
  noteEdits(panelProvider);
  invalidateModelCatalog(panelProvider);
  compatibleLoadRevision++;
  panelProvider = provider;
  resetKeyVisibility(btnToggleGeminiKey, geminiApiKey);
  resetKeyVisibility(btnToggleCompatibleKey, compatibleApiKey);
  panelGeminiDetails.classList.toggle('hidden', provider !== 'gemini_api');
  panelCompatibleDetails.classList.toggle('hidden', !usesKeyPanel(provider));
  panelOfflineDetails.classList.toggle('hidden', provider !== 'offline');
  renderOnDeviceSettings();
  if (usesKeyPanel(provider)) loadCompatibleProvider(provider);
  if (provider === 'gemini_api') {
    clearOutcomes(provider);
    if (geminiLoaded) refreshModelCatalog(provider);
    else renderGeminiAvailability();
  }
  renderEngineConfirm(provider);
}

function isCloudProvider(provider) {
  const config = PROVIDER_CATALOG[provider];
  return Boolean(config && CLOUD_PROVIDER_MODES.includes(config.mode) && !config.local);
}

function onDeviceProvider(provider) {
  return isLocalOllama({ provider, [OLLAMA_BASE_URL_KEY]: savedOllamaBaseUrl });
}

/** Ollama on this device shows its model memory setting. */
function renderOnDeviceSettings() {
  onDeviceSettings.classList.toggle('hidden', !onDeviceProvider(panelProvider));
}

function renderPendingNote() {
  renderEngineTags();
  pendingEngineNote.classList.toggle('hidden', !pendingCloudProvider);
  if (!pendingCloudProvider) return;
  const current = activeEngineName();
  const draft = PROVIDER_CATALOG[pendingCloudProvider].name;
  pendingEngineNote.textContent = `Draft, not saved: ${draft}. Foldnex keeps using ${current} until you save a key for ${draft}.`;
}

/** The engine cleanups use, for a sentence; it is not named while its setting is unread. */
function activeEngineName() {
  return engineKnown ? PROVIDER_CATALOG[resolveProvider(savedProvider)].name : 'the saved engine';
}

/** Row tags: Active for the saved engine, Draft for an unsaved Cloud setup shown in the details. */
function renderEngineTags() {
  const active = engineKnown ? resolveProvider(savedProvider) : null;
  for (const [id, element] of engineTagElements) {
    const draft = pendingCloudProvider === id && id !== active;
    element.textContent = id === active ? 'Active' : draft ? 'Draft' : '';
    element.classList.toggle('hidden', id !== active && !draft);
  }
}

/** The setupChoice that matches a deliberate engine selection, so it supersedes an earlier Cloud setup answer. */
function setupChoiceForSelection(provider) {
  if (isCloudProvider(provider)) return 'cloud';
  if (provider === 'ollama') return onDeviceProvider(provider) ? 'offline' : 'cloud';
  return 'offline';
}

/** Finish a draft: the engine becomes active once a key for it is saved. */
async function activatePendingProvider(provider) {
  await saveEngineChoice({ provider, setupChoice: setupChoiceForSelection(provider) });
  savedProvider = provider;
  engineKnown = true;
  pendingCloudProvider = null;
  pendingDirectChoice = false;
  renderPendingNote();
  renderOnDeviceSettings();
}

/**
 * Whether choosing this engine must wait for a key: a cloud engine that is not
 * active and has none saved. Saved keys that cannot be read count as none, so
 * the working engine stays.
 */
async function needsKeyFirst(provider) {
  if (!isCloudProvider(provider) || provider === savedProvider) return false;
  const keyNames = [apiKeyStorageKey(provider), ...(provider === 'openai' ? ['openaiOAuthToken'] : [])];
  try {
    const stored = await chrome.storage.local.get(keyNames);
    return !keyNames.some(name => stored[name]);
  } catch {
    return true;
  }
}

renderProviderList();

/** Make an engine the chosen one: save it (or start a draft that waits for its key) and open its settings. */
async function selectEngine(provider) {
  if (provider === 'openai' && canStartOpenaiDraft) openaiDraftRequested = true;
  // Choosing Anthropic asks for its host now, on this gesture (D48).
  const access = requestProviderHostAccess(provider);
  access.then(granted => {
    // A draft is not the engine cleanups use, so only an active one is said to run locally.
    if (!granted) showToast(savedProvider === provider ? HOST_ACCESS_DENIED : `Chrome did not allow access to ${ANTHROPIC_HOST}. Save or Test connection asks again.`, 'error');
    else if (providerHostPermission(provider)) refreshModelCatalog(provider);
  });
  if (pendingDirectChoice && provider !== pendingCloudProvider) {
    pendingCloudProvider = null;
    pendingDirectChoice = false;
  }
  const startsDraft = !pendingCloudProvider && ((provider === 'openai' && canStartOpenaiDraft) || await needsKeyFirst(provider));
  // Another engine was chosen or marked while the saved key was read.
  if (!Array.from(getProviderRadios()).some(radio => radio.checked && radio.value === provider)) return;
  if (startsDraft) {
    pendingCloudProvider = provider;
    pendingDirectChoice = true;
  }
  if (pendingCloudProvider && isCloudProvider(provider) && provider !== savedProvider) {
    // This engine is still waiting for a key: show it without switching to it.
    // The engine already in use is no draft; choosing it ends the setup below.
    pendingCloudProvider = provider;
    updateProviderPanels(provider);
    renderPendingNote();
    showSelectedEngine(provider, { focusDetails: true });
    return;
  }
  pendingCloudProvider = null;
  pendingDirectChoice = false;
  const previousProvider = savedProvider;
  const previousKnown = engineKnown;
  savedProvider = provider;
  engineKnown = true;
  renderPendingNote();
  updateProviderPanels(provider);
  let saveError = null;
  let savePromise;
  try {
    savePromise = saveEngineChoice({ provider, setupChoice: setupChoiceForSelection(provider) }).catch(error => {
      saveError = error;
    });
  } catch (error) {
    saveError = error;
    savePromise = Promise.resolve();
  }
  showSelectedEngine(provider, { focusDetails: true });
  await savePromise;
  if (!saveError) {
    showToast(`${PROVIDER_CATALOG[provider].name} selected.`);
  } else {
    // Nothing was saved: show the engine that is still active, not the unsaved choice.
    if (savedProvider === provider) {
      savedProvider = previousProvider;
      engineKnown = previousKnown;
      const previousRadio = previousKnown && document.querySelector(`input[name="providerSelect"][value="${previousProvider}"]`);
      getProviderRadios().forEach(radio => { radio.checked = radio === previousRadio; });
      updateProviderPanels(previousProvider);
      showSelectedEngine(previousProvider);
      renderPendingNote();
    }
    showToast(`Chrome could not save the selection, so ${previousKnown ? PROVIDER_CATALOG[resolveProvider(previousProvider)].name : 'the saved engine'} remains active.`, 'error');
  }
}

// Arrow keys check every radio on the way, so they only mark a row; the engine
// changes with Use this engine. A pointer choice changes it at once.
let choosingByArrow = false;
providerList.addEventListener('keydown', event => { choosingByArrow = String(event.key).startsWith('Arrow'); });
providerList.addEventListener('keyup', () => { choosingByArrow = false; });
providerList.addEventListener('pointerdown', () => { choosingByArrow = false; });

// The row marked by arrow keys that still waits for a choice (null when none).
let markedEngine = null;

/** Offer Use this engine while the marked row is not the engine whose settings are shown. */
function renderEngineConfirm(provider) {
  const waiting = provider !== panelProvider;
  markedEngine = waiting ? provider : null;
  engineConfirm.classList.toggle('hidden', !waiting);
  if (!waiting) {
    engineConfirmText.textContent = '';
    return;
  }
  const next = engineKnown && provider === resolveProvider(savedProvider) ? 'show its settings' : `continue with ${PROVIDER_CATALOG[provider].name}`;
  engineConfirmText.textContent = `Foldnex keeps using ${activeEngineName()}. Choose Use this engine to ${next}.`;
}

getProviderRadios().forEach(radio => {
  radio.addEventListener('change', async (e) => {
    if (!e.target.checked) return;
    if (choosingByArrow) renderEngineConfirm(e.target.value);
    else await selectEngine(e.target.value);
  });
  // A marked row's radio is already checked, so clicking it fires no change event.
  // Any other row is left to change, which follows its click.
  radio.addEventListener('click', async (e) => {
    if (!choosingByArrow && e.target.value === markedEngine) await selectEngine(e.target.value);
  });
});
btnUseEngine.addEventListener('click', async () => {
  const marked = Array.from(getProviderRadios()).find(radio => radio.checked);
  if (marked) await selectEngine(marked.value);
});

/**
 * Read the saved settings into the page, then each engine's status; the shared
 * loader migrates legacy synced credentials. A failed read is shown, not thrown.
 */
async function loadSettings() {
  const settled = state => {
    settingsState = state;
    // A switch whose saved value is unknown would look off, so it stays closed.
    for (const control of [prefOneClickMode, prefAutoGroup, prefCollapseGroups, prefModelUnloadAfter, ...groupingStrategyInputs]) {
      control.disabled = state === 'failed';
    }
    renderReadFailure();
  };
  let syncData;
  try {
    syncData = await loadSavedSettings();
  } catch (error) {
    console.warn('[Foldnex] Settings could not be loaded; keeping the engine chooser available.', error);
    // No engine is marked as chosen here: the saved one may be unknown, and a
    // radio that is already checked fires no change, so its row could not be chosen.
    settled('failed');
    await refreshEngineStatuses();
    return;
  }
  settled('read');

  const currentProvider = resolveProvider(syncData.provider);
  canStartOpenaiDraft = currentProvider !== 'openai' && !hasOpenaiProfile(syncData);
  savedProvider = currentProvider;
  engineKnown = true;
  savedOllamaBaseUrl = syncData[OLLAMA_BASE_URL_KEY] || '';
  prefModelUnloadAfter.value = MODEL_UNLOAD_VALUES.includes(syncData.modelUnloadAfter) ? syncData.modelUnloadAfter : '5m';

  noteEdits('gemini_api');
  fillForm('gemini_api', syncData);
  geminiLoaded = true;
  renderGeminiAvailability();
  clearOutcomes('gemini_api');
  renderReasoning('gemini_api', geminiModel.value);

  if (pendingCloudProvider) {
    // Try again while another engine waits for its key: its form and the typed key stay.
    renderPendingNote();
    renderOnDeviceSettings();
    if (panelProvider === 'gemini_api') refreshModelCatalog('gemini_api');
  } else {
    const matchingRadio = document.querySelector(`input[name="providerSelect"][value="${currentProvider}"]`);
    if (matchingRadio) matchingRadio.checked = true;
    updateProviderPanels(currentProvider);
    showSelectedEngine(currentProvider);
  }

  prefOneClickMode.checked = Boolean(syncData.oneClickIconMode);
  prefCollapseGroups.checked = Boolean(syncData.collapseGroupsOnCreation);
  prefAutoGroup.checked = Boolean(syncData.autoGroupNewTabs);
  setupAnswered = Boolean(syncData.setupChoice);
  const strategy = syncData.groupingStrategy === 'site' ? 'site' : 'task';
  const strategyInput = document.querySelector(`input[name="groupingStrategy"][value="${strategy}"]`);
  if (strategyInput) strategyInput.checked = true;

  renderFigures();
  await refreshEngineStatuses();
}

async function loadRunDiagnostics() {
  if (!diagEngine) return;
  const fields = [diagSource, diagOutcome, diagTokens, diagLatency, diagQuality, diagFallback, diagReasoning, diagReasoningTokens];
  let run;
  let clearedAt = null;
  try {
    const data = await chrome.storage.local.get(['foldnex_last_run', RUN_CLEARED_KEY]);
    run = data.foldnex_last_run;
    clearedAt = data[RUN_CLEARED_KEY];
  } catch {
    // An unreadable history is not an empty one.
    lastRunAt = null;
    runHistoryCleared = false;
    renderFigures();
    diagEngine.textContent = 'Unavailable';
    for (const field of fields) field.textContent = 'Unavailable';
    return;
  }
  lastRunAt = Number(run?.timestamp) || 0;
  runHistoryCleared = !run && clearedAt !== undefined && clearedAt !== null;
  renderFigures();
  if (!run) {
    const cleared = runHistoryCleared;
    diagEngine.textContent = cleared ? 'Cleared' : 'No run recorded';
    for (const field of fields) field.textContent = cleared ? 'Cleared' : 'None';
    return;
  }

  diagEngine.textContent = describeRunEngine(run);
  diagSource.textContent = describeRunSource(run);
  diagOutcome.textContent = describeRunOutcome(run);
  diagLatency.textContent = describeRunTime(run.latencyMs);
  const request = describeRunRequest(run);
  diagTokens.textContent = request.tokens;
  diagReasoning.textContent = request.effort;
  diagReasoningTokens.textContent = request.reasoningTokens;
  // Fixed codes and numbers become plain descriptions here. Older records may
  // hold free text (which can name groups): known shapes map to a code, the rest is withheld.
  const quality = normaliseQuality(run.qualityFlags, run.qualityValues);
  const qualityLines = quality.codes.map(code => describeQualityCode(code, quality.values[code])).filter(Boolean);
  if (quality.unrecognised > 0) qualityLines.push('Older record: details not shown');
  diagQuality.textContent = describeQualityStatus(run, qualityLines);
  diagFallback.textContent = describeRunFallback(run);
}

/** The engine that was chosen for a run, with its model where it has one. */
function describeRunEngine(run) {
  if (run.source === 'duplicates-only') return 'Not used';
  if (run.strategy === 'site') return 'None: sites are grouped on this device';
  const engine = PROVIDER_CATALOG[run.provider];
  if (!engine) return run.provider ? 'An engine Foldnex no longer offers' : 'Not recorded';
  return run.model && engine.mode !== 'local' ? `${engine.name} · ${run.model}` : engine.name;
}

/** Provider totals since they were last cleared, including requests that finish after a cleanup. */
async function loadProviderUsage() {
  const fields = [usageRequests, usageTokens, usageCache, usageProviders, usageTiers, usageReasoning, usageCoverage];
  if (!usageRequests) return;
  try {
    const summary = await readProviderUsageSummary();
    const total = value => count(Math.max(0, Number(value) || 0));
    // Attempts that reported nothing are unknown, so an all-unknown ledger shows no zero.
    const noneReported = Number(summary.calls) > 0 && (Number(summary.unknownUsageCalls) || 0) >= Number(summary.calls);
    usageRequests.textContent = total(summary.calls);
    providerUsageCalls = Math.max(0, Number(summary.calls) || 0);
    usageTokens.textContent = noneReported ? 'Not reported by the provider'
      : `${total(summary.promptTokens)} in · ${total(summary.completionTokens)} out · ${total(summary.totalTokens)} total`;
    usageCache.textContent = noneReported ? 'Not reported by the provider'
      : `${total(summary.cachedTokens)} read · ${total(summary.cacheWriteTokens)} written`;
    usageReasoning.textContent = noneReported ? 'Not reported by the provider' : total(summary.reasoningTokens);
    usageTiers.textContent = describeServiceTiers(summary.serviceTiers) || 'None recorded';
    usageProviders.textContent = Object.entries(summary.byProvider || {})
      .filter(([, usage]) => Number(usage.calls) > 0)
      .map(([provider, usage]) => `${PROVIDER_CATALOG[provider]?.name || 'Other provider'}: ${total(usage.calls)}`)
      .join(' · ') || 'No requests recorded';
    const unknown = Number(summary.unknownUsageCalls) || 0;
    usageCoverage.textContent = unknown > 0
      ? `${total(unknown)} request${unknown === 1 ? '' : 's'} without token usage`
      : summary.calls > 0 ? 'Token usage reported for all requests' : 'No requests recorded';
  } catch {
    fields.forEach(field => { field.textContent = 'Unavailable'; });
    providerUsageCalls = null;
  }
  renderFigures();
}

btnClearDiagnostics.addEventListener('click', async () => {
  if (!confirm('Clear the record of the last cleanup?')) return;
  // Only run records, with the list that earlier versions kept: rules, memory
  // and provider totals live under other keys.
  await chrome.storage.local.remove(['foldnex_last_run', 'foldnex_run_history_v1']);
  await chrome.storage.local.set({ [RUN_CLEARED_KEY]: Date.now() });
  await loadRunDiagnostics();
  showToast('Last run cleared.');
});

btnClearProviderUsage.addEventListener('click', async () => {
  if (!confirm('Clear recorded provider request usage?')) return;
  await clearProviderUsage();
  await loadProviderUsage();
  showToast('Provider request usage cleared.');
});

/**
 * Toggle password field visibility
 */
function setupPasswordToggle(btn, input) {
  btn.addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    const isHidden = input.type === 'password';
    const icon = btn.querySelector('.material-symbols-rounded');
    if (icon) icon.textContent = isHidden ? 'visibility' : 'visibility_off';
    btn.setAttribute('aria-label', `${isHidden ? 'Show' : 'Hide'} API key`);
    btn.title = `${isHidden ? 'Show' : 'Hide'} API key`;
  });
}
/** A key field always starts masked, with the matching button state. */
function resetKeyVisibility(btn, input) {
  input.type = 'password';
  const icon = btn.querySelector('.material-symbols-rounded');
  if (icon) icon.textContent = 'visibility';
  btn.setAttribute('aria-label', 'Show API key');
  btn.title = 'Show API key';
}
setupPasswordToggle(btnToggleGeminiKey, geminiApiKey);
setupPasswordToggle(btnToggleCompatibleKey, compatibleApiKey);

btnRefreshGeminiModels.addEventListener('click', async () => {
  if (geminiLoaded) {
    refreshModelCatalog('gemini_api');
    return;
  }
  btnRefreshGeminiModels.disabled = true;
  await loadSettings();
  if (!geminiLoaded) renderGeminiAvailability();
});

btnRefreshCompatibleModels.addEventListener('click', () => {
  if (compatibleLoaded) refreshModelCatalog(selectedCompatibleProvider);
  else loadCompatibleProvider(selectedCompatibleProvider);
});

/**
 * Keep provider errors actionable without displaying provider response
 * bodies, which can echo request content.
 */
function connectionErrorMessage(error, operation = 'Grouping test') {
  if (error?.code === 'permission') return `Allow access to ${ANTHROPIC_HOST} first: Save or Test connection asks Chrome.`;
  if (error?.code === 'refusal') return 'The model declined the request. Try again or choose another model.';
  if (error?.code === 'max_tokens') return 'The answer was cut off at its output limit. Try again or choose another model.';
  const message = String(error?.message || '');
  if (/Enter.*API key/i.test(message)) return 'Enter an API key to load provider models.';
  if (/HTTP 401|API key is not configured/i.test(message)) return 'API key missing or rejected. Check the key.';
  if (/HTTP 429|quota/i.test(message)) return 'Provider quota or rate limit reached.';
  if (/HTTP 403/i.test(message)) return 'This account cannot access the selected model.';
  if (/HTTP 404/i.test(message)) return 'Model or endpoint not found. Check the model name and address.';
  if (/timed out|abort/i.test(message)) return 'Provider timed out. Try again later.';
  const status = message.match(/HTTP (\d{3})/i)?.[1];
  return status ? `Provider returned HTTP ${status}.` : `${operation} failed. Check the model and provider status.`;
}

const CONNECTION_TEST_TABS = [
  { id: 1, title: 'Project plan', url: 'https://example.com/planning' },
  { id: 2, title: 'Project notes', url: 'https://example.com/notes' }
];

/**
 * One plan request for the two synthetic tabs, as a cleanup sends; it passes
 * when the cleanup's own validator keeps at least one of the model's folders.
 */
async function runConnectionTest(settings) {
  const { json } = await planWindowWithCloud(CONNECTION_TEST_TABS, 2, settings);
  if (enforcePlan(json, CONNECTION_TEST_TABS).folders === 0) throw new Error('The provider returned no usable folders');
}

/**
 * Save Gemini Settings securely to storage.local
 */
btnSaveGemini.addEventListener('click', async () => {
  if (geminiSaving || !geminiLoaded) return;
  // Only what differs from storage is written, so a value changed elsewhere stays.
  const { values, changed } = formValues('gemini_api');
  const key = values.geminiApiKey;
  if (!keyUsable(key)) {
    setOutcome(geminiSaveStatus, KEY_DAMAGED, true);
    showToast(KEY_DAMAGED, 'error');
    return;
  }

  geminiSaving = true;
  btnSaveGemini.disabled = true;
  btnSaveGemini.textContent = 'Saving…';
  setOutcome(geminiSaveStatus, '');
  Object.assign(writingFields, changed);
  try {
    const { geminiApiKey: newKey, ...preferences } = changed;
    if (newKey !== undefined) await saveProviderSecrets({ geminiApiKey: newKey });
    if (Object.keys(preferences).length) await chrome.storage.sync.set(preferences);
    noteSaved('gemini_api', changed);

    if (pendingCloudProvider === 'gemini_api' && key) {
      await activatePendingProvider('gemini_api');
      showToast('Google Gemini saved and selected.');
      setOutcome(geminiSaveStatus, 'Saved. Google Gemini is now the active engine.');
    } else {
      showToast('Gemini settings saved successfully!');
      setOutcome(geminiSaveStatus, 'Saved.');
    }
    // An edit made while saving is not part of what was stored.
    if (hasEdits('gemini_api')) {
      setOutcome(geminiSaveStatus, 'Settings changed. Save again.');
    }
  } catch {
    setOutcome(geminiSaveStatus, 'Could not save. Try again.', true);
    showToast('Could not save Gemini settings. Try again.', 'error');
    return;
  } finally {
    for (const name of Object.keys(changed)) delete writingFields[name];
    geminiSaving = false;
    btnSaveGemini.disabled = false;
    btnSaveGemini.textContent = 'Save Gemini settings';
  }
  await refreshModelCatalog('gemini_api');
});

/**
 * Test the actual grouping request with two synthetic tabs.
 */
btnTestGemini.addEventListener('click', async () => {
  const key = geminiApiKey.value.trim();
  if (!key) {
    setOutcome(geminiTestStatus, 'Enter a Gemini API key first.', true);
    showToast('Please enter a Gemini API key first.', 'error');
    return;
  }
  if (!keyUsable(key)) {
    setOutcome(geminiTestStatus, KEY_DAMAGED, true);
    showToast(KEY_DAMAGED, 'error');
    return;
  }
  const selectedModel = geminiModel.value.trim() || PROVIDER_CATALOG.gemini_api.defaultModel;
  const context = catalogContext('gemini_api');
  const revision = ++connectionRevisions.gemini;
  const isCurrent = () => revision === connectionRevisions.gemini && catalogContextCurrent(context)
    && (geminiModel.value.trim() || PROVIDER_CATALOG.gemini_api.defaultModel) === selectedModel;

  btnTestGemini.textContent = 'Testing…';
  btnTestGemini.disabled = true;
  setOutcome(geminiTestStatus, 'Testing with two synthetic tabs…');

  try {
    await runConnectionTest({
      provider: 'gemini_api',
      geminiApiKey: key,
      geminiModel: selectedModel
    });
    if (!isCurrent()) return;
    showToast('Gemini grouping test passed.', 'success');
    setOutcome(geminiTestStatus, `Test passed: ${selectedModel} grouped two synthetic tabs.`);
    await refreshModelCatalog('gemini_api');
  } catch (e) {
    if (isCurrent()) {
      showToast(connectionErrorMessage(e), 'error');
      setOutcome(geminiTestStatus, `Test failed. ${connectionErrorMessage(e)}`, true);
    }
  } finally {
    if (revision === connectionRevisions.gemini && catalogProviderCurrent('gemini_api')) {
      btnTestGemini.textContent = 'Test connection';
      btnTestGemini.disabled = false;
      if (!isCurrent()) setOutcome(geminiTestStatus, 'Settings changed. Test again.');
    }
  }
});

/** Save the selected compatible provider without syncing its secret. */
btnSaveCompatible.addEventListener('click', async () => {
  if (compatibleSaving || !compatibleLoaded) return;
  const provider = selectedCompatibleProvider;
  const config = PROVIDER_CATALOG[provider];
  const apiKeyName = providerSettingKey(provider, 'apiKey');
  const modelName = modelStorageKey(provider);
  const baseUrlName = providerSettingKey(provider, 'baseUrl');
  const model = compatibleModel.value.trim() || config.defaultModel;
  if (provider === 'openai' && isOpenAIResponsesOnlyModel(model)) {
    setOutcome(compatibleSaveStatus, 'Choose an OpenAI Chat Completions model.', true);
    showToast('Choose an OpenAI Chat Completions model.', 'error');
    return;
  }
  // Freeze the entire selected provider's draft before storage yields; a
  // provider switch must never pair this key with another provider's URL.
  // Only what differs from storage is written, so a value changed elsewhere stays.
  const { values, changed } = formValues(provider);
  if (!keyUsable(values[apiKeyName]) || !keyUsable(values.openaiOAuthToken || '')) {
    setOutcome(compatibleSaveStatus, KEY_DAMAGED, true);
    showToast(KEY_DAMAGED, 'error');
    return;
  }
  const { [modelName]: newModel, ...secrets } = changed;
  const preferences = {
    ...(newModel === undefined ? {} : { [modelName]: newModel }),
    ...(provider === 'ollama' && !savedOllamaBaseUrl ? { [baseUrlName]: providerEndpoint(provider, compatibleBaseUrl.value) } : {})
  };
  const hasAuth = Boolean(values[apiKeyName] || values.openaiOAuthToken);
  if (provider === 'openai' && pendingCloudProvider === 'openai' && !hasAuth) {
    setOutcome(compatibleSaveStatus, 'Enter an OpenAI API key or bearer token, then save.', true);
    showToast('Enter an OpenAI API key or bearer token, then save.', 'error');
    return;
  }
  compatibleSaving = true;
  savingPriority = prefOpenaiPriority.checked;
  prefOpenaiPriority.disabled = true;
  btnSaveCompatible.disabled = true;
  btnSaveCompatible.textContent = 'Saving…';
  setOutcome(compatibleSaveStatus, '');
  Object.assign(writingFields, changed);
  try {
  // Saving Anthropic with a key asks for its host on this click (D48), after the
  // checks above and before any await so the gesture still counts. The save
  // goes on either way.
  const access = hasAuth ? requestProviderHostAccess(provider) : Promise.resolve(true);
  const priorityDraft = provider === 'openai' ? openaiPriorityDraft : null;
  const priorityChoice = priorityDraft?.checked;
  const priorityTouched = priorityDraft?.touched;
  if (priorityDraft && hasAuth) {
    try {
      // All provenance reads precede writes. Chrome Sync has no conditional
      // cross-device write, so the final read is the closest available check.
      const currentSettings = await loadSavedSettings();
      const latest = await chrome.storage.sync.get(['provider', 'openaiPriority', 'openaiModel', 'openaiReasoningEffort']);
      const stillNew = latest.provider !== 'openai' && currentSettings.provider !== 'openai' &&
        !Object.hasOwn(latest, 'openaiPriority') &&
        !Object.hasOwn(latest, 'openaiModel') &&
        !Object.hasOwn(latest, 'openaiReasoningEffort') &&
        !hasOpenaiProfile(currentSettings);
      const confirmedPriority = priorityTouched ? priorityChoice
        : Object.hasOwn(latest, 'openaiPriority') ? latest.openaiPriority !== false
          : stillNew ? false : true;

      // Store the confirmed tier before making credentials available to any
      // other extension surface. A partial credential write then remains safe.
      await chrome.storage.sync.set({ ...preferences, openaiPriority: confirmedPriority });
      if (selectedCompatibleProvider === 'openai' && openaiPriorityDraft === priorityDraft) {
        prefOpenaiPriority.checked = confirmedPriority;
      }
      await saveProviderSecrets(secrets);
    } catch {
      showToast('Could not save OpenAI setup. Try again.', 'error');
      if (selectedCompatibleProvider === provider) setOutcome(compatibleSaveStatus, 'Could not save. Try again.', true);
      return;
    }
  } else {
    await saveProviderSecrets(secrets);
    if (Object.keys(preferences).length) await chrome.storage.sync.set(preferences);
  }
  noteSaved(provider, changed);
  if (priorityDraft && openaiPriorityDraft === priorityDraft) {
    openaiPriorityDraft = null;
    canStartOpenaiDraft = false;
  }
  // A fixed provider's endpoint is never stored; a stale synced override goes.
  if (provider !== 'ollama') await chrome.storage.sync.remove(baseUrlName);
  if (provider === 'anthropic') await persistAnthropicProfile(model);
  const granted = await access;
  let saveOutcome;
  if (pendingCloudProvider === provider && hasAuth) {
    await activatePendingProvider(provider);
    showToast(granted ? `${config.name} saved and selected.` : HOST_ACCESS_DENIED, granted ? 'success' : 'error');
    saveOutcome = granted ? [`Saved. ${config.name} is now the active engine.`, false] : [`Saved, but ${HOST_ACCESS_DENIED}`, true];
  } else {
    showToast(granted ? `${config.name} settings saved.` : HOST_ACCESS_DENIED, granted ? 'success' : 'error');
    saveOutcome = granted ? ['Saved.', false] : [`Saved, but ${HOST_ACCESS_DENIED}`, true];
  }
  // An edit made while saving is not part of what was stored.
  if (hasEdits(provider)) {
    saveOutcome = ['Settings changed. Save again.', false];
  }
  if (selectedCompatibleProvider === provider) setOutcome(compatibleSaveStatus, ...saveOutcome);
  } catch (error) {
    if (selectedCompatibleProvider === provider) setOutcome(compatibleSaveStatus, 'Could not save. Try again.', true);
    throw error;
  } finally {
    for (const name of Object.keys(changed)) delete writingFields[name];
    compatibleSaving = false;
    savingPriority = null;
    btnSaveCompatible.textContent = 'Save provider';
    // Another engine may be shown by now. While its fields still load, its own load enables them.
    if (compatibleLoaded) {
      prefOpenaiPriority.disabled = false;
      renderReasoning(selectedCompatibleProvider, compatibleModel.value);
    }
  }
  await refreshModelCatalog(provider);
});

/** Test the actual grouping request with two synthetic tabs. */
btnTestCompatible.addEventListener('click', async () => {
  const provider = selectedCompatibleProvider;
  const config = PROVIDER_CATALOG[provider];
  const selectedModel = compatibleModel.value.trim() || config.defaultModel;
  if (provider === 'openai' && isOpenAIResponsesOnlyModel(selectedModel)) {
    setOutcome(compatibleTestStatus, 'Choose an OpenAI Chat Completions model.', true);
    showToast('Choose an OpenAI Chat Completions model.', 'error');
    return;
  }
  const keyOrToken = compatibleApiKey.value.trim()
    || (provider === 'openai' ? openaiOAuthToken.value.trim() : '');
  if (!keyOrToken && !config.keyOptional) {
    setOutcome(compatibleTestStatus, `Enter a ${config.name} API key first.`, true);
    showToast(`Enter a ${config.name} API key first.`, 'error');
    return;
  }
  if (!keyUsable(keyOrToken)) {
    setOutcome(compatibleTestStatus, KEY_DAMAGED, true);
    showToast(KEY_DAMAGED, 'error');
    return;
  }
  // A test of Anthropic asks for its host on this click (D48): after the checks,
  // before any await, so it still runs inside the user's gesture.
  const access = requestProviderHostAccess(provider);
  const context = catalogContext(provider);
  const priority = prefOpenaiPriority.checked;
  const revision = ++connectionRevisions.compatible;
  const isCurrent = () => revision === connectionRevisions.compatible && catalogContextCurrent(context)
    && (compatibleModel.value.trim() || config.defaultModel) === selectedModel
    && (provider !== 'openai' || prefOpenaiPriority.checked === priority);

  btnTestCompatible.textContent = 'Testing…';
  btnTestCompatible.disabled = true;
  compatibleTestRevision = revision;
  setOutcome(compatibleTestStatus, 'Testing with two synthetic tabs…');

  try {
    if (!(await access)) {
      if (isCurrent()) {
        showToast(HOST_ACCESS_DENIED, 'error');
        setOutcome(compatibleTestStatus, `Test not run. ${HOST_ACCESS_DENIED}`, true);
      }
      return;
    }
    const base = providerEndpoint(provider, compatibleBaseUrl.value);
    await runConnectionTest({
      provider,
      [providerSettingKey(provider, 'apiKey')]: keyOrToken,
      [providerSettingKey(provider, 'model')]: selectedModel,
      [providerSettingKey(provider, 'baseUrl')]: base,
      ...(provider === 'openai' ? { openaiPriority: priority } : {})
    });
    if (!isCurrent()) return;
    showToast(`${config.name} grouping test passed.`, 'success');
    setOutcome(compatibleTestStatus, `Test passed: ${selectedModel} grouped two synthetic tabs.`);
    await refreshModelCatalog(provider);
  } catch (e) {
    if (isCurrent()) {
      showToast(connectionErrorMessage(e), 'error');
      setOutcome(compatibleTestStatus, `Test failed. ${connectionErrorMessage(e)}`, true);
    }
  } finally {
    if (compatibleTestRevision === revision) compatibleTestRevision = null;
    if (revision === connectionRevisions.compatible && catalogProviderCurrent(provider)) {
      btnTestCompatible.textContent = 'Test connection';
      btnTestCompatible.disabled = provider === 'openai'
        && isOpenAIResponsesOnlyModel(compatibleModel.value.trim() || config.defaultModel);
      if (!isCurrent()) setOutcome(compatibleTestStatus, 'Settings changed. Test again.');
    }
  }
});

/**
 * Load and Render Learned Rules
 */
let rulesLoading = null;
let rulesRereadWanted = false;
let loadedRulesSignature = null;
/** Built rows by the entry's row key; a row is rebuilt only when what it shows changes. */
const ruleRows = new Map();

/**
 * The pattern of a stored rule as applyRules compares it, so the form and an
 * import find the same rule. A record without a usable pattern keeps its own text.
 */
function ruleKey(rule) {
  const pattern = typeof rule?.pattern === 'string' ? rule.pattern : '';
  const lower = pattern.toLowerCase();
  if (/^(?:https?:\/\/|www\.)/.test(lower)) return lower;
  return LearningCache.normaliseRule({ pattern, category: 'x' }).rule?.pattern ?? lower;
}

/**
 * The stored record that an edit began with, or the one with its exact pattern
 * when it was changed elsewhere. Another spelling of the pattern is another record.
 */
function findRecord(stored, record) {
  return stored.find(rule => LearningCache.sameRules([rule], [record]))
    ?? stored.find(rule => rule?.pattern === record.pattern);
}

/**
 * Reads are serial and coalesced: a write and its storage notification, or
 * several notifications, share one follow-up read. The caller's promise settles
 * only after a read that began after its request, so it never sees older data.
 */
function loadLearnedRules() {
  if (rulesLoading) {
    rulesRereadWanted = true;
    return rulesLoading;
  }
  rulesLoading = (async () => {
    try {
      do {
        rulesRereadWanted = false;
        await readLearnedRules();
      } while (rulesRereadWanted);
    } finally {
      rulesLoading = null;
    }
  })();
  return rulesLoading;
}

async function readLearnedRules() {
  let rules;
  try {
    rules = await LearningCache.getStoredRules();
  } catch (error) {
    console.warn('[Foldnex] Rules could not be read.', error);
    rulesFailed = true;
    renderReadFailure();
    renderFigures();
    return;
  }
  const recovered = rulesFailed;
  rulesFailed = false;
  if (recovered) renderReadFailure();
  const states = LearningCache.describeRules(rules);
  // Nothing changed (for instance the notification for our own write): no DOM work.
  const signature = JSON.stringify([rules, states]);
  if (rulesLoaded && signature === loadedRulesSignature) {
    if (recovered) renderFigures();
    return;
  }
  loadedRulesSignature = signature;
  const repeats = new Map();
  ruleEntries = rules.map((rule, i) => {
    const key = ruleKey(rule);
    const earlier = repeats.get(key) || 0;
    repeats.set(key, earlier + 1);
    return {
      rule, key, state: states[i],
      // Records can share a key, for instance two without a pattern; their rows cannot.
      row: `${key} ${earlier}`,
      pattern: typeof rule?.pattern === 'string' ? rule.pattern : '',
      category: typeof rule?.category === 'string' ? rule.category : ''
    };
  });
  const rows = new Set(ruleEntries.map(entry => entry.row));
  for (const row of ruleRows.keys()) if (!rows.has(row)) ruleRows.delete(row);
  rulesLoaded = true;
  if (editingRule && !ruleSaving && !findRecord(rules, editingRule)) showEditedRuleGone();
  filterRules();
  renderFigures();
}

/** One short line for a row: why it is inactive, or how it overlaps another rule. */
function ruleStateDetail(state) {
  if (!state.active) return state.detail || '';
  if (state.shadowedBy) return `Overlaps “${state.shadowedBy}”, which wins where both match.`;
  if (state.overlaps?.length) {
    return `Overlaps ${plural(state.overlaps.length, 'other rule')}; the more exact one wins where both match.`;
  }
  return '';
}

/**
 * Safe DOM rendering of rules table (Zero innerHTML, eliminates DOM XSS)
 */
function buildRuleRow({ rule, state, row, pattern, category }) {
  const tr = document.createElement('tr');

  // Pattern (safe code element)
  const tdPattern = document.createElement('td');
  tdPattern.className = 'rule-pattern';
  tdPattern.setAttribute('data-label', 'Pattern');
  const codeElem = document.createElement('code');
  codeElem.textContent = pattern || '(no pattern)';
  tdPattern.appendChild(codeElem);

  // Group: Chrome's colour as a square, then the name
  const tdCategory = document.createElement('td');
  tdCategory.setAttribute('data-label', 'Group');
  const group = document.createElement('span');
  group.className = 'rule-group';
  const colorMark = document.createElement('span');
  colorMark.className = 'gmark';
  colorMark.style.backgroundColor = getChromeColorHex(rule?.color);
  colorMark.setAttribute('aria-hidden', 'true');
  const groupName = document.createElement('span');
  groupName.textContent = category || '(no name)';
  const colorName = document.createElement('span');
  colorName.className = 'visually-hidden';
  colorName.textContent = `, ${rule?.color || 'blue'}`;
  group.append(colorMark, groupName, colorName);
  tdCategory.appendChild(group);

  // Status: what the matcher will actually do with this record
  const tdStatus = document.createElement('td');
  tdStatus.className = 'rule-status';
  tdStatus.setAttribute('data-label', 'Status');
  tdStatus.dataset.state = state.active ? 'active' : 'inactive';
  const word = document.createElement('span');
  word.textContent = state.active ? 'Active' : 'Inactive';
  tdStatus.appendChild(word);
  const detail = ruleStateDetail(state);
  if (detail) {
    const note = document.createElement('small');
    note.textContent = detail;
    tdStatus.appendChild(note);
  }

  // Actions: one delegated handler on the table body finds the rule by its key.
  const tdAction = document.createElement('td');
  tdAction.className = 'num rule-action';
  for (const [action, label] of [['edit', 'Edit'], ['remove', 'Remove']]) {
    // A record that is no rule has nothing to edit.
    if (action === 'edit' && state.code === 'invalid') continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lnk lnk-quiet rule-act';
    button.textContent = label;
    button.setAttribute('aria-label', `${label} rule for ${pattern || 'a record without a pattern'}`);
    button.dataset.action = action;
    button.dataset.key = row;
    tdAction.appendChild(button);
  }

  tr.append(tdPattern, tdCategory, tdStatus, tdAction);
  return tr;
}

/** Safe DOM rendering of the rules table (no innerHTML, so no DOM XSS). Unchanged rows are kept. */
function renderRules(entries) {
  noRulesMsg.classList.toggle('hidden', ruleEntries.length !== 0);
  noRuleMatches.classList.toggle('hidden', ruleEntries.length === 0 || entries.length !== 0);
  document.getElementById('rulesTable')?.classList.toggle('hidden', entries.length === 0);

  const wanted = entries.map(entry => {
    const signature = JSON.stringify([entry.pattern, entry.category, entry.rule?.color, entry.state.code, ruleStateDetail(entry.state)]);
    let built = ruleRows.get(entry.row);
    if (!built || built.signature !== signature) {
      built = { signature, tr: buildRuleRow(entry) };
      ruleRows.set(entry.row, built);
    }
    return built.tr;
  });
  // Put the wanted rows in order, moving or inserting only where they differ.
  wanted.forEach((tr, i) => {
    const current = rulesTableBody.children[i];
    if (current !== tr) rulesTableBody.insertBefore(tr, current || null);
  });
  while (rulesTableBody.children.length > wanted.length) {
    rulesTableBody.removeChild(rulesTableBody.children[wanted.length]);
  }
}

rulesTableBody.addEventListener('click', async event => {
  const button = event.target?.closest?.('button.rule-act');
  if (!button) return;
  const entry = ruleEntries.find(item => item.row === button.dataset.key);
  if (!entry) return;
  if (button.dataset.action === 'edit') startRuleEdit(entry.rule);
  else await removeRule(entry);
});

/** Remove one stored record. The notice keeps what the removal wrote, so Undo puts the record itself back. */
async function removeRule(entry) {
  clearRulesNotice();
  if (editingRule && findRecord(ruleEntries.map(item => item.rule), editingRule) === entry.rule) resetRuleForm();
  let undo = null;
  try {
    undo = await LearningCache.deleteRule(entry.rule);
  } catch {
    showRulesNotice('Chrome could not remove this rule. Try again.', 'error');
    return;
  }
  await loadLearnedRules();
  if (undo) showRulesNotice(`Removed ${entry.pattern || 'a record without a pattern'}${entry.category ? ` (${entry.category})` : ''}.`, 'success', { undo });
  else showRulesNotice('This rule was changed or removed elsewhere, so nothing was removed. The list is up to date now.', 'warning');
}

btnUndoRules.addEventListener('click', async () => {
  const undo = rulesUndo;
  if (!undo) return;
  clearRulesNotice();
  let restored = false;
  try {
    restored = await LearningCache.restoreRules(undo);
  } catch { /* Reported below as not undone. */ }
  await loadLearnedRules();
  showRulesNotice(restored ? 'Undone. The rules are as they were before.'
    : 'Not undone: the rules changed since then, or Chrome refused to save.', restored ? 'success' : 'warning');
  document.getElementById('btnDismissRulesNotice')?.focus();
});

/** A Chrome tab group colour as the theme's token (tokens.css), so badges follow light and dark. */
function getChromeColorHex(color) {
  const known = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  return `var(--group-${known.includes(color) ? color : 'blue'})`;
}

// Search / Filter rules
function filterRules() {
  const query = searchRulesInput.value.toLowerCase();
  renderRules(ruleEntries.filter(entry =>
    entry.pattern.toLowerCase().includes(query) || entry.category.toLowerCase().includes(query)
  ));
}

searchRulesInput.addEventListener('input', filterRules);

const newRuleColorMark = document.getElementById('newRuleColorMark');
function renderNewRuleColor() {
  if (newRuleColorMark) newRuleColorMark.style.backgroundColor = getChromeColorHex(newRuleColor.value);
}
newRuleColor.addEventListener('change', () => { colourChosen = true; hideReplacePrompt(); renderNewRuleColor(); });
renderNewRuleColor();
document.getElementById('btnDismissRulesNotice')?.addEventListener('click', clearRulesNotice);
btnClearRulesSearch.addEventListener('click', () => {
  searchRulesInput.value = '';
  filterRules();
  searchRulesInput.focus();
});

/**
 * Add or edit a rule. One form serves both: Edit pre-fills it, Save changes
 * replaces that record, Cancel leaves every rule and the filter alone.
 */
const addRuleTitle = document.getElementById('addRuleTitle');
const btnCancelRuleEdit = document.getElementById('btnCancelRuleEdit');
const ruleReplace = document.getElementById('ruleReplace');
const ruleReplaceText = document.getElementById('ruleReplaceText');
const newRulePatternStatus = document.getElementById('newRulePatternStatus');
const newRuleCategoryStatus = document.getElementById('newRuleCategoryStatus');
const addRuleStatus = document.getElementById('addRuleStatus');
const MAX_CATEGORY = LearningCache.MAX_RULE_CATEGORY_LENGTH ?? 40;
/** The stored rule as it was when its edit began, or null when the form adds a rule. */
let editingRule = null;
let ruleSaving = false;
// Until the person chooses a colour, the form shows the one the named group already has.
let colourChosen = false;
const ruleScopeInputs = document.querySelectorAll('input[name="ruleScope"]');
const coversBelow = () => Array.from(ruleScopeInputs).some(input => input.checked && input.value === 'below');
const setRuleScope = below => ruleScopeInputs.forEach(input => { input.checked = (input.value === 'below') === below; });
const SITE_AND_BELOW = /^(https?:\/\/)?\*\./i;

/** The pattern of the form: "*." in front of the host stands for the site and everything below it. */
function typedPattern() {
  const typed = newRulePattern.value.trim();
  if (!typed || !coversBelow() || SITE_AND_BELOW.test(typed)) return typed;
  return `*.${typed.replace(/^https?:\/\//i, '').replace(/^www\./i, '')}`;
}

function hideReplacePrompt() {
  ruleReplace?.classList.add('hidden');
  if (ruleReplaceText) ruleReplaceText.textContent = '';
}

/** Show, before saving, whether the pattern can match and whether the name will be shortened. */
function renderRuleFormHints() {
  const typed = typedPattern();
  if (!typed) {
    newRulePatternStatus.textContent = '';
  } else {
    const checked = LearningCache.normaliseRule({ pattern: typed, category: 'x', color: 'blue' });
    if (!checked.rule) newRulePatternStatus.textContent = checked.error;
    else {
      const assessed = LearningCache.assessPattern(checked.rule.pattern);
      // Nothing is stored yet, so the text names the button that saves it.
      const preview = editingRule && checked.rule.pattern === ruleKey(editingRule) ? ''
        : `Will be saved as “${checked.rule.pattern}” when you choose ${editingRule ? 'Save changes' : 'Add rule'}. `;
      newRulePatternStatus.textContent = assessed.ok ? `${preview}Foldnex can match this pattern.` : assessed.message;
    }
  }
  const name = newRuleCategory.value.trim();
  newRuleCategoryStatus.textContent = name.length > MAX_CATEGORY
    ? `${name.length} characters. Only the first ${MAX_CATEGORY} are kept: “${name.slice(0, MAX_CATEGORY).trim()}”.` : '';
}

/** The form adds a rule from now on; what is typed in it stays. */
function showAddMode() {
  editingRule = null;
  addRuleTitle.textContent = 'Add a rule';
  btnAddRule.textContent = 'Add rule';
  btnCancelRuleEdit.classList.add('hidden');
  hideReplacePrompt();
  renderRuleFormHints();
}

function resetRuleForm() {
  newRulePattern.value = '';
  newRuleCategory.value = '';
  newRuleColor.value = 'blue';
  colourChosen = false;
  setRuleScope(false);
  renderNewRuleColor();
  if (addRuleStatus) setOutcome(addRuleStatus, '');
  showAddMode();
}

function showEditedRuleGone() {
  showAddMode();
  if (addRuleStatus) setOutcome(addRuleStatus, 'The rule you were editing was removed or got another pattern elsewhere. What you typed is kept: Add rule saves it as a new rule.', true);
}

function startRuleEdit(rule) {
  clearRulesNotice();
  hideReplacePrompt();
  if (addRuleStatus) setOutcome(addRuleStatus, '');
  editingRule = rule;
  newRulePattern.value = rule.pattern.replace(SITE_AND_BELOW, '');
  setRuleScope(SITE_AND_BELOW.test(rule.pattern));
  newRuleCategory.value = rule.category;
  // What a save without a choice of colour keeps: older rules of one group can differ.
  newRuleColor.value = LearningCache.groupColour(ruleEntries.map(entry => entry.rule), rule.category) || rule.color || 'blue';
  colourChosen = false;
  renderNewRuleColor();
  addRuleTitle.textContent = 'Edit a rule';
  btnAddRule.textContent = 'Save changes';
  btnCancelRuleEdit.classList.remove('hidden');
  renderRuleFormHints();
  newRulePattern.focus();
  newRulePattern.scrollIntoView?.({ block: 'center' });
}

async function saveRuleForm(confirmedReplace = false) {
  // Enter can be pressed again while the first save is still running.
  if (ruleSaving) return;
  ruleSaving = true;
  try {
    await saveRule(confirmedReplace);
  } catch {
    if (addRuleStatus) setOutcome(addRuleStatus, 'Rule not saved: Chrome could not store it. Try again.', true);
  } finally {
    ruleSaving = false;
  }
}

async function saveRule(confirmedReplace) {
  const rawPattern = typedPattern();
  const rawCategory = newRuleCategory.value.trim();
  const formColour = newRuleColor.value;
  const keepsColour = !colourChosen;
  const editing = editingRule;

  clearRulesNotice();
  hideReplacePrompt();
  if (addRuleStatus) setOutcome(addRuleStatus, '');
  const checked = rawPattern && rawCategory
    ? LearningCache.normaliseRule({ pattern: rawPattern, category: rawCategory, color: formColour })
    : { error: 'Please enter both a URL pattern and a group name.' };
  if (!checked.rule) {
    if (addRuleStatus) setOutcome(addRuleStatus, checked.error, true);
    showToast(checked.error, 'error');
    return;
  }
  const { pattern, category } = checked.rule;
  const assessed = LearningCache.assessPattern(pattern);
  if (!assessed.ok) {
    if (addRuleStatus) setOutcome(addRuleStatus, `Rule not saved. ${assessed.message}`, true);
    return;
  }

  const stored = await LearningCache.getStoredRules();
  // A colour that nobody chose must not change the group's other rules.
  const color = (keepsColour && LearningCache.groupColour(stored, category)) || formColour;
  const current = editing && findRecord(stored, editing);
  if (editing && !current) {
    showEditedRuleGone();
    return;
  }
  // A rule is only replaced on request: another one with this pattern, or the
  // edited one when it was changed elsewhere since the edit began.
  const clash = stored.find(rule => rule !== current && ruleKey(rule) === pattern);
  const questions = [];
  const differs = other => current.category !== other.category || (current.color || 'blue') !== (other.color || 'blue');
  if (current && differs(editing) && differs({ category, color })) {
    questions.push(`This rule was changed elsewhere while you edited it: it now sends tabs to “${current.category}” (${current.color || 'blue'}). Replace that with “${category}” (${color})?`);
  }
  if (clash) questions.push(`A rule for “${clash.pattern}” already sends tabs to “${clash.category}”. Replace it with “${category}”?`);
  if (questions.length && !confirmedReplace) {
    ruleReplaceText.textContent = questions.join(' ');
    ruleReplace.classList.remove('hidden');
    return;
  }

  const result = await LearningCache.applyRules([{ pattern: rawPattern, category: rawCategory, color }],
    { replaces: [current, clash].filter(Boolean) });
  if (result.stale) {
    showToast('Rules were cleared while saving, so nothing was saved.', 'error');
    return;
  }
  if (result.unprocessed) {
    if (addRuleStatus) setOutcome(addRuleStatus, `Rule not saved: the limit of ${LearningCache.MAX_RULES} rules is full. Remove a rule first, or edit an existing pattern.`, true);
    await loadLearnedRules();
    return;
  }
  // Rules apply as locked groups at plan time, so labels stay valid.
  await ExactResultCache.clear();
  resetRuleForm();
  if (!editing) newRulePattern.focus();
  showToast(editing ? `Rule for "${pattern}" updated.` : clash ? `Rule for "${pattern}" replaced.` : `Rule saved for "${pattern}".`, 'success');
  await loadLearnedRules();
}

// Enter in a field submits the form as Add rule does; the page itself never reloads.
document.getElementById('ruleForm').addEventListener('submit', event => {
  event.preventDefault();
  return saveRuleForm(false);
});
document.getElementById('btnConfirmReplace')?.addEventListener('click', () => saveRuleForm(true));
document.getElementById('btnKeepExisting')?.addEventListener('click', hideReplacePrompt);
btnCancelRuleEdit.addEventListener('click', () => {
  resetRuleForm();
  newRulePattern.focus();
});

/** An edit of the form answers the last message about it. */
function ruleFormEdited() {
  hideReplacePrompt();
  if (addRuleStatus) setOutcome(addRuleStatus, '');
  renderRuleFormHints();
}
newRulePattern.addEventListener('input', () => {
  if (SITE_AND_BELOW.test(newRulePattern.value.trim())) setRuleScope(true);
  ruleFormEdited();
});
ruleScopeInputs.forEach(input => input.addEventListener('change', () => {
  if (!coversBelow()) newRulePattern.value = newRulePattern.value.trim().replace(SITE_AND_BELOW, '');
  ruleFormEdited();
}));
newRuleCategory.addEventListener('input', () => {
  if (!colourChosen) {
    newRuleColor.value = LearningCache.groupColour(ruleEntries.map(entry => entry.rule), newRuleCategory.value)
      || editingRule?.color || 'blue';
    renderNewRuleColor();
  }
  ruleFormEdited();
});

// Clear All Rules
btnClearRules.addEventListener('click', async () => {
  const saved = (await LearningCache.getStoredRules()).length;
  if (confirm(`Clear ${plural(saved, 'saved rule')} and all grouping memory (remembered windows, group renames and cached results) on this device? This cannot be undone.`)) {
    clearRulesNotice();
    await LearningCache.resetRules();
    showToast('Rules and grouping memory cleared.');
    await loadLearnedRules();
  }
});

// Export Rules JSON
btnExportRules.addEventListener('click', async () => {
  const rules = await LearningCache.getRules();
  const cleanExport = rules.map(r => ({
    pattern: r.pattern,
    category: r.category,
    color: r.color,
    confidence: r.confidence,
    matchCount: r.matchCount,
    userOverride: r.userOverride,
    source: r.source || 'manual_rule'
  }));
  const blob = new Blob([JSON.stringify(cleanExport, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `foldnex-rules-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Rules exported.');
});

/**
 * Save the new rules of a file at once. Rules that would replace a saved one
 * wait in the notice for Keep mine or Use the file.
 */
async function importRules(entries) {
  const { stored, epoch } = await LearningCache.readStored();
  const { fresh, differing, ...counts } = compareImport(entries, stored);
  const result = await LearningCache.applyRules(fresh, { epoch });
  if (result.stale) {
    showRulesNotice('Import stopped: rules were cleared while importing. Nothing was saved.', 'error');
    await loadLearnedRules();
    return;
  }
  const undo = result.undo ?? null;
  if (undo) await ExactResultCache.clear();
  await loadLearnedRules();
  Object.assign(result, counts, countAlteredRules(fresh));
  const refused = result.invalid || result.repeated || result.unprocessed;
  const altered = result.shortened || result.recoloured || result.keptColours || result.unmatched;
  const summary = describeImport(result, refused ? 'Import incomplete' : altered ? 'Import finished with changes' : 'Import finished');
  const type = refused || altered ? 'warning' : 'success';
  if (!differing.length) {
    showRulesNotice(summary, type, { undo });
    return;
  }
  const question = differing.length === 1 ? '1 rule in the file differs from yours. Keep yours or use the file?'
    : `${plural(differing.length, 'rule')} in the file differ from yours. Keep yours or use the file?`;
  showRulesNotice(`${summary} ${question}`, 'warning', { undo, choice: { differing, summary, type, epoch } });
}

btnKeepMine.addEventListener('click', () => {
  if (!importChoice) return;
  const { summary, type, differing } = importChoice;
  showRulesNotice(`${summary} ${plural(differing.length, 'rule')} of yours kept.`, type, { undo: rulesUndo });
  document.getElementById('btnDismissRulesNotice')?.focus();
});

btnUseFile.addEventListener('click', async () => {
  if (!importChoice) return;
  const { summary, type, differing, epoch } = importChoice;
  const undo = rulesUndo;
  clearRulesNotice();
  try {
    const entries = differing.map(item => item.entry);
    const result = await LearningCache.applyRules(entries, { epoch });
    if (result.stale) {
      showRulesNotice('Rules were cleared meanwhile, so nothing was replaced.', 'error');
      await loadLearnedRules();
      return;
    }
    await ExactResultCache.clear();
    await loadLearnedRules();
    // One Undo takes back the whole import, unless the rules changed elsewhere in between.
    const whole = undo && result.undo && LearningCache.sameRules(undo.after, result.undo.before)
      ? { ...result.undo, before: undo.before } : result.undo ?? undo;
    const altered = describeAltered(countAlteredRules(entries));
    showRulesNotice(`${summary} ${plural(result.updated + result.added, 'rule')} taken from the file.${altered}`,
      altered ? 'warning' : type, { undo: whole });
  } catch (err) {
    showRulesNotice(`Import failed: ${err.message}. Saved rules may be unchanged; check the list.`, 'error');
  }
  document.getElementById('btnDismissRulesNotice')?.focus();
});

// Import Rules JSON with strict schema validation & ReDoS defense
if (btnImportRules && importFileInput) {
  btnImportRules.addEventListener('click', () => {
    importFileInput.value = '';
    importFileInput.click();
  });

  importFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    clearRulesNotice();
    if (file.size > 1024 * 1024) {
      showRulesNotice('Import failed: file exceeds the 1 MB limit. No rules were changed.', 'error');
      return;
    }

    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        showRulesNotice('Import failed: invalid JSON. No rules were changed.', 'error');
        return;
      }

      if (!Array.isArray(parsed)) {
        showRulesNotice('Import failed: the JSON root must be an array of rules. No rules were changed.', 'error');
        return;
      }

      // Chrome's name for the colour is "grey"; other programs also write "gray".
      const entries = parsed.map(entry => String(entry?.color).toLowerCase() === 'gray' ? { ...entry, color: 'grey' } : entry);
      await importRules(entries);
    } catch (err) {
      showRulesNotice(`Import failed: ${err.message}. Saved rules may be unchanged; check the list.`, 'error');
    }
  });
}

/**
 * Store one preference. When Chrome refuses, `show` puts the stored value back
 * in the control, so an unsaved choice never looks saved. Resolves to whether it was saved.
 */
async function savePreference(key, value, show) {
  try {
    await chrome.storage.sync.set({ [key]: value });
    return true;
  } catch {
    const stored = await chrome.storage.sync.get(key).catch(() => null);
    if (stored) show(stored[key]);
    renderFigures();
    showToast('Chrome could not save this setting.', 'error');
    return false;
  }
}

// Behavior Toggles
groupingStrategyInputs.forEach(input => {
  input.addEventListener('change', async (e) => {
    if (!e.target.checked) return;
    renderFigures();
    if (!await savePreference('groupingStrategy', e.target.value, stored => {
      const strategy = stored === 'site' ? 'site' : 'task';
      groupingStrategyInputs.forEach(item => { item.checked = item.value === strategy; });
    })) return;
    showToast(e.target.value === 'site'
      ? 'Site-category grouping selected.'
      : 'Task-aware grouping selected.');
  });
});

prefOneClickMode.addEventListener('change', async (e) => {
  renderFigures();
  if (!await savePreference('oneClickIconMode', e.target.checked, stored => { prefOneClickMode.checked = Boolean(stored); })) return;
  const toolbar = describeToolbar({ enabled: e.target.checked, setupAnswered });
  showToast(!e.target.checked ? 'Popup menu mode enabled.'
    : setupAnswered ? 'Run from toolbar is on.' : `Run from toolbar saved, ${toolbar.word.toLowerCase()}: the icon opens the popup until setup is answered.`);
});

prefOpenaiPriority.addEventListener('change', async (e) => {
  if (compatibleSaving) {
    e.target.checked = savingPriority;
    return;
  }
  clearOutcomes('openai');
  if (openaiPriorityDraft && selectedCompatibleProvider === 'openai') {
    openaiPriorityDraft.checked = e.target.checked;
    openaiPriorityDraft.touched = true;
    return;
  }
  if (!await savePreference('openaiPriority', e.target.checked, stored => { prefOpenaiPriority.checked = stored !== false; })) return;
  showToast(e.target.checked ? 'Priority processing on.' : 'Priority processing off.');
});

prefAutoGroup.addEventListener('change', async (e) => {
  renderFigures();
  if (!await savePreference('autoGroupNewTabs', e.target.checked, stored => { prefAutoGroup.checked = Boolean(stored); })) return;
  const autoGroup = describeAutoGroup({ enabled: e.target.checked, strategy: Array.from(groupingStrategyInputs).find(input => input.checked)?.value });
  showToast(!e.target.checked ? 'Auto-grouping off.'
    : autoGroup.word === 'Inactive' ? 'Auto-group saved, but inactive while By site category is selected.' : 'New tabs will join matching groups.');
});

prefModelUnloadAfter.addEventListener('change', async (e) => {
  const value = MODEL_UNLOAD_VALUES.includes(e.target.value) ? e.target.value : '5m';
  if (!await savePreference('modelUnloadAfter', value, stored => {
    prefModelUnloadAfter.value = MODEL_UNLOAD_VALUES.includes(stored) ? stored : '5m';
  })) return;
  showToast('Unload setting saved.');
});

prefCollapseGroups.addEventListener('change', async (e) => {
  if (!await savePreference('collapseGroupsOnCreation', e.target.checked, stored => { prefCollapseGroups.checked = Boolean(stored); })) return;
  showToast('Preference saved.');
});

// Reactive Storage Synchronization across windows/popups
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
  followStoredFields(changes, areaName);
  if (areaName === 'sync') {
    if (changes.provider) {
      const newProv = resolveProvider(changes.provider.newValue);
      // This page's own save coming back leaves a draft that was opened meanwhile.
      const keepsDraft = newProv === savedProvider && pendingCloudProvider && pendingCloudProvider !== newProv;
      savedProvider = newProv;
      engineKnown = true;
      if (newProv === 'openai' && openaiPriorityDraft && !openaiPriorityDraft.touched) {
        prefOpenaiPriority.checked = openaiPriorityDraft.syncedPriority ?? true;
        openaiPriorityDraft = null;
        canStartOpenaiDraft = false;
      }
      if (!keepsDraft) {
        pendingCloudProvider = null;
        pendingDirectChoice = false;
      }
      renderPendingNote();
      const matchingRadio = !keepsDraft && document.querySelector(`input[name="providerSelect"][value="${newProv}"]`);
      if (matchingRadio && (!matchingRadio.checked || panelProvider !== newProv)) {
        matchingRadio.checked = true;
        updateProviderPanels(newProv);
        showSelectedEngine(newProv);
      } else {
        renderOnDeviceSettings();
      }
    }
    if (changes.autoGroupNewTabs !== undefined) {
      prefAutoGroup.checked = Boolean(changes.autoGroupNewTabs.newValue);
      renderFigures();
    }
    if (changes.openaiPriority !== undefined && !openaiPriorityDraft?.touched) {
      prefOpenaiPriority.checked = changes.openaiPriority.newValue !== false;
      if (openaiPriorityDraft) {
        openaiPriorityDraft.checked = prefOpenaiPriority.checked;
        openaiPriorityDraft.syncedPriority = typeof changes.openaiPriority.newValue === 'boolean'
          ? changes.openaiPriority.newValue : undefined;
      }
    }
    if (changes.modelUnloadAfter !== undefined) {
      const value = changes.modelUnloadAfter.newValue;
      prefModelUnloadAfter.value = MODEL_UNLOAD_VALUES.includes(value) ? value : '5m';
    }
    if (changes[OLLAMA_BASE_URL_KEY] !== undefined) {
      savedOllamaBaseUrl = changes[OLLAMA_BASE_URL_KEY].newValue || '';
      renderOnDeviceSettings();
      if (selectedProvider === 'ollama') syncProviderSelector('ollama');
    }
    if (changes.groupingStrategy) {
      const strategy = changes.groupingStrategy.newValue === 'site' ? 'site' : 'task';
      const strategyInput = document.querySelector(`input[name="groupingStrategy"][value="${strategy}"]`);
      if (strategyInput) strategyInput.checked = true;
      renderFigures();
    }
    if (changes.setupChoice !== undefined) {
      setupAnswered = Boolean(changes.setupChoice.newValue);
      renderFigures();
    }
    if (changes.oneClickIconMode !== undefined) {
      prefOneClickMode.checked = Boolean(changes.oneClickIconMode.newValue);
      renderFigures();
    }
    if (changes.collapseGroupsOnCreation !== undefined) {
      prefCollapseGroups.checked = Boolean(changes.collapseGroupsOnCreation.newValue);
    }
  }
  if (areaName === 'local') {
    if (changes[LearningCache.STORAGE_KEY]) loadLearnedRules();
    if (changes.foldnex_last_run || changes[RUN_CLEARED_KEY]) loadRunDiagnostics();
    if (changes[PROVIDER_USAGE_KEY]) loadProviderUsage();
    const credentialKeys = [...Object.keys(PROVIDER_CATALOG).map(apiKeyStorageKey), 'openaiOAuthToken'];
    if (credentialKeys.some(key => changes[key])) refreshEngineStatuses();
  }
  if (areaName === 'sync' && (changes.provider || changes.openaiModel || changes[OLLAMA_BASE_URL_KEY])) refreshEngineStatuses();
  });
}

// Anthropic's status word follows Chrome's host access as it is granted or removed.
for (const event of ['onAdded', 'onRemoved']) {
  const target = typeof chrome !== 'undefined' ? chrome.permissions?.[event] : null;
  if (typeof target?.addListener === 'function') target.addListener(() => { refreshEngineStatuses(); });
}

/**
 * Settings opened at #engine (from the popup's first-run card): show the
 * engine section. After a Cloud choice without a key, preselect OpenAI
 * without switching to it until a key is saved.
 */
async function openEngineSection() {
  if (location.hash === '#rules') {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    activateSettingsTab(document.getElementById('nav-learning'), { resetScroll: false });
    const register = document.getElementById('rulesRegister');
    requestAnimationFrame(() => register?.scrollIntoView?.({ behavior: 'auto', block: 'start' }));
    return;
  }
  if (location.hash !== '#engine' && location.hash !== '#openai') return;
  // Until the settings are read the link waits in the address; the page's start opens it.
  if (settingsState === 'loading') return;
  const openaiRequested = location.hash === '#openai';
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  activateSettingsTab(document.getElementById('nav-providers'), { resetScroll: false });
  // Without the saved engine there is none to show or to compare a draft with.
  if (settingsState !== 'read') return;
  const { provider, setupChoice } = await chrome.storage.sync.get(['provider', 'setupChoice']);
  const current = resolveProvider(provider);
  // A draft already on the page stays the one shown, unless the link asks for OpenAI.
  const draft = openaiRequested && current !== 'openai' ? 'openai'
    : pendingCloudProvider || (setupChoice === 'cloud' && !isCloudProvider(current) ? 'openai' : null);
  if (draft) {
    pendingCloudProvider = draft;
    if (draft === 'openai' && canStartOpenaiDraft) openaiDraftRequested = true;
    const radios = getProviderRadios();
    radios.forEach(radio => { radio.checked = radio.value === draft; });
    updateProviderPanels(draft);
    renderPendingNote();
    showSelectedEngine(draft, { focusDetails: true });
  } else {
    showSelectedEngine(current, { focusDetails: true });
  }
}
window.addEventListener('hashchange', () => {
  openEngineSection().catch(error => console.warn('[Foldnex] Could not open the engine section.', error));
});

/** Show what Chrome has assigned to each command; the manifest's suggestion appears only while a command is unassigned. */
async function renderShortcuts() {
  const rows = [['group-tabs', 'shortcutTab'], ['ungroup-tabs', 'shortcutUngroup']];
  let commands = null;
  try {
    commands = await chrome.commands?.getAll?.();
  } catch {
    commands = null;
  }
  const suggestions = chrome.runtime?.getManifest?.()?.commands || {};
  for (const [name, prefix] of rows) {
    const keys = document.getElementById(`${prefix}Keys`);
    const note = document.getElementById(`${prefix}Note`);
    if (!keys || !note) continue;
    if (!Array.isArray(commands)) {
      keys.classList.add('hidden');
      note.textContent = "Chrome's shortcut list could not be read. Check chrome://extensions/shortcuts.";
      continue;
    }
    const state = describeCommand(commands, name, suggestions[name]?.suggested_key);
    keys.textContent = state.assigned;
    keys.classList.toggle('hidden', state.unassigned);
    note.textContent = state.assigned ? ''
      : state.suggested ? `Not assigned. Suggested default, not active: ${state.suggested}` : 'Not assigned';
  }
}

// Chrome does not follow a link from a page to its own chrome:// pages; the extension has to open them.
document.getElementById('shortcutsLink').addEventListener('click', event => {
  event.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

/** Say whether the person has allowed Foldnex in private windows; the sentence above it says how. */
async function renderPrivateAccess() {
  const allowed = await chrome.extension?.isAllowedIncognitoAccess?.();
  document.getElementById('privateAccessStatus').textContent = allowed === undefined ? ''
    : allowed ? 'Now: Allowed. Nothing is sent from private windows.'
      : 'Now: Not allowed, so its icon and shortcuts are missing there.';
}

// Initial boot
document.addEventListener('DOMContentLoaded', async () => {
  renderShortcuts().catch(() => {});
  renderPrivateAccess().catch(() => {});
  // Returning from chrome://extensions/shortcuts shows the new assignment.
  window.addEventListener('focus', () => { renderShortcuts().catch(() => {}); });
  // The sidebar shows the installed version; the HTML holds the same text as a fallback.
  const version = chrome.runtime?.getManifest?.()?.version;
  const versionLabel = document.getElementById('appVersion');
  if (version && versionLabel) versionLabel.textContent = `Foldnex ${version}`;
  // Each part is read by itself and reports its own failure, so a slow or
  // failed one holds back nothing else.
  loadLearnedRules();
  loadRunDiagnostics();
  loadProviderUsage();
  await loadSettings();
  await openEngineSection().catch(error => console.warn('[Foldnex] Could not open the engine section.', error));
});
