/**
 * Foldnex - Options & Settings Controller
 */

import { ExactResultCache, LearningCache, MAX_RULE_CATEGORY_LENGTH } from '../src/cache-engine.js';
import { CHROME_GROUP_COLORS } from '../src/group-policy.js';
import { describeCommand } from '../src/shortcuts.js';
import {
  DEFAULT_PROVIDER,
  PROVIDER_CATALOG,
  OLLAMA_TOKEN_SERVER_KEY,
  classifyProviderFailure,
  planReasoningEffort,
  isOpenAIResponsesOnlyModel,
  ANTHROPIC_PROFILE_KEY,
  anthropicStoredProfile,
  clearAnthropicCatalogProfiles,
  publishAnthropicCatalogProfiles,
  providerHost,
  hasProviderHostAccess,
  ollamaServer,
  ollamaTokenServer,
  requestProviderHostAccess,
  listProviderModels,
  planWindowWithCloud,
  providerSettingKey,
  resolveProvider,
  resolveProviderEndpoint,
  sendsPlanRequest,
  sendsTabData,
  setupAnswerFor
} from '../src/ai-engine.js';
import { enforcePlan } from '../src/planner.js';
import {
  ENGINE_HERE_KEY, choiceMovedOn, engineToConfirm, hasOpenaiProfile, loadSettings as loadSavedSettings, readEngineChoice,
  saveEngineChoice, saveGroupingStrategy, saveProviderSecrets, settingsHere
} from '../src/settings.js';
import { describeQualityCode, normaliseQuality } from '../src/run-quality.js';
import {
  describeAutoGroup, describeEngineElsewhere, describeToolbar, describeQualityStatus, describeRunFallback, describeRunOutcome,
  describeRunRequest, describeRunSource, describeRunTime, describeServiceTiers
} from '../src/effective-behaviour.js';
import { PROVIDER_USAGE_KEY, readProviderUsageSummary, clearProviderUsage } from '../src/provider-usage.js';
import { OLLAMA_ORIGINS_SETTING } from '../src/result-text.js';
import { clearRunRecord, RUN_CLEARED_KEY } from '../src/run-record.js';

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
const panelCompatibleDetails = document.getElementById('panel-compatible-details');
const panelOfflineDetails = document.getElementById('panel-offline-details');

// The one form of every engine that sends a request
const compatibleModelFull = document.getElementById('compatibleModelFull');
const compatibleTestStatus = document.getElementById('compatibleTestStatus');
const compatibleSaveStatus = document.getElementById('compatibleSaveStatus');
const geminiKeyHelp = document.getElementById('geminiKeyHelp');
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
const fixedAddressRow = document.getElementById('fixedAddressRow');
const ollamaAddressSection = document.getElementById('ollamaAddressSection');
const ollamaBaseUrl = document.getElementById('ollamaBaseUrl');
const btnDefaultOllamaAddress = document.getElementById('btnDefaultOllamaAddress');
const compatibleModelNote = document.getElementById('compatibleModelNote');
const compatibleBaseUrlNote = document.getElementById('compatibleBaseUrlNote');
const openaiOAuthToken = document.getElementById('openaiOAuthToken');
const oauthSection = document.getElementById('oauthSection');
const btnToggleCompatibleKey = document.getElementById('btnToggleCompatibleKey');
const btnSaveCompatible = document.getElementById('btnSaveCompatible');
const btnTestCompatible = document.getElementById('btnTestCompatible');

// What Settings says about the engine in use, and the keys saved for any engine
const engineNotice = document.getElementById('engineNotice');
const engineNoticeText = document.getElementById('engineNoticeText');
const btnEngineNotice = document.getElementById('btnEngineNotice');
const savedKeys = document.getElementById('savedKeys');
const savedKeysList = document.getElementById('savedKeysList');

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

/** The stored rules as the list shows them: { key, rule, state, detail, row, pattern, category }. */
let ruleEntries = [];
/** The colour of a group named in those rules, or null. */
let listedColour = LearningCache.groupColours([]);

const hostAccessDenied = provider => `Chrome did not allow access to ${providerHost(provider)}, so cleanups run locally and nothing is sent. Save or Test connection asks again.`;
const OLLAMA_ADDRESS_REFUSED = 'Use an address on this computer that starts with http://, such as http://localhost:11434/v1, with no credentials, query or fragment.';
let selectedCompatibleProvider = 'openai';
// Engine whose settings are shown; differs from the saved one only while a cloud engine waits for a key.
let panelProvider = DEFAULT_PROVIDER;
let savedProvider = DEFAULT_PROVIDER;
let pendingCloudProvider = null;
// The draft began with a choice in the list, not with Cloud setup: another choice ends it.
let pendingDirectChoice = false;
let savedOllamaBaseUrl = '';
// The saved engine and strategy, and what was chosen on this computer (ENGINE_HERE_KEY).
// savedProvider follows from them: the engine that cleanups use here.
let savedChoice = {};
// Counts the choices made on this page: what an older one finds out late says nothing about a newer one.
let choiceRevision = 0;
// An engine chosen here that Chrome saved without the record of this computer.
let unnotedEngine = null;
// 'loading', then 'read' or 'failed'. Until they are read, nothing on the page
// is presented as saved.
let settingsState = 'loading';
// Whether savedProvider is known, from storage or from a choice made here.
let engineKnown = false;
let catalogRevision = 0;
// The model list last asked for: { revision, context, controller, state, afterGrant, done }.
// `state` is 'running', then 'listed', 'refused' (Chrome's access is missing) or 'failed'.
let catalogRefresh = null;
// The connection revision of the Test connection run in flight (null when none).
let compatibleTestRevision = null;
let connectionRevision = 0;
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
const SETTINGS_UNREAD = 'Saved settings could not be read, so this form stays closed and nothing is overwritten. Try again.';
let savingPriority = null;
const MODEL_UNLOAD_VALUES = ['immediately', '2m', '5m', '15m', '60m', 'never'];
const OLLAMA_BASE_URL_KEY = providerSettingKey('ollama', 'baseUrl');
const OLLAMA_TOKEN_KEY = providerSettingKey('ollama', 'apiKey');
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
  if (shortened) altered.push(`${plural(shortened, 'name')} shortened to ${MAX_RULE_CATEGORY_LENGTH} characters`);
  if (recoloured) altered.push(`${plural(recoloured, 'unknown colour')} replaced`);
  if (keptColours) altered.push(`${plural(keptColours, 'rule')} took the colour your group already has`);
  return altered.length ? ` Changed: ${altered.join(', ')}.` : '';
}

/** Count what the accepted entries of a file lost, and the ones no address can match. */
function countAlteredRules(entries) {
  const altered = { shortened: 0, recoloured: 0, unmatched: 0 };
  for (const entry of entries) {
    const { rule } = LearningCache.normaliseRule(entry);
    if (entry.category.trim().length > MAX_RULE_CATEGORY_LENGTH) altered.shortened++;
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
 * `differing` would replace a stored rule (`saved`), and the rest changes nothing. `recoloured`
 * holds the fresh entries that took the colour of their group, and `order` the
 * fresh and differing ones as they follow each other in the file.
 */
function compareImport(entries, stored) {
  const saved = new Map(stored.map(rule => [ruleKey(rule), rule]));
  const groupColour = LearningCache.groupColours(stored);
  const seen = new Set();
  const plan = { fresh: [], differing: [], recoloured: new Set(), order: [], same: 0, repeated: 0 };
  for (const entry of entries) {
    const { rule } = LearningCache.normaliseRule(entry);
    if (!rule) { plan.fresh.push(entry); continue; }
    if (seen.has(rule.pattern)) { plan.repeated++; continue; }
    seen.add(rule.pattern);
    const current = saved.get(rule.pattern);
    if (current) {
      // Only a colour that the file changes within the same group may change the
      // group; otherwise the group keeps its colour, also for a rule that joins it.
      const group = groupColour(rule.category);
      const joins = String(current.category ?? '').trim().toLowerCase() !== rule.category.toLowerCase();
      const recolours = !joins && knownColour(entry.color) !== (current.color || 'blue');
      const taken = group && !recolours ? { ...entry, color: group } : entry;
      const changes = describeRuleChange(current, joins ? taken : entry, rule.category);
      if (changes) {
        plan.differing.push({ entry: taken, original: entry, saved: current, pattern: rule.pattern, changes });
        plan.order.push(taken);
      } else plan.same++;
      continue;
    }
    // A group has one colour, so a new rule for a group that exists takes that
    // colour instead of changing the rules already there.
    const used = groupColour(rule.category);
    const taken = used ? { ...entry, color: used } : entry;
    if (used && entry.color && knownColour(entry.color) !== used) plan.recoloured.add(taken);
    plan.fresh.push(taken);
    plan.order.push(taken);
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

// The engine list is one radio group, shown in these sections.
const PROVIDER_GROUPS = [
  { id: 'providerGroupLocal', title: 'On this device', section: 'device' },
  { id: 'providerGroupCloud', title: 'Advanced cloud providers', section: 'cloud' },
  { id: 'providerGroupServer', title: 'Advanced · your own server', section: 'server' }
];

function providerSection(provider) {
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
    const section = document.createElement('div');
    section.className = 'provider-group';
    section.setAttribute('role', 'group');
    section.setAttribute('aria-labelledby', group.id);
    const heading = document.createElement('span');
    heading.className = 'provider-group-title';
    heading.id = group.id;
    heading.textContent = group.title;
    const rows = document.createElement('div');
    rows.className = 'provider-group-rows';

    Object.entries(PROVIDER_CATALOG).forEach(([id, provider]) => {
      if (providerSection(provider) !== group.section) return;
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
  if (provider === 'offline') return panelOfflineDetails;
  return sendsPlanRequest(provider) ? panelCompatibleDetails : null;
}

function syncProviderSelector(provider) {
  const config = PROVIDER_CATALOG[provider];
  if (!config) return;
  providerSelectorName.textContent = config.name;
  providerSelectorDescription.textContent = config.description;
  providerSelectorName.title = config.name;
  providerSelectorDescription.title = config.description;
  providerSelectorMode.textContent = config.mode === 'local' ? 'Local' : config.local ? 'Your server' : 'Advanced';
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
 * and each engine that sends a request also needs Chrome's access to its host.
 */
async function refreshEngineStatuses() {
  const orElse = (read, fallback) => read.catch(() => fallback);
  const allowed = {};
  const [stored, storedSync] = await Promise.all([
    orElse(chrome.storage.local.get(CREDENTIAL_NAMES), null),
    orElse(chrome.storage.sync.get(['openaiModel']), {}),
    ...Object.keys(PROVIDER_CATALOG).map(async id => {
      allowed[id] = await orElse(hasProviderHostAccess(id, id === 'ollama' ? savedOllamaBaseUrl : ''), false);
    })
  ]);
  for (const [id, config] of Object.entries(PROVIDER_CATALOG)) {
    if (!stored) {
      engineStatuses[id] = null;
      continue;
    }
    const hasKey = credentialNames(id).some(name => stored[name]);
    let status;
    if (config.mode === 'local') status = { word: 'Ready', tone: 'st-ok' };
    else if (config.keyOptional) {
      status = hasKey || savedProvider === id || (id === 'ollama' && savedOllamaBaseUrl)
        ? { word: 'Configured', tone: 'st-ok' } : settingsState === 'read' ? { word: 'Not set up', tone: 'st-n' } : null;
      // The same resolver the popup and the request path use: a refused address is not used.
      if (id === 'ollama' && status?.tone === 'st-ok' && !ollamaAddressAccepted(savedOllamaBaseUrl)) {
        status = { word: 'Address refused', tone: 'st-warn' };
      } else if (status?.tone === 'st-ok' && !allowed[id]) status = { word: 'Access needed', tone: 'st-warn' };
    } else if (!hasKey) {
      status = savedProvider === id ? { word: 'Key missing', tone: 'st-warn' } : { word: 'Not set up', tone: 'st-n' };
    } else if (id === 'openai' && storedSync.openaiModel && isOpenAIResponsesOnlyModel(storedSync.openaiModel)) {
      status = { word: 'Model unsupported', tone: 'st-warn' };
    } else if (!allowed[id]) status = { word: 'Access needed', tone: 'st-warn' };
    else status = { word: 'Configured', tone: 'st-ok' };
    engineStatuses[id] = status;
  }
  for (const [id, element] of engineStatusElements) setStatusWord(element, engineStatuses[id]);
  if (stored) renderSavedKeys(stored);
  renderFigures();
}

/** The names under which an engine's credentials are stored: its key and, for OpenAI, a bearer token. */
function credentialNames(provider) {
  return [providerSettingKey(provider, 'apiKey'), ...(provider === 'openai' ? ['openaiOAuthToken'] : [])];
}
const KEY_ENGINES = Object.keys(PROVIDER_CATALOG).filter(sendsPlanRequest);
const CREDENTIAL_NAMES = KEY_ENGINES.flatMap(credentialNames);

let listedKeys = '';
/** The engines with a saved key, each with a button that removes it without choosing that engine. */
function renderSavedKeys(stored) {
  const engines = KEY_ENGINES.filter(id => credentialNames(id).some(name => stored[name]));
  // An unchanged list keeps its buttons, and with them the focus.
  if (engines.join() === listedKeys) return;
  listedKeys = engines.join();
  savedKeysList.replaceChildren(...engines.map(id => {
    const { name } = PROVIDER_CATALOG[id];
    const row = document.createElement('li');
    row.className = 'saved-key';
    const label = document.createElement('span');
    label.textContent = name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'lnk lnk-danger';
    remove.textContent = 'Remove saved key';
    remove.setAttribute('aria-label', `Remove saved key: ${name}`);
    remove.addEventListener('click', () => removeSavedKey(id));
    row.append(label, remove);
    return row;
  }));
  savedKeys.classList.toggle('hidden', engines.length === 0);
}

/** An empty value is stored, not nothing, so that an old synced copy of the key cannot come back. */
async function removeSavedKey(provider) {
  const { name } = PROVIDER_CATALOG[provider];
  if (!confirm(`Remove the saved ${name} key from this computer?`)) return;
  try {
    await saveProviderSecrets(Object.fromEntries(credentialNames(provider).map(key => [key, ''])));
  } catch {
    showToast(`Could not remove the ${name} key. Try again.`, 'error');
    return;
  }
  showToast(`The saved ${name} key was removed.`);
  await refreshEngineStatuses();
  const next = engineNotice.classList.contains('hidden') ? savedKeysList.querySelector('button') : btnEngineNotice;
  next?.focus();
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
  renderReadFailure();
  renderEngineTags();
  renderEngineNotice();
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
  setFigure('figStrategy', strategy === 'site' ? 'By site category' : 'By task');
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
    // After a switch that could be neither saved nor read back, the engine is still known.
    parts.push(`Saved settings could not be read, so this page cannot show ${engineKnown ? '' : 'the active engine or '}what is switched on. Cleanups keep using what is saved.`);
  }
  if (rulesFailed) parts.push('Saved rules could not be read, so the list may be missing or out of date. No rule was deleted.');
  const text = document.getElementById('readFailureText');
  // Drawn often: the same text again would be announced again.
  if (text.textContent !== parts.join(' ')) text.textContent = parts.join(' ');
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
    if (sendsPlanRequest(provider)) {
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
 * head, and optionally move focus to its settings (an engine choice, deep
 * links from the popup).
 */
function showSelectedEngine(provider, { focusDetails = false } = {}) {
  syncProviderSelector(provider);
  renderFigures();
  if (focusDetails) focusProviderDetails(provider);
}

const modelUi = {
  input: compatibleModel,
  options: compatibleModelOptions,
  custom: compatibleCustomModel,
  full: compatibleModelFull,
  status: compatibleModelsStatus,
  button: btnRefreshCompatibleModels
};

function catalogProviderCurrent(provider) {
  return panelProvider === provider && selectedCompatibleProvider === provider;
}

/**
 * The address a request of the shown form uses. Only Ollama has one that can be
 * edited (checked by resolveProviderEndpoint before any request); every other
 * engine always uses its own, whatever Sync holds.
 */
function formEndpoint(provider) {
  const config = PROVIDER_CATALOG[provider];
  return provider === 'ollama' ? ollamaBaseUrl.value.trim() || config.baseUrl : config.baseUrl;
}

/** Whether a token is saved, but for another server than the one the address in the form leads to. */
function tokenIsElsewhere() {
  return Boolean(storedFields[OLLAMA_TOKEN_KEY]) && storedFields[OLLAMA_TOKEN_SERVER_KEY] !== ollamaServer(ollamaBaseUrl.value);
}

/** What is saved for a field of the shown form. An Ollama token is saved for one server only. */
function storedValue(key) {
  return key === OLLAMA_TOKEN_KEY && tokenIsElsewhere() ? '' : storedFields[key];
}

/** Show the saved token only beside an address of its own server; a token that the person typed stays. Tells whether the field changed. */
function keepTokenWithItsServer() {
  const token = storedValue(OLLAMA_TOKEN_KEY);
  if (fieldEdits.has(OLLAMA_TOKEN_KEY) || compatibleApiKey.value === token) return false;
  compatibleApiKey.value = token;
  return true;
}

/** Beside the Ollama form: an address that cannot be used, or a token that was taken out with it. */
function renderEndpointNote(provider) {
  let note = '';
  if (provider === 'ollama') {
    if (!ollamaAddressAccepted(ollamaBaseUrl.value)) {
      note = fieldEdits.has(OLLAMA_BASE_URL_KEY) ? OLLAMA_ADDRESS_REFUSED
        : `The saved address is not used, so cleanup runs locally with Offline smart mode. ${OLLAMA_ADDRESS_REFUSED}`;
    } else if (tokenIsElsewhere()) {
      note = `The saved token is for ${storedFields[OLLAMA_TOKEN_SERVER_KEY]}, so it is not sent to this address. Save removes it.`;
    }
  }
  compatibleBaseUrlNote.textContent = note;
  compatibleBaseUrlNote.classList.toggle('hidden', !note);
}

/** The person finished editing the Ollama address, or took the default one. */
function ollamaAddressEdited() {
  keepTokenWithItsServer();
  clearOutcomes('ollama');
  renderEndpointNote('ollama');
}

// These request snapshots stay in this page's memory. Credentials never enter
// model catalog storage, diagnostics, or UI messages.
function catalogContext(provider) {
  return {
    provider,
    apiKey: compatibleApiKey.value.trim() || (provider === 'openai' ? openaiOAuthToken.value.trim() : ''),
    baseUrl: formEndpoint(provider)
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
  setOutcome(compatibleTestStatus, '');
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

/** The fields of an engine's form, by the storage key that each one fills. */
function formFields(provider) {
  return {
    [providerSettingKey(provider, 'apiKey')]: compatibleApiKey,
    [providerSettingKey(provider, 'model')]: compatibleModel,
    ...(provider === 'openai' ? { openaiOAuthToken } : {}),
    ...(provider === 'ollama' ? { [OLLAMA_BASE_URL_KEY]: ollamaBaseUrl } : {})
  };
}

function formLoaded(provider) {
  return compatibleLoaded && selectedCompatibleProvider === provider;
}

/** An empty model field stands for the engine's default model, an empty address for Ollama's own. */
function withDefault(provider, key, value) {
  if (value) return value;
  if (key === OLLAMA_BASE_URL_KEY) return PROVIDER_CATALOG.ollama.baseUrl;
  return key === providerSettingKey(provider, 'model') ? PROVIDER_CATALOG[provider].defaultModel || '' : '';
}

/** Note which fields of a filled form differ from what is stored. */
function noteEdits(provider) {
  if (!formLoaded(provider)) return;
  for (const [key, input] of Object.entries(formFields(provider))) {
    const value = input.value.trim();
    if (withDefault(provider, key, value) === withDefault(provider, key, storedValue(key))) fieldEdits.delete(key);
    else fieldEdits.set(key, { value, base: fieldEdits.get(key)?.base ?? storedFields[key] });
  }
}

function hasEdits(provider) {
  return Object.keys(formFields(provider)).some(key => fieldEdits.has(key));
}

/** Beside Save: whether the form has edits, and whether what they replace was changed elsewhere meanwhile. */
function renderUnsaved(provider) {
  const conflict = Object.keys(formFields(provider)).some(key => fieldEdits.has(key) && fieldEdits.get(key).base !== storedFields[key]);
  setOutcome(compatibleSaveStatus,
    conflict ? 'Not saved. The saved value was changed elsewhere meanwhile; Save replaces it with yours.'
      : hasEdits(provider) ? 'Not saved.' : '', conflict);
}

/** Fill a form from storage; edits made earlier on this page go back into their fields. */
function fillForm(provider, settings) {
  for (const [key, input] of Object.entries(formFields(provider))) {
    storedFields[key] = (Object.hasOwn(reportedFields, key) ? reportedFields[key] : settings[key]) || '';
    input.value = fieldEdits.get(key)?.value ?? withDefault(provider, key, storedFields[key]);
  }
  if (provider === 'ollama') {
    storedFields[OLLAMA_TOKEN_SERVER_KEY] = reportedFields[OLLAMA_TOKEN_SERVER_KEY] ?? ollamaTokenServer(settings);
    keepTokenWithItsServer();
  }
}

/** The form's values as Save stores them, and the ones among them that storage does not hold yet. */
function formValues(provider) {
  const values = {};
  const changed = {};
  for (const [key, input] of Object.entries(formFields(provider))) {
    values[key] = withDefault(provider, key, input.value.trim());
    // A saved token of another server is replaced too, also by the same text or by none.
    if (values[key] !== storedFields[key] || values[key] !== storedValue(key)) changed[key] = values[key];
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
 * one keeps its text and the form says so. Models and the
 * Ollama address are synced and keys stay on this device: an older version elsewhere can still sync a key, which is not ours.
 */
function followStoredFields(changes, areaName) {
  for (const provider of Object.keys(PROVIDER_CATALOG)) {
    if (!sendsPlanRequest(provider)) continue;
    const fields = formFields(provider);
    const reported = [...Object.keys(fields), ...(provider === 'ollama' ? [OLLAMA_TOKEN_SERVER_KEY] : [])].filter(key => changes[key]
      && areaName === ([providerSettingKey(provider, 'model'), OLLAMA_BASE_URL_KEY].includes(key) ? 'sync' : 'local'));
    for (const key of reported) reportedFields[key] = changes[key].newValue;
    const changed = reported.filter(key => Object.hasOwn(storedFields, key)
      && (changes[key].newValue || '') !== storedFields[key]);
    if (!changed.length) continue;
    noteEdits(provider);
    // A token that is typed but not saved is for the address beside it, so that address stays with it.
    if (changed.includes(OLLAMA_BASE_URL_KEY) && fieldEdits.get(OLLAMA_TOKEN_KEY)?.value && !fieldEdits.has(OLLAMA_BASE_URL_KEY)) {
      const base = storedFields[OLLAMA_BASE_URL_KEY];
      fieldEdits.set(OLLAMA_BASE_URL_KEY, { value: withDefault(provider, OLLAMA_BASE_URL_KEY, base), base });
    }
    const followed = [];
    for (const key of changed) {
      storedFields[key] = changes[key].newValue || '';
      const edit = fieldEdits.get(key);
      if (edit && writingFields[key] === storedFields[key]) edit.base = storedFields[key];
      const shown = withDefault(provider, key, storedFields[key]);
      if (edit || !fields[key] || !formLoaded(provider) || withDefault(provider, key, fields[key].value.trim()) === shown) continue;
      fields[key].value = shown;
      followed.push(key);
    }
    if (provider === 'ollama' && formLoaded(provider) && keepTokenWithItsServer()) followed.push(OLLAMA_TOKEN_KEY);
    noteEdits(provider);
    if (!formLoaded(provider)) continue;
    if (followed.includes(providerSettingKey(provider, 'model'))) {
      syncModelPicker();
      renderReasoning(provider, fields[providerSettingKey(provider, 'model')].value);
    }
    if (followed.some(key => key !== providerSettingKey(provider, 'model'))) invalidateModelCatalog(provider);
    if (provider === 'ollama') renderEndpointNote(provider);
    if (followed.length) setOutcome(compatibleTestStatus, '');
    // While a Save runs, its own result follows.
    if (!compatibleSaving) renderUnsaved(provider);
  }
}

// A key is sent in a request header, which takes printable characters only; a
// copied key can hold an invisible space or the ellipsis of a shortened display.
const KEY_DAMAGED = 'The key contains a character that a key cannot have. Copy it again.';
const keyUsable = key => /^[\x21-\x7e]*$/.test(key);

// About what the closed model list shows of an ID in its narrowest place.
const LISTED_MODEL_FITS = 28;

/** A listed model ID that the closed list cuts off is written out beneath it; it is the tooltip of both controls. */
function syncModelReadout() {
  const id = modelUi.input.value.trim();
  modelUi.full.textContent = id;
  modelUi.full.classList.toggle('hidden', modelUi.options.value !== id || id.length <= LISTED_MODEL_FITS);
  modelUi.options.title = id;
  modelUi.input.title = id;
}

/** Point the list at the model in the field, or at Custom model with its field open. */
function syncModelPicker() {
  const selected = modelUi.input.value.trim();
  const listed = Boolean(selected) && Array.from(modelUi.options.children).some(option => option.value === selected);
  modelUi.options.value = listed ? selected : '';
  modelUi.custom.classList.toggle('hidden', listed);
  syncModelReadout();
}

/** Keep the selector's last list visible; only a genuine connection change empties it. */
function ensureCustomEntryRoute() {
  if (modelUi.options.children.length <= 1) modelUi.custom.classList.remove('hidden');
}

const renderedModelLists = new Map();

function renderModelOptions(provider, models, fetchedAt = 0) {
  if (!catalogProviderCurrent(provider)) return;
  // An identical list keeps its option elements; otherwise the new list is
  // built off-document and published in one step.
  const listKey = JSON.stringify(models);
  if (renderedModelLists.get(provider) !== listKey || modelUi.options.children.length !== models.length + 1) {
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
    modelUi.options.replaceChildren(fragment);
    renderedModelLists.set(provider, listKey);
  }
  syncModelPicker();
  if (!models.length) return;
  const age = fetchedAt ? ` · updated ${new Date(fetchedAt).toLocaleString('en-GB')}` : '';
  modelUi.status.classList.remove('is-warning');
  modelUi.status.textContent = `${models.length} model${models.length === 1 ? '' : 's'} from the provider${age}. Choose one or enter a custom ID; your model changes only when you save. A listed model can still fail a cleanup.`;
}

const KEYLESS_CATALOGUE = 'Add a key to load the provider’s live catalogue.';

/** Whether an engine lists its models only with a key, and the form has none. */
function catalogNeedsKey(provider) {
  const config = PROVIDER_CATALOG[provider];
  return !config.keyOptional && !config.modelListKeyOptional && !catalogContext(provider).apiKey;
}

function invalidateModelCatalog(provider) {
  if (!sendsPlanRequest(provider)) return;
  catalogRevision++;
  // Nobody waits for the old list any more, nor for its further pages.
  catalogRefresh?.controller.abort();
  connectionRevision++;
  // Profiles listed for the old connection (key) are not the new one's.
  if (provider === 'anthropic') clearAnthropicCatalogProfiles();
  if (!catalogProviderCurrent(provider)) return;
  renderModelOptions(provider, []);
  modelUi.button.disabled = false;
  modelUi.button.textContent = 'Refresh models';
  modelUi.status.classList.remove('is-warning');
  modelUi.status.textContent = catalogNeedsKey(provider) ? KEYLESS_CATALOGUE : 'Catalogue needs refresh for the current connection settings.';
  setOutcome(compatibleTestStatus, '');
  btnTestCompatible.textContent = 'Test connection';
  btnTestCompatible.disabled = provider === 'openai' && isOpenAIResponsesOnlyModel(modelUi.input.value.trim() || PROVIDER_CATALOG[provider].defaultModel);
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
  if (!sendsPlanRequest(provider) || !catalogProviderCurrent(provider)) return false;
  if (!compatibleLoaded) return false;

  const revision = ++catalogRevision;
  catalogRefresh?.controller.abort();
  const context = catalogContext(provider);
  const isCurrent = () => catalogRevision === revision && catalogContextCurrent(context);
  // A form without a key is an empty form, not a failed one: nothing is asked.
  // A damaged key could not be sent at all.
  const damaged = !keyUsable(context.apiKey);
  if (damaged || catalogNeedsKey(provider)) {
    modelUi.button.disabled = false;
    modelUi.button.textContent = 'Refresh models';
    modelUi.status.classList.toggle('is-warning', damaged);
    modelUi.status.textContent = damaged ? KEY_DAMAGED : KEYLESS_CATALOGUE;
    ensureCustomEntryRoute();
    return false;
  }
  // Provider-only persistent caches can belong to a different account or
  // endpoint. Catalog GETs always refresh; the selected model and the last
  // list for this same connection stay in place until the answer arrives.

  modelUi.button.disabled = true;
  modelUi.button.textContent = 'Loading…';
  modelUi.status.classList.remove('is-warning');
  modelUi.status.textContent = 'Loading the live model catalogue…';
  const refresh = { revision, context, controller: new AbortController(), state: 'running', afterGrant: false };
  refresh.done = new Promise(resolve => { refresh.settle = state => { refresh.state = state; resolve(); }; });
  catalogRefresh = refresh;
  try {
    let listedProfiles = null;
    const models = await listProviderModels(provider, {
      ...context, signal: refresh.controller.signal, onProfiles: profiles => { listedProfiles = profiles; }
    });
    if (!models.length) throw new Error('The provider returned no models');
    refresh.settle('listed');
    if (!isCurrent()) return false;
    // Only a current request's capabilities become the page's profiles; the effort shown follows them.
    if (listedProfiles) {
      publishAnthropicCatalogProfiles(listedProfiles);
      renderReasoning(provider, modelUi.input.value.trim() || PROVIDER_CATALOG[provider].defaultModel);
    }
    renderModelOptions(provider, models, Date.now());
    if (provider === 'anthropic') {
      // The listing just showed the saved model's capabilities: keep them with the settings.
      const { anthropicModel } = await chrome.storage.sync.get('anthropicModel');
      if (!isCurrent()) return true;
      const saved = anthropicModel || PROVIDER_CATALOG.anthropic.defaultModel;
      await persistAnthropicProfile(saved);
    }
    return true;
  } catch (error) {
    if (refresh.state === 'running') refresh.settle(error?.code === 'permission' ? 'refused' : 'failed');
    if (isCurrent()) {
      // A failed listing (access not allowed, rejected key, no answer) reads as a warning.
      modelUi.status.classList.add('is-warning');
      modelUi.status.textContent = connectionErrorMessage(error, provider, 'Model catalogue request');
      ensureCustomEntryRoute();
    }
    return false;
  } finally {
    if (isCurrent()) {
      modelUi.button.disabled = false;
      modelUi.button.textContent = 'Refresh models';
    }
  }
}

/** The model list that was asked for with the connection in the form, unless a newer change retired it. */
function currentCatalogRefresh() {
  return catalogRefresh?.revision === catalogRevision && catalogContextCurrent(catalogRefresh.context) ? catalogRefresh : null;
}

/**
 * Chrome allowed a host. That helps a list that was refused for want of it, or was
 * never asked for; one that is loading or has answered is not asked for again.
 */
async function refreshAfterGrant() {
  const refresh = currentCatalogRefresh();
  if (refresh) {
    // It may have looked for access just before the grant.
    await refresh.done;
    if (refresh.state !== 'refused' || refresh !== currentCatalogRefresh()) return;
  }
  const listing = refreshModelCatalog(panelProvider);
  const started = currentCatalogRefresh();
  if (started?.state === 'running') started.afterGrant = true;
  await listing;
}

/** Load the models at the end of a click, unless the grant that this click asked for (after revision `since`) did so. */
function refreshAfterClick(provider, since) {
  const refresh = currentCatalogRefresh();
  const served = refresh?.afterGrant && refresh.revision > since && ['running', 'listed'].includes(refresh.state);
  return served ? refresh.done : refreshModelCatalog(provider);
}

/**
 * Every cleanup and connection test sends one effort, chosen by Foldnex for the
 * model (planReasoningEffort). Nobody can choose it, so it is shown as text; a
 * preference that an earlier version stored is left as it is.
 */
function renderReasoning(provider, model) {
  const effort = planReasoningEffort(provider, model);
  const responsesOnly = provider === 'openai' && isOpenAIResponsesOnlyModel(model);
  btnSaveCompatible.disabled = responsesOnly || compatibleSaving || !compatibleLoaded;
  // A test in flight keeps its button disabled whatever the model is.
  btnTestCompatible.disabled = responsesOnly || compatibleTestRevision === connectionRevision;
  compatibleModelNote.classList.toggle('hidden', !responsesOnly);
  compatibleReasoningEffort.textContent = responsesOnly
    ? 'Unavailable in Foldnex'
    : effort ? `${effort[0].toUpperCase()}${effort.slice(1)} · set by Foldnex` : 'Provider default';
  compatibleReasoningHelp.textContent = responsesOnly ? ''
    : effort ? 'Foldnex chooses it for the model, to keep a cleanup fast. Cleanups and connection tests send it.'
      : 'Foldnex sends no effort for this model.';
}

compatibleModel.addEventListener('input', () => {
  clearOutcomes(selectedCompatibleProvider);
  compatibleModelOptions.value = '';
  syncModelReadout();
  renderReasoning(selectedCompatibleProvider, compatibleModel.value.trim());
});
compatibleModelOptions.addEventListener('change', () => {
  const custom = !compatibleModelOptions.value;
  compatibleCustomModel.classList.toggle('hidden', !custom);
  if (custom) compatibleModel.focus();
  else compatibleModel.value = compatibleModelOptions.value;
  clearOutcomes(selectedCompatibleProvider);
  syncModelReadout();
  renderReasoning(selectedCompatibleProvider, compatibleModel.value.trim());
});

// Before the listeners below note the edit and ask for the models, so a token never goes to another server.
ollamaBaseUrl.addEventListener('input', keepTokenWithItsServer);
ollamaBaseUrl.addEventListener('change', ollamaAddressEdited);
btnDefaultOllamaAddress.addEventListener('click', () => {
  ollamaBaseUrl.value = PROVIDER_CATALOG.ollama.baseUrl;
  invalidateModelCatalog('ollama');
  ollamaAddressEdited();
  refreshModelCatalog('ollama');
});

for (const [input, selected] of [
  [compatibleApiKey, () => selectedCompatibleProvider],
  [openaiOAuthToken, () => 'openai'],
  [ollamaBaseUrl, () => 'ollama']
]) {
  // Retire old requests immediately, but fetch only when an edit is committed.
  input.addEventListener('input', () => {
    clearOutcomes(selected());
    invalidateModelCatalog(selected());
  });
  input.addEventListener('change', () => refreshModelCatalog(selected()));
}

/** A form whose saved values could not be read: the button beside the message reads them again. */
function showSettingsUnread() {
  modelUi.button.disabled = false;
  modelUi.button.textContent = 'Try again';
  modelUi.status.classList.add('is-warning');
  modelUi.status.textContent = SETTINGS_UNREAD;
}

async function loadCompatibleProvider(provider) {
  const config = PROVIDER_CATALOG[provider];
  if (!sendsPlanRequest(provider)) return;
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
  geminiKeyHelp.classList.toggle('hidden', provider !== 'gemini_api');
  fixedAddressRow.classList.toggle('hidden', provider === 'ollama');
  ollamaAddressSection.classList.toggle('hidden', provider !== 'ollama');
  compatibleBaseUrlNote.classList.add('hidden');
  setOutcome(compatibleSaveStatus, '');
  setOutcome(compatibleTestStatus, '');
  const loadingFields = [compatibleApiKey, compatibleModel, compatibleModelOptions, openaiOAuthToken, prefOpenaiPriority, ollamaBaseUrl, btnDefaultOllamaAddress];
  loadingFields.forEach(field => { field.disabled = true; });
  btnSaveCompatible.disabled = true;
  btnTestCompatible.disabled = true;
  btnRefreshCompatibleModels.disabled = true;
  compatibleApiKey.value = '';
  openaiOAuthToken.value = '';
  ollamaBaseUrl.value = '';
  compatibleBaseUrl.value = config.baseUrl;
  compatibleModel.value = config.defaultModel || '';
  renderModelOptions(provider, []);

  let syncData;
  try {
    syncData = await loadSavedSettings();
  } catch {
    if (revision !== compatibleLoadRevision || !catalogProviderCurrent(provider)) return;
    showSettingsUnread();
    return;
  }

  if (revision !== compatibleLoadRevision || !catalogProviderCurrent(provider)) return;

  fillForm(provider, syncData);
  loadingFields.forEach(field => { field.disabled = false; });
  compatibleLoaded = true;
  clearOutcomes(provider);
  renderReasoning(provider, compatibleModel.value);
  renderEndpointNote(provider);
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
  resetKeyVisibility(btnToggleCompatibleKey, compatibleApiKey);
  panelCompatibleDetails.classList.toggle('hidden', !sendsPlanRequest(provider));
  panelOfflineDetails.classList.toggle('hidden', provider !== 'offline');
  renderOnDeviceSettings();
  loadCompatibleProvider(provider);
  renderEngineConfirm(provider);
}

/** An engine as the functions of the engine list take it, with the saved Ollama address. */
const asSaved = provider => ({ provider, [OLLAMA_BASE_URL_KEY]: savedOllamaBaseUrl });

/** What decides the engine in use here, with the saved Ollama address. */
const asChosen = () => ({ ...savedChoice, [OLLAMA_BASE_URL_KEY]: savedOllamaBaseUrl });

/**
 * This page's own choice of an engine, noted before it is saved: Chrome reports
 * the setting and the record of this computer one after the other, and between
 * them the engine would seem to be chosen elsewhere. Returns its revision, for reconcileChoice.
 */
function noteChoice(provider) {
  savedChoice = { ...savedChoice, provider, [ENGINE_HERE_KEY]: { provider, groupingStrategy: savedChoice.groupingStrategy } };
  unnotedEngine = null;
  return ++choiceRevision;
}

/**
 * Chrome refused a part of a choice made here, so what this page noted may be
 * wrong: show what storage holds, or no engine at all when it cannot be read.
 * A newer choice keeps the page.
 */
async function reconcileChoice(revision, { unrecorded = false } = {}) {
  const stored = await readEngineChoice().catch(() => null);
  if (revision !== choiceRevision) return;
  if (!stored) {
    // Try again can then still tell it from an engine chosen on another computer.
    if (unrecorded) unnotedEngine = resolveProvider(savedChoice.provider);
    savedChoice = {};
    savedProvider = DEFAULT_PROVIDER;
    engineKnown = false;
    // As after a failed first read: a radio that stays checked could not be chosen again.
    if (!pendingCloudProvider) getProviderRadios().forEach(radio => { radio.checked = false; });
    setSettingsState('failed');
    renderPendingNote();
    renderFigures();
    return;
  }
  savedChoice = stored;
  engineKnown = true;
  if (unrecorded) unnotedEngine = engineToConfirm(asChosen());
  followEngine({ redraw: true });
}

/** A choice that is saved without the record of this computer, for the person who just made it. */
function describeUnnoted(what) {
  return engineKnown
    ? `${what} is saved, but Chrome did not store that it was chosen on this computer, so cleanups here use ${activeEngineName()}.`
    : `${what} is saved, but Foldnex could not check whether this computer uses it. Choose Try again.`;
}

/** Above the engine: one that was chosen on another computer, or an engine in use that has no key. The button beside it is the way on. */
function renderEngineNotice() {
  const elsewhere = engineKnown ? engineToConfirm(asChosen()) : null;
  const keyless = !elsewhere && engineKnown && engineStatuses[savedProvider]?.word === 'Key missing';
  const name = PROVIDER_CATALOG[elsewhere || resolveProvider(savedProvider)].name;
  const text = elsewhere ? describeEngineElsewhere(name, { unnoted: elsewhere === unnotedEngine })
    : keyless ? `${name} is the active engine but has no saved key, so By task cleanups run on this device with Offline smart mode.` : '';
  // Drawn often: the same text again would be announced again.
  if (engineNoticeText.textContent !== text) engineNoticeText.textContent = text;
  btnEngineNotice.textContent = elsewhere ? `Use ${name} here too` : 'Use Offline smart mode';
  engineNotice.classList.toggle('hidden', !text);
}

/** Engines that work only with a key: all but Offline smart mode and Ollama. */
const needsKey = provider => sendsPlanRequest(provider) && !PROVIDER_CATALOG[provider].keyOptional;

/** Ollama on this device shows its model memory setting. */
function renderOnDeviceSettings() {
  onDeviceSettings.classList.toggle('hidden', panelProvider !== 'ollama' || sendsTabData(asSaved('ollama')));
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

/** Finish a draft: the engine becomes active once a key for it is saved. True when its record of this computer is missing, so that cleanups here do not use it. */
async function activatePendingProvider(provider) {
  const choice = noteChoice(provider);
  let unrecorded = false;
  try {
    await saveEngineChoice({ provider, setupChoice: setupAnswerFor(asSaved(provider)) }, { onUnrecorded: () => { unrecorded = true; } });
  } catch (error) {
    await reconcileChoice(choice);
    throw error;
  }
  savedProvider = provider;
  engineKnown = true;
  pendingCloudProvider = null;
  pendingDirectChoice = false;
  renderPendingNote();
  renderOnDeviceSettings();
  if (!unrecorded) return false;
  await reconcileChoice(choice, { unrecorded });
  return choice === choiceRevision && !(engineKnown && savedProvider === provider);
}

/**
 * Whether choosing this engine must wait for a key: a cloud engine that is not
 * active and has none saved. Saved keys that cannot be read count as none, so
 * the working engine stays.
 */
async function needsKeyFirst(provider) {
  if (!needsKey(provider) || provider === savedProvider) return false;
  const keyNames = credentialNames(provider);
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
  // Choosing an engine asks for its host now, on this gesture. A new grant loads
  // the models (chrome.permissions.onAdded below).
  requestProviderHostAccess(provider, provider === 'ollama' ? savedOllamaBaseUrl : '').then(granted => {
    // A draft is not the engine cleanups use, so only an active one is said to run locally.
    if (!granted) showToast(savedProvider === provider ? hostAccessDenied(provider) : `Chrome did not allow access to ${providerHost(provider)}. Save or Test connection asks again.`, 'error');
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
  if (pendingCloudProvider && needsKey(provider) && provider !== savedProvider) {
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
  const choice = noteChoice(provider);
  savedProvider = provider;
  engineKnown = true;
  renderPendingNote();
  updateProviderPanels(provider);
  let saveError = null;
  let unrecorded = false;
  let savePromise;
  try {
    savePromise = saveEngineChoice({ provider, setupChoice: setupAnswerFor(asSaved(provider)) }, { onUnrecorded: () => { unrecorded = true; } })
      .catch(error => { saveError = error; });
  } catch (error) {
    saveError = error;
    savePromise = Promise.resolve();
  }
  showSelectedEngine(provider, { focusDetails: true });
  await savePromise;
  const { name } = PROVIDER_CATALOG[provider];
  if (saveError || unrecorded) await reconcileChoice(choice, { unrecorded });
  if (choice !== choiceRevision) {
    // A newer choice has the page and says how it ended.
    if (saveError) showToast(`Chrome could not save ${name} as the engine.`, 'error');
  } else if (saveError) {
    showToast(`Chrome could not save the selection, so ${activeEngineName()} remains active.`, 'error');
  } else if (engineKnown && savedProvider === provider) {
    showToast(`${name} selected.`);
  } else if (unrecorded) {
    showToast(describeUnnoted(name), 'error');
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
btnEngineNotice.addEventListener('click', async () => {
  const provider = engineToConfirm(asChosen()) || DEFAULT_PROVIDER;
  getProviderRadios().forEach(radio => { radio.checked = radio.value === provider; });
  await selectEngine(provider);
});
btnUseEngine.addEventListener('click', async () => {
  const marked = Array.from(getProviderRadios()).find(radio => radio.checked);
  if (marked) await selectEngine(marked.value);
});

/** Whether the saved settings are known, and the switches that depend on it. */
function setSettingsState(state) {
  settingsState = state;
  // A switch whose saved value is unknown would look off, so it stays closed.
  for (const control of [prefOneClickMode, prefAutoGroup, prefCollapseGroups, prefModelUnloadAfter, ...groupingStrategyInputs]) {
    control.disabled = state === 'failed';
  }
  renderReadFailure();
}

/**
 * Read the saved settings into the page, then each engine's status; the shared
 * loader migrates legacy synced credentials. A failed read is shown, not thrown.
 */
async function loadSettings() {
  let syncData;
  try {
    syncData = await loadSavedSettings();
  } catch (error) {
    console.warn('[Foldnex] Settings could not be loaded; keeping the engine chooser available.', error);
    // No engine is marked as chosen here: the saved one may be unknown, and a
    // radio that is already checked fires no change, so its row could not be chosen.
    setSettingsState('failed');
    await refreshEngineStatuses();
    return;
  }
  setSettingsState('read');

  savedChoice = { provider: syncData.provider, groupingStrategy: syncData.groupingStrategy, [ENGINE_HERE_KEY]: syncData[ENGINE_HERE_KEY] };
  const currentProvider = settingsHere(syncData).provider;
  canStartOpenaiDraft = syncData.provider !== 'openai' && !hasOpenaiProfile(syncData);
  savedProvider = currentProvider;
  engineKnown = true;
  savedOllamaBaseUrl = syncData[OLLAMA_BASE_URL_KEY] || '';
  prefModelUnloadAfter.value = MODEL_UNLOAD_VALUES.includes(syncData.modelUnloadAfter) ? syncData.modelUnloadAfter : '5m';

  if (pendingCloudProvider) {
    // Try again while another engine waits for its key: its form and the typed key stay.
    renderPendingNote();
    renderOnDeviceSettings();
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
  // Only run records: rules, memory and provider totals live under other keys.
  await clearRunRecord();
  await loadRunDiagnostics();
  // The worker keeps for a while how the last operation in each window ended.
  const answer = await chrome.runtime.sendMessage({ type: 'CLEAR_FINISHED_OPERATIONS' }).catch(() => null);
  if (answer?.ok) showToast('Last run cleared.');
  else showToast('Last run cleared, but its result can still show in the popup. Try again.', 'error');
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
setupPasswordToggle(btnToggleCompatibleKey, compatibleApiKey);

/** A click on Refresh models: it asks for the engine's host first, unless there is no key to list models with. */
function refreshModelsOnClick(provider) {
  const access = catalogNeedsKey(provider) ? Promise.resolve() : requestProviderHostAccess(provider, formEndpoint(provider));
  const since = catalogRevision;
  access.then(() => refreshAfterClick(provider, since));
}

btnRefreshCompatibleModels.addEventListener('click', () => {
  if (compatibleLoaded) refreshModelsOnClick(selectedCompatibleProvider);
  else loadCompatibleProvider(selectedCompatibleProvider);
});

const CONNECTION_ERRORS = {
  refusal: 'The model declined the request. Try again or choose another model.',
  max_tokens: 'The answer was cut off at its output limit. Try again or choose another model.',
  auth: 'API key missing or rejected. Check the key.',
  origin: `Ollama refused the extension. Start it with ${OLLAMA_ORIGINS_SETTING} and try again.`,
  timeout: 'Provider timed out. Try again later.'
};

/**
 * Keep provider errors actionable without displaying provider response
 * bodies, which can echo request content. The class is the one a cleanup records.
 */
function connectionErrorMessage(error, provider, operation = 'Grouping test') {
  if (error?.code === 'endpoint') return OLLAMA_ADDRESS_REFUSED;
  const { code } = classifyProviderFailure(error);
  const status = Number(error?.status) || 0;
  if (code === 'permission') return `Allow access to ${providerHost(provider)} first: Refresh models, Save or Test connection asks Chrome.`;
  if (code === 'quota') return status === 402 ? 'The credit of your provider account is used up. Check the account there.' : 'Provider quota or rate limit reached.';
  if (code === 'network') {
    return provider === 'ollama' ? `Ollama could not be reached. Check that it is running at this address and was started with ${OLLAMA_ORIGINS_SETTING}.`
      : 'The provider could not be reached. Check the network connection.';
  }
  if (Object.hasOwn(CONNECTION_ERRORS, code)) return CONNECTION_ERRORS[code];
  if (status === 403) {
    // Google also answers 403 for a blocked or leaked key and for a project with a billing or verification problem.
    return provider === 'gemini_api' ? 'Google refused access. Check the key, its permissions and the account\'s billing.'
      : 'This account cannot access the selected model.';
  }
  if (status === 404) return 'Model or endpoint not found. Check the model name and address.';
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

/** Write the Ollama address in the form as a request would use it; one that cannot be used is reported beside the button. */
function settleOllamaAddress(statusElement) {
  if (!ollamaAddressAccepted(ollamaBaseUrl.value)) {
    setOutcome(statusElement, OLLAMA_ADDRESS_REFUSED, true);
    showToast(OLLAMA_ADDRESS_REFUSED, 'error');
    return false;
  }
  ollamaBaseUrl.value = resolveProviderEndpoint('ollama', ollamaBaseUrl.value);
  ollamaAddressEdited();
  return true;
}

/**
 * What Save stores, taken from the form before storage yields: a switch of
 * engine meanwhile must never pair this key with another engine. Null when it
 * cannot be saved; the reason then stands beside the button.
 */
function readDraft(provider) {
  const refuse = reason => {
    setOutcome(compatibleSaveStatus, reason, true);
    showToast(reason, 'error');
    return null;
  };
  const model = compatibleModel.value.trim() || PROVIDER_CATALOG[provider].defaultModel;
  if (provider === 'openai' && isOpenAIResponsesOnlyModel(model)) return refuse('Choose an OpenAI Chat Completions model.');
  if (provider === 'ollama' && !settleOllamaAddress(compatibleSaveStatus)) return null;
  // Only what differs from storage is written, so a value changed elsewhere stays.
  const { values, changed } = formValues(provider);
  const credentials = credentialNames(provider);
  if (!credentials.every(name => keyUsable(values[name]))) return refuse(KEY_DAMAGED);
  const hasAuth = credentials.some(name => values[name]);
  if (provider === 'openai' && pendingCloudProvider === 'openai' && !hasAuth) {
    return refuse('Enter an OpenAI API key or bearer token, then save.');
  }
  const pick = secret => Object.fromEntries(Object.entries(changed).filter(([name]) => credentials.includes(name) === secret));
  const secrets = pick(true);
  const preferences = pick(false);
  if (Object.hasOwn(secrets, OLLAMA_TOKEN_KEY)) {
    changed[OLLAMA_TOKEN_SERVER_KEY] = secrets[OLLAMA_TOKEN_SERVER_KEY] = ollamaServer(values[OLLAMA_BASE_URL_KEY]);
  }
  return { provider, model, values, changed, hasAuth, secrets, preferences };
}

/** Store a draft. It throws when a part could not be stored, and the form then keeps its text. */
async function saveDraft({ provider, model, values, changed, hasAuth, secrets, preferences }) {
  const baseUrlName = providerSettingKey(provider, 'baseUrl');
  const priorityDraft = provider === 'openai' ? openaiPriorityDraft : null;
  if (priorityDraft && hasAuth) {
    const { checked, touched } = priorityDraft;
    // All provenance reads precede writes. Chrome Sync has no conditional
    // cross-device write, so the final read is the closest available check.
    const currentSettings = await loadSavedSettings();
    const latest = await chrome.storage.sync.get(['provider', 'openaiPriority', 'openaiModel', 'openaiReasoningEffort']);
    const stillNew = latest.provider !== 'openai' && currentSettings.provider !== 'openai' &&
      !Object.hasOwn(latest, 'openaiPriority') &&
      !Object.hasOwn(latest, 'openaiModel') &&
      !Object.hasOwn(latest, 'openaiReasoningEffort') &&
      !hasOpenaiProfile(currentSettings);
    const confirmedPriority = touched ? checked
      : Object.hasOwn(latest, 'openaiPriority') ? latest.openaiPriority !== false
        : stillNew ? false : true;

    // Store the confirmed tier before making credentials available to any
    // other extension surface. A partial credential write then remains safe.
    await chrome.storage.sync.set({ ...preferences, openaiPriority: confirmedPriority });
    if (selectedCompatibleProvider === 'openai' && openaiPriorityDraft === priorityDraft) {
      prefOpenaiPriority.checked = confirmedPriority;
    }
    await saveProviderSecrets(secrets);
  } else {
    await saveProviderSecrets(secrets);
    if (Object.keys(preferences).length) await chrome.storage.sync.set(preferences);
  }
  noteSaved(provider, changed);
  if (provider === 'ollama') {
    savedOllamaBaseUrl = values[baseUrlName];
    renderOnDeviceSettings();
    if (selectedCompatibleProvider === provider) renderEndpointNote(provider);
  }
  if (priorityDraft && openaiPriorityDraft === priorityDraft) {
    openaiPriorityDraft = null;
    canStartOpenaiDraft = false;
  }
  // A fixed provider's endpoint is never stored; a stale synced override goes. It is
  // never used either, so one that stays does not undo what is saved by now. Only
  // OpenAI's would, at the next load (retireOpenaiAddress), unless it is emptied.
  if (provider !== 'ollama') {
    try {
      await chrome.storage.sync.remove(baseUrlName);
    } catch (error) {
      console.warn('[Foldnex] Could not remove an unused address:', error?.message);
      if (provider === 'openai') await chrome.storage.sync.set({ [baseUrlName]: '' });
    }
  }
  if (provider === 'anthropic') await persistAnthropicProfile(model);
}

btnSaveCompatible.addEventListener('click', async () => {
  if (compatibleSaving || !compatibleLoaded) return;
  const provider = selectedCompatibleProvider;
  const draft = readDraft(provider);
  if (!draft) return;
  const { name, keyOptional } = PROVIDER_CATALOG[provider];
  // Another engine may be shown by the time this one is stored.
  const say = (text, warning) => { if (selectedCompatibleProvider === provider) setOutcome(compatibleSaveStatus, text, warning); };
  compatibleSaving = true;
  savingPriority = prefOpenaiPriority.checked;
  prefOpenaiPriority.disabled = true;
  btnSaveCompatible.disabled = true;
  btnSaveCompatible.textContent = 'Saving…';
  setOutcome(compatibleSaveStatus, '');
  Object.assign(writingFields, draft.changed);
  // Saving an engine that can then be used asks for its host on this click, after
  // the checks above and before any await so the gesture still counts. The save
  // goes on either way.
  const access = draft.hasAuth || keyOptional ? requestProviderHostAccess(provider, formEndpoint(provider)) : Promise.resolve(true);
  const since = catalogRevision;
  try {
    await saveDraft(draft);
    const granted = await access;
    const activates = pendingCloudProvider === provider && draft.hasAuth;
    const unnoted = activates && await activatePendingProvider(provider);
    if (unnoted) showToast(describeUnnoted(name), 'error');
    else if (granted) showToast(activates ? `${name} saved and selected.` : `${name} settings saved.`);
    else showToast(hostAccessDenied(provider), 'error');
    // An edit made while saving is not part of what was stored.
    if (hasEdits(provider)) say('Settings changed. Save again.');
    else if (!granted) say(`Saved, but ${hostAccessDenied(provider)}`, true);
    else if (unnoted) say(describeUnnoted(name), true);
    else say(activates ? `Saved. ${name} is now the active engine.` : 'Saved.');
  } catch {
    say('Could not save. Try again.', true);
    showToast(`Could not save ${name} settings. Try again.`, 'error');
    return;
  } finally {
    for (const key of Object.keys(draft.changed)) delete writingFields[key];
    compatibleSaving = false;
    savingPriority = null;
    btnSaveCompatible.textContent = 'Save provider';
    // While the fields of an engine still load, its own load enables them.
    if (compatibleLoaded) {
      prefOpenaiPriority.disabled = false;
      renderReasoning(selectedCompatibleProvider, compatibleModel.value);
    }
  }
  await refreshAfterClick(provider, since);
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
  if (provider === 'ollama' && !settleOllamaAddress(compatibleTestStatus)) return;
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
  // A test asks for the host on this click: after the checks, before any await,
  // so it still runs inside the user's gesture.
  const access = requestProviderHostAccess(provider, formEndpoint(provider));
  const since = catalogRevision;
  const context = catalogContext(provider);
  const priority = prefOpenaiPriority.checked;
  const revision = ++connectionRevision;
  const isCurrent = () => revision === connectionRevision && catalogContextCurrent(context)
    && (compatibleModel.value.trim() || config.defaultModel) === selectedModel
    && (provider !== 'openai' || prefOpenaiPriority.checked === priority);

  btnTestCompatible.textContent = 'Testing…';
  btnTestCompatible.disabled = true;
  compatibleTestRevision = revision;
  setOutcome(compatibleTestStatus, 'Testing with two synthetic tabs…');

  try {
    if (!(await access)) {
      if (isCurrent()) {
        showToast(hostAccessDenied(provider), 'error');
        setOutcome(compatibleTestStatus, `Test not run. ${hostAccessDenied(provider)}`, true);
      }
      return;
    }
    // Chrome's question can stay open while the form changes; the key was read for the address before it.
    if (!isCurrent()) return;
    await runConnectionTest({
      provider,
      [providerSettingKey(provider, 'apiKey')]: keyOrToken,
      [providerSettingKey(provider, 'model')]: selectedModel,
      [providerSettingKey(provider, 'baseUrl')]: context.baseUrl,
      ...(provider === 'openai' ? { openaiPriority: priority } : {})
    });
    if (!isCurrent()) return;
    showToast(`${config.name} grouping test passed.`, 'success');
    setOutcome(compatibleTestStatus, `Test passed: ${selectedModel} grouped two synthetic tabs.`);
    await refreshAfterClick(provider, since);
  } catch (e) {
    if (isCurrent()) {
      showToast(connectionErrorMessage(e, provider), 'error');
      setOutcome(compatibleTestStatus, `Test failed. ${connectionErrorMessage(e, provider)}`, true);
    }
  } finally {
    if (compatibleTestRevision === revision) compatibleTestRevision = null;
    if (revision === connectionRevision && catalogProviderCurrent(provider)) {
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
  // Nothing changed (for instance the notification for our own write): the
  // descriptions depend on the rules alone, so they and the rows stay.
  const signature = JSON.stringify(rules);
  if (rulesLoaded && signature === loadedRulesSignature) {
    if (recovered) renderFigures();
    return;
  }
  const states = LearningCache.describeRules(rules);
  listedColour = LearningCache.groupColours(rules);
  loadedRulesSignature = signature;
  const repeats = new Map();
  ruleEntries = rules.map((rule, i) => {
    const key = ruleKey(rule);
    const earlier = repeats.get(key) || 0;
    repeats.set(key, earlier + 1);
    return {
      rule, key, state: states[i], detail: ruleStateDetail(states[i]),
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
    return `Overlaps ${plural(state.overlaps.length, 'other rule')}; where both match, the exact site wins, then the nearer site, then the longer pattern.`;
  }
  return '';
}

/**
 * Safe DOM rendering of rules table (Zero innerHTML, eliminates DOM XSS)
 */
function buildRuleRow({ rule, state, detail, row, pattern, category }) {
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
    const signature = JSON.stringify([entry.pattern, entry.category, entry.rule?.color, entry.state.code, entry.detail]);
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

/**
 * Clear the cached results after a rule change that is already saved. Returns
 * what to add to its message: a failure here takes nothing back.
 */
async function clearCachedResults() {
  try {
    await ExactResultCache.clear();
    return '';
  } catch {
    return ' Chrome could not clear the cached results; they expire within 6 hours.';
  }
}

/** Remove one stored record. The notice keeps what the removal wrote, so Undo puts the record itself back. */
async function removeRule(entry) {
  clearRulesNotice();
  if (editingRule && findRecord(ruleEntries.map(item => item.rule), editingRule) === entry.rule) resetRuleForm();
  let undo = null;
  try {
    undo = await LearningCache.deleteRule(entry.rule, { record: true });
  } catch {
    showRulesNotice('Chrome could not remove this rule. Try again.', 'error');
    return;
  }
  const uncleared = undo ? await clearCachedResults() : '';
  await loadLearnedRules();
  if (undo) showRulesNotice(`Removed ${entry.pattern || 'a record without a pattern'}${entry.category ? ` (${entry.category})` : ''}.${uncleared}`, uncleared ? 'warning' : 'success', { undo });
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
  const uncleared = restored ? await clearCachedResults() : '';
  await loadLearnedRules();
  showRulesNotice(restored ? `Undone. The rules are as they were before.${uncleared}`
    : 'Not undone: the rules changed since then, or Chrome refused to save.', restored && !uncleared ? 'success' : 'warning');
  document.getElementById('btnDismissRulesNotice')?.focus();
});

/** A Chrome tab group colour as the theme's token (tokens.css), so badges follow light and dark. */
function getChromeColorHex(color) {
  return `var(--group-${CHROME_GROUP_COLORS.includes(color) ? color : 'blue'})`;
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
/** The stored rule as it was when its edit began, or null when the form adds a rule. */
let editingRule = null;
let ruleSaving = false;
/** What the open replace question is about: the stored records it names and the reset generation they were read at. */
let replaceQuestion = null;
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
  replaceQuestion = null;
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
  newRuleCategoryStatus.textContent = name.length > MAX_RULE_CATEGORY_LENGTH
    ? `${name.length} characters. Only the first ${MAX_RULE_CATEGORY_LENGTH} are kept: “${name.slice(0, MAX_RULE_CATEGORY_LENGTH).trim()}”.` : '';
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
  newRuleColor.value = listedColour(rule.category) || rule.color || 'blue';
  colourChosen = false;
  renderNewRuleColor();
  addRuleTitle.textContent = 'Edit a rule';
  btnAddRule.textContent = 'Save changes';
  btnCancelRuleEdit.classList.remove('hidden');
  renderRuleFormHints();
  newRulePattern.focus();
  newRulePattern.scrollIntoView?.({ block: 'center' });
}

async function saveRuleForm(confirmed = null) {
  // Enter can be pressed again while the first save is still running.
  if (ruleSaving) return;
  ruleSaving = true;
  try {
    await saveRule(confirmed);
  } catch {
    if (addRuleStatus) setOutcome(addRuleStatus, 'Rule not saved: Chrome could not store it. Try again.', true);
  } finally {
    ruleSaving = false;
  }
}

/** `confirmed` is the replace question the person said yes to; it covers the records as they were shown and no others. */
async function saveRule(confirmed) {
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

  const { stored, epoch } = await LearningCache.readStored();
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
  const replaces = [current, clash].filter(Boolean);
  if (questions.length && !(confirmed?.epoch === epoch && LearningCache.sameRules(confirmed.replaces, replaces))) {
    replaceQuestion = { replaces, epoch };
    ruleReplaceText.textContent = questions.join(' ');
    ruleReplace.classList.remove('hidden');
    return;
  }

  // A manually saved rule is active, including one that an import left below the threshold.
  const result = await LearningCache.applyRules([{ pattern: rawPattern, category: rawCategory, color, confidence: 1 }],
    { replaces, epoch: confirmed?.epoch ?? epoch });
  if (result.stale) {
    showToast('Rules were cleared while saving, so nothing was saved.', 'error');
    return;
  }
  // A record changed elsewhere since it was read: look again, and ask again where one would be replaced.
  if (result.conflict) return saveRule(null);
  if (result.unprocessed) {
    if (addRuleStatus) setOutcome(addRuleStatus, `Rule not saved: the limit of ${LearningCache.MAX_RULES} rules is full. Remove a rule first, or edit an existing pattern.`, true);
    await loadLearnedRules();
    return;
  }
  // Rules apply as locked groups at plan time, so labels stay valid.
  const uncleared = await clearCachedResults();
  resetRuleForm();
  if (!editing) newRulePattern.focus();
  const saved = editing ? `Rule for "${pattern}" updated.` : clash ? `Rule for "${pattern}" replaced.` : `Rule saved for "${pattern}".`;
  if (uncleared && addRuleStatus) setOutcome(addRuleStatus, `${saved}${uncleared}`, true);
  else showToast(`${saved}${uncleared}`, 'success');
  await loadLearnedRules();
}

// Enter in a field submits the form as Add rule does; the page itself never reloads.
document.getElementById('ruleForm').addEventListener('submit', event => {
  event.preventDefault();
  return saveRuleForm();
});
document.getElementById('btnConfirmReplace')?.addEventListener('click', () => saveRuleForm(replaceQuestion));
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
    newRuleColor.value = listedColour(newRuleCategory.value)
      || editingRule?.color || 'blue';
    renderNewRuleColor();
  }
  ruleFormEdited();
});

// Clear All Rules
btnClearRules.addEventListener('click', async () => {
  let saved;
  try {
    saved = (await LearningCache.getStoredRules()).length;
  } catch {
    showClearRefused('Nothing was cleared: Chrome could not read the saved rules. Try again.');
    return;
  }
  if (!confirm(`Clear ${plural(saved, 'saved rule')} and all grouping memory (remembered windows, group renames and cached results) on this device? This cannot be undone.`)) return;
  clearRulesNotice();
  try {
    await LearningCache.resetRules();
  } catch {
    // A reset has several steps, so part of it can be done.
    await loadLearnedRules();
    showClearRefused('Not everything was cleared: Chrome refused a change. The list shows the rules that are still saved. Try again.');
    return;
  }
  showToast('Rules and grouping memory cleared.');
  await loadLearnedRules();
});

/** The button stands below the list and the notice above it, so the notice is brought into view. */
function showClearRefused(message) {
  showRulesNotice(message, 'error');
  document.getElementById('rulesNotice')?.scrollIntoView?.({ block: 'center' });
}

// Export Rules JSON
const EXPORT_REFUSED = 'Export failed: Chrome could not read the rules or make the file. Nothing was exported. Try again.';
btnExportRules.addEventListener('click', async () => {
  try {
    const rules = await LearningCache.getRulesForExport();
    const cleanExport = rules.map(r => ({
      pattern: r.pattern,
      category: r.category,
      color: r.color,
      confidence: r.confidence ?? 1,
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
  } catch {
    // An import that can still be undone or answered keeps its notice.
    if (rulesUndo || importChoice) showToast(EXPORT_REFUSED, 'error');
    else showRulesNotice(EXPORT_REFUSED, 'error');
    return;
  }
  if (document.getElementById('rulesNoticeText').textContent === EXPORT_REFUSED) clearRulesNotice();
  showToast('Rules exported.');
});

/**
 * Save the new rules of a file at once. Rules that would replace a saved one
 * wait in the notice for Keep mine or Use the file.
 */
async function importRules(entries) {
  const { stored, epoch } = await LearningCache.readStored();
  const { fresh, differing, recoloured, order, ...counts } = compareImport(entries, stored);
  const result = await LearningCache.applyRules(fresh, { epoch, replaces: [] });
  if (result.stale || result.conflict) {
    showRulesNotice(result.stale ? 'Import stopped: rules were cleared while importing. Nothing was saved.'
      : 'Import stopped: rules changed elsewhere while importing. Nothing was saved. Import the file again.', 'error');
    await loadLearnedRules();
    return;
  }
  const undo = result.undo ?? null;
  // The new rules may have given older rules of their group one colour: that is no change made elsewhere.
  for (const item of undo ? differing : []) {
    const place = undo.before.findIndex(rule => LearningCache.sameRules([rule], [item.saved]));
    if (place >= 0) item.saved = undo.after[place];
  }
  const uncleared = undo ? await clearCachedResults() : '';
  await loadLearnedRules();
  Object.assign(result, counts, countAlteredRules(result.accepted),
    { keptColours: result.accepted.filter(entry => recoloured.has(entry)).length });
  const refused = result.invalid || result.repeated || result.unprocessed;
  const altered = result.shortened || result.recoloured || result.keptColours || result.unmatched;
  const summary = describeImport(result, refused ? 'Import incomplete' : altered ? 'Import finished with changes' : 'Import finished');
  const type = refused || altered ? 'warning' : 'success';
  if (!differing.length) {
    showRulesNotice(`${summary}${uncleared}`, uncleared ? 'warning' : type, { undo });
    return;
  }
  // Reapply the timestamps of added rules in file order if their records still match.
  const added = new Map(result.accepted.map(entry => {
    const { pattern } = LearningCache.normaliseRule(entry).rule;
    return [entry, undo.after.find(rule => rule?.pattern === pattern)];
  }));
  askAboutDiffering({ differing, order, added, summary, uncleared, type, epoch }, undo);
}

/** Ask whether the differing rules of a file may replace the saved ones; `news` says first what happened to an earlier answer. */
function askAboutDiffering(choice, undo, news = '') {
  const { differing, summary, uncleared } = choice;
  const question = differing.length === 1 ? '1 rule in the file differs from yours. Keep yours or use the file?'
    : `${plural(differing.length, 'rule')} in the file differ from yours. Keep yours or use the file?`;
  showRulesNotice(`${summary}${uncleared}${news} ${question}`, 'warning', { undo, choice });
}

/** Rules that an import would replace changed elsewhere after the question: nothing was written, so ask about what is saved now. */
async function askAgainAboutImport(choice, undo) {
  const { differing, order, added, summary, uncleared } = choice;
  const { stored, epoch } = await LearningCache.readStored();
  // A rule that is gone was removed on purpose, so the file does not bring it back.
  const plan = compareImport(differing.map(item => item.original), stored);
  let news = ' Rules changed elsewhere meanwhile, so nothing was replaced.';
  if (plan.fresh.length) news += ` ${plural(plan.fresh.length, 'rule')} removed meanwhile, not added again.`;
  await loadLearnedRules();
  if (plan.differing.length) {
    const entriesByOriginal = new Map(plan.differing.map(item => [item.original, item.entry]));
    const refreshed = new Map(differing.map(item => [item.entry, entriesByOriginal.get(item.original)]));
    const nextOrder = order.map(entry => added.has(entry) ? entry : refreshed.get(entry)).filter(Boolean);
    askAboutDiffering({ ...choice, differing: plan.differing, order: nextOrder, epoch }, undo, news);
  }
  else showRulesNotice(`${summary}${uncleared}${news}`, 'warning', { undo });
}

btnKeepMine.addEventListener('click', () => {
  if (!importChoice) return;
  const { summary, uncleared, type, differing } = importChoice;
  showRulesNotice(`${summary}${uncleared} ${plural(differing.length, 'rule')} of yours kept.`, uncleared ? 'warning' : type, { undo: rulesUndo });
  document.getElementById('btnDismissRulesNotice')?.focus();
});

btnUseFile.addEventListener('click', async () => {
  if (!importChoice) return;
  const choice = importChoice;
  const { summary, type, differing, order, added, epoch } = choice;
  const undo = rulesUndo;
  clearRulesNotice();
  try {
    const replacing = new Set(differing.map(item => item.entry));
    const entries = order.filter(entry => replacing.has(entry) || added.has(entry));
    const result = await LearningCache.applyRules(entries, { epoch, added, replaces: differing.map(item => item.saved) });
    if (result.stale) {
      showRulesNotice('Rules were cleared meanwhile, so nothing was replaced.', 'error');
      await loadLearnedRules();
      return;
    }
    if (result.conflict) {
      await askAgainAboutImport(choice, undo);
      return;
    }
    const uncleared = await clearCachedResults();
    await loadLearnedRules();
    // One Undo takes back the whole import, unless the rules changed elsewhere in between.
    const whole = undo && result.undo && LearningCache.sameRules(undo.after, result.undo.before)
      ? { ...result.undo, before: undo.before } : result.undo ?? undo;
    const altered = describeAltered(countAlteredRules(result.accepted));
    showRulesNotice(`${summary} ${plural(result.updated + result.added, 'rule')} taken from the file.${altered}${uncleared}`,
      altered || uncleared ? 'warning' : type, { undo: whole });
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
 * in the control, so an unsaved choice never looks saved; when that cannot be read
 * either, the switches close until Try again. Resolves to whether it was saved.
 */
async function savePreference(key, value, show, write = () => chrome.storage.sync.set({ [key]: value })) {
  try {
    await write();
    return true;
  } catch {
    const stored = await chrome.storage.sync.get(key).catch(() => null);
    if (stored) show(stored[key]);
    else setSettingsState('failed');
    renderFigures();
    showToast('Chrome could not save this setting.', 'error');
    return false;
  }
}

// Behavior Toggles
groupingStrategyInputs.forEach(input => {
  input.addEventListener('change', async (e) => {
    if (!e.target.checked) return;
    const choice = ++choiceRevision;
    let unrecorded = false;
    const here = savedChoice[ENGINE_HERE_KEY];
    // Noted before it is saved, as in noteChoice.
    savedChoice = {
      ...savedChoice, groupingStrategy: e.target.value,
      ...(here ? { [ENGINE_HERE_KEY]: { ...here, groupingStrategy: e.target.value } } : {})
    };
    renderFigures();
    if (!await savePreference('groupingStrategy', e.target.value, stored => {
      const strategy = stored === 'site' ? 'site' : 'task';
      groupingStrategyInputs.forEach(item => { item.checked = item.value === strategy; });
    }, () => saveGroupingStrategy(e.target.value, { onUnrecorded: () => { unrecorded = true; } }))) {
      await reconcileChoice(choice);
      return;
    }
    if (unrecorded) await reconcileChoice(choice, { unrecorded });
    else followEngine();
    if (choice === choiceRevision && unrecorded && (!engineKnown || unnotedEngine)) {
      showToast(describeUnnoted(e.target.value === 'site' ? 'By site category' : 'By task'), 'error');
      return;
    }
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

/**
 * The engine cleanups use here may have changed: in Sync, or with a choice on
 * this computer. `saved` marks a newly saved engine, which also ends a draft;
 * a new strategy or address does not, although it can change the engine in use.
 * `redraw` puts the list back to an engine that did not change.
 */
function followEngine({ saved = false, redraw = false } = {}) {
  if (settingsState === 'failed' && !engineKnown) {
    // One change does not say what the unread rest is.
    reconcileChoice(choiceRevision);
    return;
  }
  const engine = settingsHere(asChosen()).provider;
  if (!saved && !redraw && engine === savedProvider) {
    renderFigures();
    return;
  }
  // This page's own save coming back leaves a draft that was opened meanwhile.
  const keepsDraft = (!saved || engine === savedProvider) && pendingCloudProvider && pendingCloudProvider !== engine;
  savedProvider = engine;
  engineKnown = true;
  if (engine === 'openai' && openaiPriorityDraft && !openaiPriorityDraft.touched) {
    prefOpenaiPriority.checked = openaiPriorityDraft.syncedPriority ?? true;
    openaiPriorityDraft = null;
    canStartOpenaiDraft = false;
  }
  if (!keepsDraft) {
    pendingCloudProvider = null;
    pendingDirectChoice = false;
  }
  renderPendingNote();
  const matchingRadio = !keepsDraft && document.querySelector(`input[name="providerSelect"][value="${engine}"]`);
  if (matchingRadio && (!matchingRadio.checked || panelProvider !== engine)) {
    getProviderRadios().forEach(radio => { radio.checked = radio === matchingRadio; });
    updateProviderPanels(engine);
    showSelectedEngine(engine);
  } else {
    renderOnDeviceSettings();
    renderFigures();
  }
}

// Reactive Storage Synchronization across windows/popups
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
  followStoredFields(changes, areaName);
  if (areaName === 'local' && changes[ENGINE_HERE_KEY]) {
    savedChoice = { ...savedChoice, [ENGINE_HERE_KEY]: changes[ENGINE_HERE_KEY].newValue };
    unnotedEngine = null;
    followEngine();
  }
  if (areaName === 'sync') {
    if (changes[OLLAMA_BASE_URL_KEY] !== undefined) savedOllamaBaseUrl = changes[OLLAMA_BASE_URL_KEY].newValue || '';
    if (changes.groupingStrategy) savedChoice = { ...savedChoice, groupingStrategy: changes.groupingStrategy.newValue };
    if (changes.provider) savedChoice = { ...savedChoice, provider: changes.provider.newValue };
    if (choiceMovedOn(changes, unnotedEngine)) unnotedEngine = null;
    if (changes.provider || changes.groupingStrategy || changes[OLLAMA_BASE_URL_KEY]) followEngine({ saved: Boolean(changes.provider) });
    if (changes.autoGroupNewTabs !== undefined) {
      prefAutoGroup.checked = Boolean(changes.autoGroupNewTabs.newValue);
      renderFigures();
    }
    if (changes.openaiPriority !== undefined && !openaiPriorityDraft?.touched) {
      const priority = changes.openaiPriority.newValue !== false;
      // A test result says how the engine answered with the other setting.
      if (prefOpenaiPriority.checked !== priority && selectedCompatibleProvider === 'openai') setOutcome(compatibleTestStatus, '');
      prefOpenaiPriority.checked = priority;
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
    if (changes[OLLAMA_BASE_URL_KEY] !== undefined) renderOnDeviceSettings();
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
    if (changes[ENGINE_HERE_KEY] || CREDENTIAL_NAMES.some(key => changes[key])) refreshEngineStatuses();
  }
  if (areaName === 'sync' && (changes.provider || changes.groupingStrategy || changes.openaiModel || changes[OLLAMA_BASE_URL_KEY])) refreshEngineStatuses();
  });
}

// The status words follow Chrome's host access as it is granted or removed, and a
// new grant loads the model list that was refused before it.
for (const event of ['onAdded', 'onRemoved']) {
  const target = typeof chrome !== 'undefined' ? chrome.permissions?.[event] : null;
  if (typeof target?.addListener === 'function') target.addListener(() => {
    refreshEngineStatuses();
    if (event === 'onAdded') refreshAfterGrant();
  });
}

/**
 * Settings opened from a link in the popup. #engine shows the engine in use, or
 * a draft that is open on this page. #openai (OpenAI chosen for the first time,
 * or Cloud setup without a key) preselects OpenAI without switching to it until
 * a key is saved.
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
  const current = savedProvider;
  // A draft already on the page stays the one shown, unless the link asks for OpenAI.
  const draft = openaiRequested && current !== 'openai' ? 'openai' : pendingCloudProvider;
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
