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
  getReasoningEffortOptions,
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
import { describeAutoGroup, describeToolbar, describeFallback, describeGroupBounds, describeQualityStatus, describeServiceTiers } from '../src/effective-behaviour.js';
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

let cachedRules = [];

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

/**
 * A result that must stay readable (rule imports). Unlike a
 * toast it is not replaced by a later toast; it stays until dismissed or the
 * next rules action.
 */
function showRulesNotice(msg, type = 'success') {
  const notice = document.getElementById('rulesNotice');
  const text = document.getElementById('rulesNoticeText');
  if (!notice || !text) { showToast(msg, type === 'error' ? 'error' : 'success'); return; }
  text.textContent = msg;
  notice.dataset.type = type;
  notice.setAttribute('role', type === 'error' ? 'alert' : 'status');
  notice.classList.remove('hidden');
}

function clearRulesNotice() {
  const notice = document.getElementById('rulesNotice');
  const text = document.getElementById('rulesNoticeText');
  if (text) text.textContent = '';
  notice?.classList.add('hidden');
}

const plural = (count, one, many = `${one}s`) => `${count.toLocaleString('en-GB')} ${count === 1 ? one : many}`;

/** One accurate sentence set for a batch of rules, from applyRules' counts. */
function describeRuleBatch(result, label) {
  const done = [];
  if (result.added) done.push(`${plural(result.added, 'rule')} added`);
  if (result.updated) done.push(`${plural(result.updated, 'rule')} updated`);
  const refused = [];
  if (result.invalid) refused.push(`${result.invalid.toLocaleString()} invalid`);
  if (result.repeated) refused.push(`${result.repeated.toLocaleString()} repeated in the file`);
  if (result.unprocessed) {
    refused.push(`${result.unprocessed.toLocaleString()} not processed because the limit of ${LearningCache.MAX_RULES} rules is full`);
  }
  let msg = `${label}: ${done.length ? done.join(', ') : 'nothing changed'}.`;
  if (refused.length) msg += ` Not imported: ${refused.join(', ')}.`;
  const altered = [];
  if (result.shortened) altered.push(`${plural(result.shortened, 'name')} shortened to ${MAX_CATEGORY} characters`);
  if (result.recoloured) altered.push(`${plural(result.recoloured, 'unknown colour')} set to blue`);
  if (altered.length) msg += ` Changed: ${altered.join(', ')}.`;
  msg += ` ${plural(result.total, 'rule')} saved.`;
  return msg;
}

/** Count the imported names and colours that normaliseRule changed; refused entries do not count. */
function countAlteredRules(entries) {
  const seen = new Set();
  let shortened = 0;
  let recoloured = 0;
  for (const entry of entries) {
    const { rule } = LearningCache.normaliseRule(entry);
    if (!rule || seen.has(rule.pattern)) continue;
    seen.add(rule.pattern);
    if (!ruleByKey.has(rule.pattern)) continue;
    if (entry.category.trim().length > MAX_CATEGORY) shortened++;
    if (entry.color && String(entry.color).toLowerCase() !== rule.color) recoloured++;
  }
  return { shortened, recoloured };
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

const STATUS_CLASSES = ['st-ok', 'st-warn', 'st-n'];
function setStatusWord(element, status) {
  if (!element) return;
  element.textContent = status?.word || 'Unavailable';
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
  let stored = null;
  try {
    stored = await chrome.storage.local.get([...keyNames, 'openaiOAuthToken']);
  } catch {
    stored = null;
  }
  let storedSync = {};
  try {
    storedSync = await chrome.storage.sync.get(['openaiModel']);
  } catch {
    storedSync = {};
  }
  let anthropicAccess = false;
  try {
    anthropicAccess = await hasProviderHostAccess('anthropic');
  } catch {
    anthropicAccess = false;
  }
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
        ? { word: 'Configured', tone: 'st-ok' } : { word: 'Not set up', tone: 'st-n' };
      // The same resolver the popup and the request path use: a refused address is not used.
      if (id === 'ollama' && status.tone === 'st-ok' && !ollamaAddressAccepted(savedOllamaBaseUrl)) {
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

let lastRunAt = null;
let runHistoryCleared = false;
const RUN_CLEARED_KEY = 'foldnex_run_history_cleared_at';
let providerUsageCalls = null;
let rulesLoaded = false;
/** Register state for each stored rule, from the matcher itself (LearningCache.describeRules). */
let ruleStates = new Map();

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
  const engine = PROVIDER_CATALOG[resolveProvider(savedProvider)];
  setFigure('figEngine', engine?.name || 'Unavailable');
  setStatusWord(document.getElementById('figEngineStatus'), engineStatuses[resolveProvider(savedProvider)]);
  const calls = providerUsageCalls;
  setFigure('figRequests', calls === null ? 'Unavailable' : calls.toLocaleString(), 'figRequestsUnit',
    calls === null ? '' : calls === 1 ? 'request' : 'requests');
  const runDate = lastRunAt === null ? 'Unavailable' : formatRunDate(lastRunAt) || (runHistoryCleared ? 'Cleared' : 'None');
  setFigure('figEngineLastRun', runDate);
  setFigure('figBehaviourLastRun', runDate);

  const ruleCount = rulesLoaded ? cachedRules.length : null;
  const activeCount = rulesLoaded ? [...ruleStates.values()].filter(state => state.active).length : null;
  setFigure('figRulesSaved', ruleCount === null ? 'Unavailable' : ruleCount.toLocaleString(), 'figRulesSavedUnit',
    ruleCount === null ? '' : ruleCount === 1 ? 'rule' : 'rules');
  setFigure('figRulesActive', activeCount === null ? 'Unavailable' : activeCount.toLocaleString(), 'figRulesActiveUnit',
    activeCount === null ? '' : activeCount === 1 ? 'rule' : 'rules');

  const strategy = Array.from(groupingStrategyInputs).find(input => input.checked)?.value;
  setFigure('figStrategy', strategy === 'site' ? 'By site' : strategy === 'task' ? 'By task' : 'Unavailable');
  const toolbar = describeToolbar({ enabled: prefOneClickMode.checked, setupAnswered });
  const autoGroup = describeAutoGroup({ enabled: prefAutoGroup.checked, strategy });
  setFigure('figToolbar', toolbar.word);
  setFigure('figAutoGroup', autoGroup.word);
  if (toolbarStatus) toolbarStatus.textContent = `Now: ${toolbar.word}. ${toolbar.detail}`;
  if (autoGroupStatus) autoGroupStatus.textContent = `Now: ${autoGroup.word}. ${autoGroup.detail}`;
}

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
    compatibleBaseUrlNote.textContent = 'This saved address is not used: Ollama needs HTTPS, or HTTP on this device, with no credentials, query or fragment. Cleanup runs locally with Offline smart mode.';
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
  element.textContent = text;
  element.classList.toggle('is-warning', Boolean(warning) && Boolean(text));
}

/** Test and Save results describe the settings they ran with, so an edit removes them. */
function clearOutcomes(provider) {
  const gemini = provider === 'gemini_api';
  setOutcome(gemini ? geminiTestStatus : compatibleTestStatus, '');
  setOutcome(gemini ? geminiSaveStatus : compatibleSaveStatus, '');
}

/** Long model IDs wrap in full beneath the picker and are the tooltip of both controls. */
function syncModelReadout(provider) {
  const ui = modelUi(provider);
  const id = ui.input.value.trim();
  ui.full.textContent = id;
  ui.full.classList.toggle('hidden', !id);
  ui.options.title = id;
  ui.input.title = id;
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
  const selected = ui.input.value.trim();
  const listed = models.includes(selected);
  ui.options.value = listed ? selected : '';
  ui.custom.classList.toggle('hidden', listed);
  syncModelReadout(provider);
  if (!models.length) return;
  const age = fetchedAt ? ` · updated ${new Date(fetchedAt).toLocaleString()}` : '';
  ui.status.classList.remove('is-warning');
  ui.status.textContent = `${models.length} model${models.length === 1 ? '' : 's'} from the provider${age}. Choose one or enter a custom ID; your model changes only when you save. A listed model can still fail a cleanup.`;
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
  ui.status.textContent = 'Catalogue needs refresh for the current connection settings.';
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
    // Only a current request's capabilities become the page's profiles; the effort control follows them.
    if (listedProfiles) {
      publishAnthropicCatalogProfiles(listedProfiles);
      renderReasoningControl(provider, ui.input.value.trim() || PROVIDER_CATALOG[provider].defaultModel, compatibleReasoningEffort, compatibleReasoningHelp);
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
 * model (planReasoningEffort), whatever preference is stored. No editable
 * choice reaches a request, so the control shows that effort as a fixed value.
 * The stored preference is left untouched (select.dataset.saved).
 */
function renderReasoningControl(provider, model, select, help) {
  const options = getReasoningEffortOptions(provider, model);
  const effort = planReasoningEffort(provider, model);
  const responsesOnly = provider === 'openai' && isOpenAIResponsesOnlyModel(model);
  if (provider !== 'gemini_api') {
    btnSaveCompatible.disabled = responsesOnly || compatibleSaving || !compatibleLoaded;
    // A test in flight keeps its button disabled whatever the effort control does.
    btnTestCompatible.disabled = responsesOnly || compatibleTestRevision === connectionRevisions.compatible;
  }
  select.textContent = '';
  const option = document.createElement('option');
  option.value = '';
  option.textContent = responsesOnly
    ? 'Unavailable in Foldnex'
    : effort ? `${effort[0].toUpperCase()}${effort.slice(1)} · set by Foldnex` : 'Provider default';
  select.append(option);
  select.disabled = true;
  help.textContent = responsesOnly
    ? 'This model requires the OpenAI Responses API. Choose a Chat Completions model.'
    : effort
      ? `Cleanups and connection tests send this effort for ${options.length ? 'this model' : 'this model alias'}, whatever was saved earlier, to keep a cleanup fast. It cannot be changed here.`
      : 'This model has no adjustable reasoning effort in Foldnex.';
}

geminiModel.addEventListener('input', () => {
  clearOutcomes('gemini_api');
  geminiModelOptions.value = '';
  syncModelReadout('gemini_api');
  renderReasoningControl('gemini_api', geminiModel.value.trim(), geminiReasoningEffort, geminiReasoningHelp);
});
compatibleModel.addEventListener('input', () => {
  clearOutcomes(selectedCompatibleProvider);
  compatibleModelOptions.value = '';
  syncModelReadout('compatible');
  renderReasoningControl(selectedCompatibleProvider, compatibleModel.value.trim(), compatibleReasoningEffort, compatibleReasoningHelp);
});

for (const provider of ['gemini_api', 'compatible']) {
  const ui = modelUi(provider);
  ui.options.addEventListener('change', () => {
    const id = provider === 'compatible' ? selectedCompatibleProvider : provider;
    const custom = !ui.options.value;
    clearOutcomes(id);
    ui.custom.classList.toggle('hidden', !custom);
    if (custom) ui.input.focus();
    else ui.input.value = ui.options.value;
    syncModelReadout(provider);
    renderReasoningControl(id, ui.input.value.trim(), provider === 'compatible' ? compatibleReasoningEffort : geminiReasoningEffort,
      provider === 'compatible' ? compatibleReasoningHelp : geminiReasoningHelp);
  });
}

for (const [input, selected] of [
  [geminiApiKey, () => 'gemini_api'],
  [compatibleApiKey, () => selectedCompatibleProvider],
  [openaiOAuthToken, () => 'openai'],
  [compatibleBaseUrl, () => selectedCompatibleProvider]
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
  // its sections, labels, key visibility, outcomes and stored effort go first.
  resetKeyVisibility(btnToggleCompatibleKey, compatibleApiKey);
  compatibleProviderTitle.textContent = `${config.name} configuration`;
  compatibleApiKeyLabel.textContent = config.keyOptional ? 'API key (optional)' : `${config.name} API key`;
  compatibleApiKey.placeholder = config.keyOptional ? 'Optional' : 'Paste provider key';
  oauthSection.classList.toggle('hidden', provider !== 'openai');
  openaiPrioritySection.classList.toggle('hidden', provider !== 'openai');
  compatibleBaseUrlNote.classList.add('hidden');
  compatibleReasoningEffort.dataset.saved = 'low';
  setOutcome(compatibleSaveStatus, '');
  setOutcome(compatibleTestStatus, '');
  const loadingFields = [compatibleApiKey, compatibleModel, compatibleModelOptions, compatibleBaseUrl, openaiOAuthToken,
    compatibleReasoningEffort, prefOpenaiPriority];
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
  compatibleApiKey.value = syncData[providerSettingKey(provider, 'apiKey')] || '';
  compatibleModel.value = syncData[providerSettingKey(provider, 'model')] || config.defaultModel || '';
  loadingFields.forEach(field => { field.disabled = false; });
  compatibleLoaded = true;
  compatibleReasoningEffort.dataset.saved = syncData[providerSettingKey(provider, 'reasoningEffort')] || 'low';
  renderReasoningControl(provider, compatibleModel.value, compatibleReasoningEffort, compatibleReasoningHelp);
  compatibleBaseUrl.value = providerEndpoint(provider, syncData[providerSettingKey(provider, 'baseUrl')]);
  renderEndpointNote(provider);
  oauthSection.classList.toggle('hidden', provider !== 'openai');
  openaiPrioritySection.classList.toggle('hidden', provider !== 'openai');
  if (provider === 'openai') {
    if (!openaiPriorityDraft && canStartOpenaiDraft && openaiDraftRequested && !hasOpenaiProfile(syncData)) {
      openaiPriorityDraft = { checked: false, touched: false };
    }
    prefOpenaiPriority.checked = openaiPriorityDraft?.checked ?? (syncData.openaiPriority !== false);
    openaiOAuthToken.value = syncData.openaiOAuthToken || '';
  }
  compatibleModelsStatus.textContent = 'Loading the provider’s model catalogue…';
  await refreshModelCatalog(provider);
}

/** Switch the single details area to the selected engine. */
function updateProviderPanels(provider) {
  const config = PROVIDER_CATALOG[provider];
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
  const current = PROVIDER_CATALOG[resolveProvider(savedProvider)].name;
  const draft = PROVIDER_CATALOG[pendingCloudProvider].name;
  pendingEngineNote.textContent = `Draft, not saved: ${draft}. Foldnex keeps using ${current} until you save a key for ${draft}.`;
}

/** Row tags: Active for the saved engine, Draft for an unsaved Cloud setup shown in the details. */
function renderEngineTags() {
  const active = resolveProvider(savedProvider);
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
  savedProvider = provider;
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
      const previousRadio = document.querySelector(`input[name="providerSelect"][value="${previousProvider}"]`);
      getProviderRadios().forEach(radio => { radio.checked = radio === previousRadio; });
      updateProviderPanels(previousProvider);
      showSelectedEngine(previousProvider);
      renderPendingNote();
    }
    showToast(`Chrome could not save the selection, so ${PROVIDER_CATALOG[resolveProvider(previousProvider)].name} remains active.`, 'error');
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
  const active = resolveProvider(savedProvider);
  const next = provider === active ? 'show its settings' : `continue with ${PROVIDER_CATALOG[provider].name}`;
  engineConfirmText.textContent = `Foldnex keeps using ${PROVIDER_CATALOG[active].name}. Choose Use this engine to ${next}.`;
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
 * Load initial settings; the shared loader migrates legacy synced credentials.
 */
async function loadSettings() {
  const syncData = await loadSavedSettings();

  const currentProvider = resolveProvider(syncData.provider);
  canStartOpenaiDraft = currentProvider !== 'openai' && !hasOpenaiProfile(syncData);
  const matchingRadio = document.querySelector(`input[name="providerSelect"][value="${currentProvider}"]`);
  if (matchingRadio) matchingRadio.checked = true;
  savedProvider = currentProvider;
  savedOllamaBaseUrl = syncData[OLLAMA_BASE_URL_KEY] || '';
  prefModelUnloadAfter.value = MODEL_UNLOAD_VALUES.includes(syncData.modelUnloadAfter) ? syncData.modelUnloadAfter : '5m';

  const geminiKey = syncData.geminiApiKey || '';
  if (geminiKey) geminiApiKey.value = geminiKey;
  geminiModel.value = syncData.geminiModel || PROVIDER_CATALOG.gemini_api.defaultModel;
  geminiReasoningEffort.dataset.saved = syncData.geminiReasoningEffort || 'low';
  geminiLoaded = true;
  renderGeminiAvailability();
  renderReasoningControl('gemini_api', geminiModel.value, geminiReasoningEffort, geminiReasoningHelp);

  updateProviderPanels(currentProvider);
  showSelectedEngine(currentProvider);

  prefOneClickMode.checked = Boolean(syncData.oneClickIconMode);
  prefCollapseGroups.checked = Boolean(syncData.collapseGroupsOnCreation);
  prefAutoGroup.checked = Boolean(syncData.autoGroupNewTabs);
  setupAnswered = Boolean(syncData.setupChoice);
  const strategy = syncData.groupingStrategy === 'site' ? 'site' : 'task';
  const strategyInput = document.querySelector(`input[name="groupingStrategy"][value="${strategy}"]`);
  if (strategyInput) strategyInput.checked = true;

  renderFigures();
  await loadLearnedRules();
  await loadRunDiagnostics();
  await loadProviderUsage();
  await refreshEngineStatuses();
}

// Results that send nothing, with what they reused.
const NO_REQUEST_SOURCES = {
  'exact-cache': 'cached result', 'label-cache': 'cached result', 'stored-plan': 'stored plan reused',
  'plan-upkeep': 'earlier plan kept', 'plan-offer': 'late plan applied'
};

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
    diagEngine.textContent = cleared ? 'History cleared' : 'No run recorded';
    for (const field of fields) field.textContent = cleared ? 'Cleared' : 'None';
    return;
  }

  const providerName = PROVIDER_CATALOG[run.provider]?.name || run.provider || 'Unknown';
  diagEngine.textContent = run.strategy === 'site'
    ? 'Site categories · local'
    : run.model ? `${providerName} · ${run.model}` : providerName;
  const provisional = Number(run.provisionalTabs) || 0;
  // Plan engines send one plan request per cleanup; older records have no plan
  // counter, and only records from before the label pipeline left count the others.
  const callKinds = ['label', 'naming', 'consolidation', 'plan'];
  const modelCallCount = callKinds.reduce((total, kind) => total + (Number(run.modelCalls?.[kind]) || 0), 0);
  const recordedCallCount = callKinds.filter(kind => kind !== 'plan')
    .every(kind => Number.isFinite(run.modelCalls?.[kind]) && run.modelCalls[kind] >= 0);
  // A shared cloud response has no newly dispatched requests. Older records
  // with absent counters cannot establish a request count from source alone.
  const sharedCloudResult = run.source === 'cloud' && recordedCallCount && modelCallCount === 0;
  // A newer record says whether the provider reported usage, so a reported zero differs from none reported.
  const hasTokenUsage = run.usageReported === true || ['promptTokens', 'completionTokens', 'cachedTokens', 'cacheWriteTokens', 'reasoningTokens']
    .some(key => Number(run[key]) > 0);
  const didModelWork = modelCallCount > 0 || hasTokenUsage
    || (!sharedCloudResult && ['cloud', 'nano', 'cloud-plan', 'plan-pending'].includes(run.source));
  const cloudWork = didModelWork && isCloudProvider(run.provider);
  const requestSummary = modelCallCount > 0
    // Plan calls count logical plans: a compatibility retry is a second HTTP request the usage totals show.
    ? ` · ${modelCallCount} ${cloudWork ? 'cloud' : 'model'} ${Number(run.modelCalls?.plan) === modelCallCount ? 'plan' : 'request'}${modelCallCount === 1 ? '' : 's'}`
    : sharedCloudResult ? ' · shared result · 0 new requests'
      : cloudWork ? ' · request count not recorded' : '';
  diagSource.textContent = `${String(run.source || 'unknown').replaceAll('-', ' ')}${requestSummary}${provisional > 0 ? ` · ${provisional} provisional` : ''}`;
  diagOutcome.textContent = `${run.tabsGrouped || 0} tabs · ${run.groupsCreated || 0} groups · ${run.duplicateTabsClosed || 0} duplicates`
    + (describeGroupBounds(run) ? ` · ${describeGroupBounds(run)}` : '');
  diagTokens.textContent = hasTokenUsage
    ? `${run.promptTokens || 0} in · ${run.completionTokens || 0} out · ${run.cachedTokens || 0} cached`
    : sharedCloudResult ? 'No new request tokens · shared result'
      : run.source === 'plan-pending' ? 'Not reported yet · the late plan is still running'
      : didModelWork ? 'Provider usage not reported'
        : NO_REQUEST_SOURCES[run.source] ? `No new request · ${NO_REQUEST_SOURCES[run.source]}` : 'Local result · nothing sent';
  diagLatency.textContent = run.latencyMs ? `${run.latencyMs} ms total` : 'Not recorded';
  // Fixed codes and numbers become plain descriptions here. Older records may
  // hold free text (which can name groups): known shapes map to a code, the rest is withheld.
  const quality = normaliseQuality(run.qualityFlags, run.qualityValues);
  const qualityLines = quality.codes.map(code => describeQualityCode(code, quality.values[code])).filter(Boolean);
  if (quality.unrecognised > 0) qualityLines.push('Older record: details not shown');
  diagQuality.textContent = describeQualityStatus(run, qualityLines);
  // Older records may contain arbitrary text. Display only known classes and details.
  diagFallback.textContent = describeFallback(run.fallbackCode, run.fallbackDetail);
  const inferredOffline = run.strategy === 'site' || ['offline', 'offline-fallback'].includes(run.source);
  // Reuse, upkeep and Apply send no new request.
  const cachedWithoutModelWork = ['exact-cache', 'label-cache', 'stored-plan', 'plan-upkeep', 'plan-offer'].includes(run.source) && !didModelWork;
  let reasoningStatus = 'Provider default';
  if (sharedCloudResult) {
    reasoningStatus = run.reasoningEffort
      ? `${run.reasoningEffort[0].toUpperCase()}${run.reasoningEffort.slice(1)} · shared result`
      : 'Shared result · no new request';
  } else if (inferredOffline && !didModelWork) reasoningStatus = 'Not used · local grouping';
  else if (cachedWithoutModelWork) {
    reasoningStatus = ['exact-cache', 'label-cache'].includes(run.source) ? 'Not used · cached result' : 'Not used · no new request';
  }
  else if (run.reasoningEffort) {
    reasoningStatus = `${run.reasoningEffort[0].toUpperCase()}${run.reasoningEffort.slice(1)}`;
  }
  diagReasoning.textContent = reasoningStatus;
  diagReasoningTokens.textContent = (inferredOffline && !didModelWork) || cachedWithoutModelWork
    ? 'Not used'
    : Number.isFinite(run.reasoningTokens)
      ? String(run.reasoningTokens)
      : sharedCloudResult ? 'No new request tokens' : 'Not reported';
}

/** Lifetime provider totals, including requests that finish after a cleanup. */
async function loadProviderUsage() {
  const fields = [usageRequests, usageTokens, usageCache, usageProviders, usageTiers, usageReasoning, usageCoverage];
  if (!usageRequests) return;
  try {
    const summary = await readProviderUsageSummary();
    const count = value => Math.max(0, Number(value) || 0).toLocaleString();
    // Attempts that reported nothing are unknown, so an all-unknown ledger shows no zero.
    const noneReported = Number(summary.calls) > 0 && (Number(summary.unknownUsageCalls) || 0) >= Number(summary.calls);
    usageRequests.textContent = count(summary.calls);
    providerUsageCalls = Math.max(0, Number(summary.calls) || 0);
    usageTokens.textContent = noneReported ? 'Not reported by the provider'
      : `${count(summary.promptTokens)} in · ${count(summary.completionTokens)} out · ${count(summary.totalTokens)} total`;
    usageCache.textContent = noneReported ? 'Not reported by the provider'
      : `${count(summary.cachedTokens)} read · ${count(summary.cacheWriteTokens)} written`;
    usageReasoning.textContent = noneReported ? 'Not reported by the provider' : count(summary.reasoningTokens);
    usageTiers.textContent = describeServiceTiers(summary.serviceTiers) || 'None recorded';
    usageProviders.textContent = Object.entries(summary.byProvider || {})
      .filter(([, usage]) => Number(usage.calls) > 0)
      .map(([provider, usage]) => `${PROVIDER_CATALOG[provider]?.name || 'Other provider'}: ${count(usage.calls)}`)
      .join(' · ') || 'No requests recorded';
    const unknown = Number(summary.unknownUsageCalls) || 0;
    usageCoverage.textContent = unknown > 0
      ? `${count(unknown)} request${unknown === 1 ? '' : 's'} without token usage`
      : summary.calls > 0 ? 'Token usage reported for all requests' : 'No requests recorded';
  } catch {
    fields.forEach(field => { field.textContent = 'Unavailable'; });
    providerUsageCalls = null;
  }
  renderFigures();
}

btnClearDiagnostics.addEventListener('click', async () => {
  if (!confirm('Clear Foldnex run history?')) return;
  // Only run records: rules, memory and provider totals live under other keys.
  await chrome.storage.local.remove(['foldnex_last_run', 'foldnex_run_history_v1']);
  await chrome.storage.local.set({ [RUN_CLEARED_KEY]: Date.now() });
  await loadRunDiagnostics();
  showToast('Run history cleared.');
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

btnRefreshGeminiModels.addEventListener('click', () => {
  if (geminiLoaded) {
    refreshModelCatalog('gemini_api');
    return;
  }
  btnRefreshGeminiModels.disabled = true;
  loadSettings().catch(error => {
    console.warn('[Foldnex] Settings could not be loaded.', error);
    if (!geminiLoaded) renderGeminiAvailability();
  });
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
let geminiSaving = false;
btnSaveGemini.addEventListener('click', async () => {
  if (geminiSaving || !geminiLoaded) return;
  const key = geminiApiKey.value.trim();
  const model = geminiModel.value.trim() || PROVIDER_CATALOG.gemini_api.defaultModel;
  // The stored effort is kept as it was: no request uses it (see renderReasoningControl).
  const reasoning = getReasoningEffortOptions('gemini_api', model).length
    ? { geminiReasoningEffort: geminiReasoningEffort.dataset.saved || 'low' }
    : {};

  geminiSaving = true;
  btnSaveGemini.disabled = true;
  btnSaveGemini.textContent = 'Saving…';
  setOutcome(geminiSaveStatus, '');
  try {
    await saveProviderSecrets({ geminiApiKey: key });
    await chrome.storage.sync.set({ geminiModel: model, ...reasoning });

    if (pendingCloudProvider === 'gemini_api' && key) {
      await activatePendingProvider('gemini_api');
      showToast('Google Gemini saved and selected.');
      setOutcome(geminiSaveStatus, 'Saved. Google Gemini is now the active engine.');
    } else {
      showToast('Gemini settings saved successfully!');
      setOutcome(geminiSaveStatus, 'Saved.');
    }
    // An edit made while saving is not part of what was stored.
    if (geminiApiKey.value.trim() !== key
      || (geminiModel.value.trim() || PROVIDER_CATALOG.gemini_api.defaultModel) !== model) {
      setOutcome(geminiSaveStatus, 'Settings changed. Save again.');
    }
  } catch {
    setOutcome(geminiSaveStatus, 'Could not save. Try again.', true);
    showToast('Could not save Gemini settings. Try again.', 'error');
    return;
  } finally {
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
  const modelName = providerSettingKey(provider, 'model');
  const reasoningName = providerSettingKey(provider, 'reasoningEffort');
  const baseUrlName = providerSettingKey(provider, 'baseUrl');
  const model = compatibleModel.value.trim() || config.defaultModel;
  if (provider === 'openai' && isOpenAIResponsesOnlyModel(model)) {
    setOutcome(compatibleSaveStatus, 'Choose an OpenAI Chat Completions model.', true);
    showToast('Choose an OpenAI Chat Completions model.', 'error');
    return;
  }
  // Freeze the entire selected provider's draft before storage yields; a
  // provider switch must never pair this key with another provider's URL.
  const secrets = {
    [apiKeyName]: compatibleApiKey.value.trim(),
    ...(provider === 'openai' ? { openaiOAuthToken: openaiOAuthToken.value.trim() } : {})
  };
  const preferences = {
    [modelName]: model,
    ...(getReasoningEffortOptions(provider, model).length ? { [reasoningName]: compatibleReasoningEffort.dataset.saved || 'low' } : {}),
    ...(provider === 'ollama' ? { [baseUrlName]: providerEndpoint(provider, compatibleBaseUrl.value) } : {})
  };
  const hasAuth = Boolean(secrets[apiKeyName] || (provider === 'openai' && secrets.openaiOAuthToken));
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
  let saveOutcome = null;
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
      saveOutcome = ['Could not save. Try again.', true];
      return;
    }
  } else {
    await saveProviderSecrets(secrets);
    await chrome.storage.sync.set(preferences);
  }
  if (priorityDraft && openaiPriorityDraft === priorityDraft) {
    openaiPriorityDraft = null;
    canStartOpenaiDraft = false;
  }
  // A fixed provider's endpoint is never stored; a stale synced override goes.
  if (provider !== 'ollama') await chrome.storage.sync.remove(baseUrlName);
  if (provider === 'anthropic') await persistAnthropicProfile(model);
  const granted = await access;
  if (pendingCloudProvider === provider && hasAuth) {
    await activatePendingProvider(provider);
    showToast(granted ? `${config.name} saved and selected.` : HOST_ACCESS_DENIED, granted ? 'success' : 'error');
    saveOutcome = granted ? [`Saved. ${config.name} is now the active engine.`, false] : [`Saved, but ${HOST_ACCESS_DENIED}`, true];
  } else {
    showToast(granted ? `${config.name} settings saved.` : HOST_ACCESS_DENIED, granted ? 'success' : 'error');
    saveOutcome = granted ? ['Saved.', false] : [`Saved, but ${HOST_ACCESS_DENIED}`, true];
  }
  // An edit made while saving is not part of what was stored.
  if (selectedCompatibleProvider === provider && compatibleLoaded
    && (compatibleApiKey.value.trim() !== secrets[apiKeyName]
      || (compatibleModel.value.trim() || config.defaultModel) !== model
      || (provider === 'openai' && openaiOAuthToken.value.trim() !== secrets.openaiOAuthToken))) {
    saveOutcome = ['Settings changed. Save again.', false];
  }
  if (selectedCompatibleProvider === provider) setOutcome(compatibleSaveStatus, ...saveOutcome);
  } catch (error) {
    if (selectedCompatibleProvider === provider) setOutcome(compatibleSaveStatus, 'Could not save. Try again.', true);
    throw error;
  } finally {
    compatibleSaving = false;
    savingPriority = null;
    btnSaveCompatible.textContent = 'Save provider';
    if (selectedCompatibleProvider === provider && saveOutcome && !compatibleSaveStatus.textContent) {
      setOutcome(compatibleSaveStatus, ...saveOutcome);
    }
    // Another engine may be shown by now. While its fields still load, its own load enables them.
    if (compatibleLoaded) {
      prefOpenaiPriority.disabled = false;
      renderReasoningControl(selectedCompatibleProvider, compatibleModel.value, compatibleReasoningEffort, compatibleReasoningHelp);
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
/** Rule by normalised pattern, for delegated row actions. */
let ruleByKey = new Map();
/** Built rows by normalised pattern; a row is rebuilt only when what it shows changes. */
const ruleRows = new Map();

const ruleKey = rule => String(rule.pattern ?? '').toLowerCase();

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
  const rules = await LearningCache.getRules();
  const states = LearningCache.describeRules(rules);
  // Nothing changed (for instance the notification for our own write): no DOM work.
  const signature = JSON.stringify([rules, states]);
  if (rulesLoaded && signature === loadedRulesSignature) return;
  loadedRulesSignature = signature;
  cachedRules = rules;
  ruleStates = new Map(cachedRules.map((rule, i) => [rule, states[i]]));
  ruleByKey = new Map(cachedRules.map(rule => [ruleKey(rule), rule]));
  for (const key of ruleRows.keys()) if (!ruleByKey.has(key)) ruleRows.delete(key);
  rulesLoaded = true;
  // A rule removed elsewhere cannot stay open for editing.
  if (editingPattern !== null && !cachedRules.some(rule => rule.pattern === editingPattern)) resetRuleForm();
  filterRules();
  renderFigures();
}

/** One short line for a row: why it is inactive, or how it overlaps another rule. */
function ruleStateDetail(state) {
  if (!state.active) return state.detail || '';
  if (state.shadowedBy) return `Overlaps “${state.shadowedBy}”, which is longer and wins where both match.`;
  if (state.overlaps?.length) {
    return `Overlaps ${plural(state.overlaps.length, 'other rule')}; the longer pattern wins where both match.`;
  }
  return '';
}

/**
 * Safe DOM rendering of rules table (Zero innerHTML, eliminates DOM XSS)
 */
function buildRuleRow(rule, state) {
  const pattern = String(rule.pattern ?? '');
  const tr = document.createElement('tr');

  // Pattern (safe code element)
  const tdPattern = document.createElement('td');
  tdPattern.className = 'rule-pattern';
  tdPattern.setAttribute('data-label', 'Pattern');
  const codeElem = document.createElement('code');
  codeElem.textContent = pattern;
  tdPattern.appendChild(codeElem);

  // Group: Chrome's colour as a square, then the name
  const tdCategory = document.createElement('td');
  tdCategory.setAttribute('data-label', 'Group');
  const group = document.createElement('span');
  group.className = 'rule-group';
  const colorMark = document.createElement('span');
  colorMark.className = 'gmark';
  colorMark.style.backgroundColor = getChromeColorHex(rule.color);
  colorMark.setAttribute('aria-hidden', 'true');
  const groupName = document.createElement('span');
  groupName.textContent = String(rule.category ?? '');
  const colorName = document.createElement('span');
  colorName.className = 'visually-hidden';
  colorName.textContent = `, ${rule.color || 'blue'}`;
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
  const key = ruleKey(rule);
  for (const [action, label] of [['edit', 'Edit'], ['remove', 'Remove']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lnk lnk-quiet rule-act';
    button.textContent = label;
    button.setAttribute('aria-label', `${label} rule for ${pattern}`);
    button.dataset.action = action;
    button.dataset.key = key;
    tdAction.appendChild(button);
  }

  tr.append(tdPattern, tdCategory, tdStatus, tdAction);
  return tr;
}

/** Safe DOM rendering of the rules table (no innerHTML, so no DOM XSS). Unchanged rows are kept. */
function renderRules(rules) {
  noRulesMsg.classList.toggle('hidden', cachedRules.length !== 0);
  noRuleMatches.classList.toggle('hidden', cachedRules.length === 0 || rules.length !== 0);
  document.getElementById('rulesTable')?.classList.toggle('hidden', rules.length === 0);

  const wanted = rules.map(rule => {
    const state = ruleStates.get(rule) || { active: false, detail: '' };
    const signature = JSON.stringify([rule.pattern, rule.category, rule.color, state.active, ruleStateDetail(state)]);
    const key = ruleKey(rule);
    let entry = ruleRows.get(key);
    if (!entry || entry.signature !== signature) {
      entry = { signature, tr: buildRuleRow(rule, state) };
      ruleRows.set(key, entry);
    }
    return entry.tr;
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
  const rule = ruleByKey.get(button.dataset.key);
  if (!rule) return;
  if (button.dataset.action === 'edit') {
    startRuleEdit(rule);
    return;
  }
  clearRulesNotice();
  await LearningCache.deleteRule(rule.pattern);
  showToast(`Deleted rule for ${rule.pattern}`);
  await loadLearnedRules();
});

/** A Chrome tab group colour as the theme's token (tokens.css), so badges follow light and dark. */
function getChromeColorHex(color) {
  const known = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  return `var(--group-${known.includes(color) ? color : 'blue'})`;
}

// Search / Filter rules
function filterRules() {
  const query = searchRulesInput.value.toLowerCase();
  renderRules(cachedRules.filter(rule =>
    rule.pattern.toLowerCase().includes(query) || rule.category.toLowerCase().includes(query)
  ));
}

searchRulesInput.addEventListener('input', filterRules);

const newRuleColorMark = document.getElementById('newRuleColorMark');
function renderNewRuleColor() {
  if (newRuleColorMark) newRuleColorMark.style.backgroundColor = getChromeColorHex(newRuleColor.value);
}
newRuleColor.addEventListener('change', renderNewRuleColor);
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
/** The stored pattern being edited, or null when the form adds a rule. */
let editingPattern = null;

function hideReplacePrompt() {
  ruleReplace?.classList.add('hidden');
  if (ruleReplaceText) ruleReplaceText.textContent = '';
}

/** Show, before saving, whether the pattern can match and whether the name will be shortened. */
function renderRuleFormHints() {
  const typed = newRulePattern.value.trim();
  if (!typed) {
    newRulePatternStatus.textContent = '';
  } else {
    const checked = LearningCache.normaliseRule({ pattern: typed, category: 'x', color: 'blue' });
    if (!checked.rule) newRulePatternStatus.textContent = checked.error;
    else {
      const assessed = LearningCache.assessPattern(checked.rule.pattern);
      // Nothing is stored yet, so the text names the button that saves it.
      const preview = checked.rule.pattern === editingPattern?.toLowerCase() ? ''
        : `Will be saved as “${checked.rule.pattern}” when you choose ${editingPattern === null ? 'Add rule' : 'Save changes'}. `;
      newRulePatternStatus.textContent = assessed.ok ? `${preview}Foldnex can match this pattern.` : assessed.message;
    }
  }
  const name = newRuleCategory.value.trim();
  newRuleCategoryStatus.textContent = name.length > MAX_CATEGORY
    ? `${name.length} characters. Only the first ${MAX_CATEGORY} are kept: “${name.slice(0, MAX_CATEGORY).trim()}”.` : '';
}

function resetRuleForm() {
  editingPattern = null;
  newRulePattern.value = '';
  newRuleCategory.value = '';
  newRuleColor.value = 'blue';
  renderNewRuleColor();
  addRuleTitle.textContent = 'Add a rule';
  btnAddRule.textContent = 'Add rule';
  btnCancelRuleEdit.classList.add('hidden');
  hideReplacePrompt();
  if (addRuleStatus) setOutcome(addRuleStatus, '');
  renderRuleFormHints();
}

function startRuleEdit(rule) {
  clearRulesNotice();
  hideReplacePrompt();
  if (addRuleStatus) setOutcome(addRuleStatus, '');
  editingPattern = rule.pattern;
  newRulePattern.value = rule.pattern;
  newRuleCategory.value = rule.category;
  newRuleColor.value = rule.color || 'blue';
  renderNewRuleColor();
  addRuleTitle.textContent = 'Edit a rule';
  btnAddRule.textContent = 'Save changes';
  btnCancelRuleEdit.classList.remove('hidden');
  renderRuleFormHints();
  newRulePattern.focus();
  newRulePattern.scrollIntoView?.({ block: 'center' });
}

async function saveRuleForm(confirmedReplace = false) {
  const rawPattern = newRulePattern.value.trim();
  const rawCategory = newRuleCategory.value.trim();
  const color = newRuleColor.value;
  const editing = editingPattern;

  clearRulesNotice();
  hideReplacePrompt();
  if (addRuleStatus) setOutcome(addRuleStatus, '');
  const checked = LearningCache.normaliseRule({ pattern: rawPattern, category: rawCategory, color });
  if (!checked.rule) {
    if (addRuleStatus) setOutcome(addRuleStatus, checked.error, true);
    showToast(checked.error, 'error');
    return;
  }
  const { pattern } = checked.rule;
  const assessed = LearningCache.assessPattern(pattern);
  if (!assessed.ok) {
    if (addRuleStatus) setOutcome(addRuleStatus, `Rule not saved. ${assessed.message}`, true);
    return;
  }

  // A different record with the same normalised pattern is only replaced on request.
  const stored = await LearningCache.getRules();
  const clash = stored.find(rule => rule.pattern.toLowerCase() === pattern
    && rule.pattern.toLowerCase() !== editing?.toLowerCase());
  if (clash && !confirmedReplace) {
    ruleReplaceText.textContent = `A rule for “${clash.pattern}” already sends tabs to “${clash.category}”. Replace it with “${checked.rule.category}”?`;
    ruleReplace.classList.remove('hidden');
    return;
  }

  const result = await LearningCache.applyRules([{ pattern: rawPattern, category: rawCategory, color }],
    editing === null ? {} : { replacePattern: editing });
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
  showToast(editing !== null ? `Rule for "${pattern}" updated.` : clash ? `Rule for "${pattern}" replaced.` : `Rule saved for "${pattern}"!`, 'success');
  await loadLearnedRules();
}

btnAddRule.addEventListener('click', () => saveRuleForm(false));
document.getElementById('btnConfirmReplace')?.addEventListener('click', () => saveRuleForm(true));
document.getElementById('btnKeepExisting')?.addEventListener('click', hideReplacePrompt);
btnCancelRuleEdit.addEventListener('click', () => {
  resetRuleForm();
  newRulePattern.focus();
});
newRulePattern.addEventListener('input', () => { hideReplacePrompt(); renderRuleFormHints(); });
newRuleCategory.addEventListener('input', () => { hideReplacePrompt(); renderRuleFormHints(); });

// Clear All Rules
btnClearRules.addEventListener('click', async () => {
  const count = (await LearningCache.getRules()).length;
  if (confirm(`Clear ${plural(count, 'saved rule')} and all grouping memory (remembered windows, group renames and cached results) on this device? This cannot be undone.`)) {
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
  showToast('Rules exported!');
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
      const result = await LearningCache.applyRules(entries);
      if (result.stale) {
        showRulesNotice('Import stopped: rules were cleared while importing. Nothing was saved.', 'error');
        await loadLearnedRules();
        return;
      }
      if (result.added || result.updated) await ExactResultCache.clear();
      await loadLearnedRules();
      Object.assign(result, countAlteredRules(entries));
      const refused = result.invalid || result.repeated || result.unprocessed;
      const altered = result.shortened || result.recoloured;
      showRulesNotice(describeRuleBatch(result, refused ? 'Import incomplete' : altered ? 'Import finished with changes' : 'Import finished'),
        refused || altered ? 'warning' : 'success');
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
  if (areaName === 'sync') {
    if (changes.provider) {
      const newProv = resolveProvider(changes.provider.newValue);
      // This page's own save coming back leaves a draft that was opened meanwhile.
      const keepsDraft = newProv === savedProvider && pendingCloudProvider && pendingCloudProvider !== newProv;
      savedProvider = newProv;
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
  const openaiRequested = location.hash === '#openai';
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  activateSettingsTab(document.getElementById('nav-providers'), { resetScroll: false });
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

// Initial boot
document.addEventListener('DOMContentLoaded', async () => {
  renderShortcuts().catch(() => {});
  // Returning from chrome://extensions/shortcuts shows the new assignment.
  window.addEventListener('focus', () => { renderShortcuts().catch(() => {}); });
  // The sidebar shows the installed version; the HTML holds the same text as a fallback.
  const version = chrome.runtime?.getManifest?.()?.version;
  const versionLabel = document.getElementById('appVersion');
  if (version && versionLabel) versionLabel.textContent = `Foldnex ${version}`;
  try {
    await loadSettings();
  } catch (error) {
    console.warn('[Foldnex] Settings could not be loaded; keeping the engine chooser available.', error);
    // No engine is marked as chosen here: the saved one may be unknown, and a
    // radio that is already checked fires no change, so its row could not be chosen.
    return;
  }
  await openEngineSection().catch(error => console.warn('[Foldnex] Could not open the engine section.', error));
});
