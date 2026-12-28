import {
  ANTHROPIC_PROFILE_KEY, DEFAULT_PROVIDER, OLLAMA_TOKEN_SERVER_KEY, ollamaServer, PROVIDER_CATALOG,
  registerAnthropicModelProfile, resolveProvider, sendsTabData
} from './ai-engine.js';

/** Shared settings reads, engine-choice writes, atomic legacy credential migration and the moves off Gemini Nano, the label pipeline and an own OpenAI address. */
export const PROVIDER_SECRET_KEYS = Object.freeze([
  'geminiApiKey', 'anthropicApiKey', 'openaiApiKey', 'openaiOAuthToken', 'xaiApiKey',
  'groqApiKey', 'openrouterApiKey', 'deepseekApiKey', 'cerebrasApiKey', 'ollamaApiKey'
]);
const secretKeys = new Set(PROVIDER_SECRET_KEYS);
const OPENAI_PROFILE_KEYS = ['openaiApiKey', 'openaiOAuthToken', 'openaiModel', 'openaiReasoningEffort', 'openaiPriority'];

/** Existing values include explicit credential clears. */
export function hasOpenaiProfile(settings) {
  return OPENAI_PROFILE_KEYS.some(key => Object.hasOwn(settings, key));
}
let writes = Promise.resolve();

function withSecretLock(task) {
  if (globalThis.navigator?.locks?.request) {
    return navigator.locks.request('foldnex-provider-secrets', task);
  }
  const result = writes.then(task);
  writes = result.catch(() => {});
  return result;
}

// Gemini Nano left grouping (Phase 3, D33). A saved Nano engine becomes
// Offline smart mode, its setup choice follows, and the settings and timing
// memory that served only Nano are removed. The move keys on the stored
// values, so once written it finds nothing to do again.
const RETIRED_PROVIDER = 'gemini_nano';
const RETIRED_SETUP_CHOICE = 'nano';
// The per-tab label pipeline left too (Phase 4): its label cache and the
// Cloud economy setting, which only skipped its naming requests, go the same way.
const RETIRED_SYNC_KEYS = Object.freeze(['backgroundPrep', 'cloudEconomyMode']);
const RETIRED_LOCAL_KEYS = Object.freeze(['foldnex_nano_perf_v1', 'foldnex_tab_labels_v1']);

async function retireNano(preferences, localRetired) {
  const update = {};
  if (preferences.provider === RETIRED_PROVIDER) update.provider = 'offline';
  if (preferences.setupChoice === RETIRED_SETUP_CHOICE) update.setupChoice = 'offline';
  const syncRemovals = RETIRED_SYNC_KEYS.filter(key => Object.hasOwn(preferences, key));
  if (Object.keys(update).length) {
    // Re-read just before the write: a choice saved meanwhile is kept.
    // The reread values are returned when they win, including a key removed meanwhile.
    const keys = Object.keys(update);
    const fresh = await chrome.storage.sync.get(keys);
    if (fresh.provider !== RETIRED_PROVIDER) delete update.provider;
    if (fresh.setupChoice !== RETIRED_SETUP_CHOICE) delete update.setupChoice;
    for (const key of keys) {
      if (Object.hasOwn(fresh, key)) preferences[key] = fresh[key]; else delete preferences[key];
    }
    if (Object.keys(update).length) await chrome.storage.sync.set(update);
    Object.assign(preferences, update);
  }
  // Removing retired keys is housekeeping: a failure is retried on the next load
  // and never fails the settings read. Retired keys are never returned.
  for (const key of syncRemovals) delete preferences[key];
  await removeBestEffort(chrome.storage.sync, syncRemovals);
  await removeBestEffort(chrome.storage.local, localRetired);
}

// Version 1.0.0 let a person point the OpenAI engine at any server, their own
// computer included. The address is fixed now, so titles meant for that server
// would go to OpenAI. Such an engine becomes Offline smart mode once, and this
// Sync flag lets the popup say why until the person has read it.
const RETIRED_OPENAI_ADDRESS = 'openaiBaseUrl';
export const OPENAI_ADDRESS_NOTICE_KEY = 'openaiAddressNotice';

/** Whether a saved address leads to another server than the OpenAI engine's own. */
function isOtherServer(address) {
  const saved = String(address || '').trim();
  if (!saved) return false;
  try {
    return new URL(saved).origin !== new URL(PROVIDER_CATALOG.openai.baseUrl).origin;
  } catch {
    // Not an address of OpenAI either, such as one without its scheme.
    return true;
  }
}

async function retireOpenaiAddress(preferences) {
  if (!Object.hasOwn(preferences, RETIRED_OPENAI_ADDRESS)) return;
  if (preferences.provider === 'openai' && isOtherServer(preferences[RETIRED_OPENAI_ADDRESS])) {
    // Re-read just before the write, as above: a choice saved meanwhile is kept.
    const keys = ['provider', 'setupChoice'];
    const fresh = await chrome.storage.sync.get(keys);
    for (const key of keys) {
      if (Object.hasOwn(fresh, key)) preferences[key] = fresh[key]; else delete preferences[key];
    }
    if (preferences.provider === 'openai') {
      const update = {
        provider: 'offline',
        [OPENAI_ADDRESS_NOTICE_KEY]: true,
        // Emptied in the same write, so a failed removal below cannot undo a
        // later, deliberate choice of OpenAI.
        [RETIRED_OPENAI_ADDRESS]: '',
        ...(preferences.setupChoice === 'cloud' ? { setupChoice: 'offline' } : {})
      };
      await chrome.storage.sync.set(update);
      Object.assign(preferences, update);
    }
  }
  delete preferences[RETIRED_OPENAI_ADDRESS];
  await removeBestEffort(chrome.storage.sync, [RETIRED_OPENAI_ADDRESS]);
}

/**
 * Written with a deliberate choice of OpenAI: an old address that could not be
 * removed while another engine was in use would otherwise undo the choice at the
 * next load, which removes the empty value.
 */
async function emptiedOpenaiAddress() {
  const saved = await chrome.storage.sync.get(RETIRED_OPENAI_ADDRESS);
  return saved[RETIRED_OPENAI_ADDRESS] ? { [RETIRED_OPENAI_ADDRESS]: '' } : {};
}

// The engine and the strategy that the person last chose or confirmed on this
// computer: { provider, groupingStrategy }. The settings themselves follow them
// through Chrome Sync, but a choice made on another computer must not start
// sending the tabs of this one. No record means an update from a version
// without one, where the saved settings count as chosen here.
export const ENGINE_HERE_KEY = 'foldnex_engine_here_v1';

// Set for the browser session by a new installation, so that a record that could
// not be written is still written as the one of a new installation later.
const FRESH_INSTALL_KEY = 'foldnex_fresh_install_v1';

const strategyOf = value => (value === 'site' ? 'site' : 'task');

/** The saved engine when it would send tab data and was not chosen on this computer, otherwise null. */
export function engineToConfirm(settings) {
  const here = settings?.[ENGINE_HERE_KEY];
  if (!here || strategyOf(settings.groupingStrategy) === 'site' || !sendsTabData(settings)) return null;
  const provider = resolveProvider(settings.provider);
  return here.provider === provider && strategyOf(here.groupingStrategy) === 'task' ? null : provider;
}

/** Whether a change in Sync led away from `engine` for By task: if it comes back later, another computer chose it. */
export function choiceMovedOn(changes, engine) {
  return Boolean(changes.provider && resolveProvider(changes.provider.newValue) !== engine) ||
    Boolean(changes.groupingStrategy && strategyOf(changes.groupingStrategy.newValue) === 'site');
}

/** The settings a cleanup on this computer runs with: an engine still to be confirmed gives way to Offline smart mode. */
export function settingsHere(settings) {
  return { ...settings, provider: engineToConfirm(settings) ? DEFAULT_PROVIDER : resolveProvider(settings?.provider) };
}

/** Write the record; every caller holds the settings lock. */
async function writeEngineHere(provider, groupingStrategy) {
  await chrome.storage.local.set({
    [ENGINE_HERE_KEY]: { provider: resolveProvider(provider), groupingStrategy: strategyOf(groupingStrategy) }
  });
}

/**
 * What follows a choice that is saved already. Without its record the engine asks
 * to be confirmed, so a failure is logged and told to `onUnrecorded`, not thrown.
 */
async function afterChoice(task, onUnrecorded) {
  try {
    await task();
  } catch (error) {
    console.warn('[Foldnex] Could not note the engine chosen on this computer:', error?.message);
    onUnrecorded?.();
  }
}

/** The saved engine and strategy with the record of this computer: what engineToConfirm and settingsHere need. */
export async function readEngineChoice() {
  const [saved, local] = await Promise.all([
    chrome.storage.sync.get(['provider', 'groupingStrategy']), chrome.storage.local.get(ENGINE_HERE_KEY)
  ]);
  return { provider: saved.provider, groupingStrategy: saved.groupingStrategy, [ENGINE_HERE_KEY]: local[ENGINE_HERE_KEY] };
}

/**
 * Begin the record where there is none. After an update the saved engine and
 * strategy count as chosen here; on a `fresh` install they came from another
 * computer through Sync.
 */
export function startEngineRecord({ fresh = false } = {}) {
  return withSecretLock(async () => {
    if (fresh) await chrome.storage.session?.set({ [FRESH_INSTALL_KEY]: true }).catch(() => {});
    if (Object.hasOwn(await chrome.storage.local.get(ENGINE_HERE_KEY), ENGINE_HERE_KEY)) return;
    const saved = fresh ? {} : await chrome.storage.sync.get(['provider', 'groupingStrategy']);
    await writeEngineHere(saved.provider, saved.groupingStrategy);
  });
}

/** Write the record of a new installation if that failed before. Where it exists, nothing changes. */
export async function retryEngineRecord() {
  const session = await chrome.storage.session?.get(FRESH_INSTALL_KEY);
  if (session?.[FRESH_INSTALL_KEY]) await startEngineRecord({ fresh: true });
}

/** The person wants the engine chosen on another computer here too. */
export function confirmEngineHere(provider) {
  return withSecretLock(() => writeEngineHere(provider, 'task'));
}

async function removeBestEffort(area, keys) {
  if (!keys.length) return;
  try {
    await area.remove(keys);
  } catch (error) {
    console.warn('[Foldnex] Could not remove retired settings; will retry:', error?.message);
  }
}

async function trustLocalStorage() {
  if (chrome.storage.local.setAccessLevel) {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  }
}

export function loadSettings() {
  return withSecretLock(async () => {
    await trustLocalStorage();
    const [preferences, local] = await Promise.all([
      chrome.storage.sync.get(), chrome.storage.local.get([...PROVIDER_SECRET_KEYS, OLLAMA_TOKEN_SERVER_KEY, ...RETIRED_LOCAL_KEYS, ANTHROPIC_PROFILE_KEY, ENGINE_HERE_KEY])
    ]);
    const localRetired = RETIRED_LOCAL_KEYS.filter(key => Object.hasOwn(local, key));
    for (const key of localRetired) delete local[key];
    await retireNano(preferences, localRetired);
    await retireOpenaiAddress(preferences);
    const legacyKeys = PROVIDER_SECRET_KEYS.filter(key => Object.hasOwn(preferences, key));
    const migrated = {};
    for (const key of legacyKeys) {
      // An explicitly cleared local key must never be revived from Sync.
      if (!Object.hasOwn(local, key) && typeof preferences[key] === 'string') {
        migrated[key] = preferences[key];
      }
    }
    // A token saved before its server was noted belongs to the address saved now.
    if ((migrated.ollamaApiKey || local.ollamaApiKey) && !Object.hasOwn(local, OLLAMA_TOKEN_SERVER_KEY)) {
      migrated[OLLAMA_TOKEN_SERVER_KEY] = ollamaServer(preferences.ollamaBaseUrl);
    }
    if (Object.keys(migrated).length) {
      await chrome.storage.local.set(migrated);
      Object.assign(local, migrated);
    }
    // Remove only after successful local persistence. Failure preserves the source.
    if (legacyKeys.length) await chrome.storage.sync.remove(legacyKeys);
    for (const key of PROVIDER_SECRET_KEYS) delete preferences[key];
    // The chosen Claude model's capability profile (no key in it) is made the
    // one every request in this context uses, so Settings, the popup and the
    // service worker send the same thinking and effort fields.
    registerAnthropicModelProfile(local[ANTHROPIC_PROFILE_KEY]);
    return { ...preferences, ...local };
  });
}

/**
 * Save `provider` and `setupChoice` (with any keys written alongside them)
 * under the settings lock the Nano move holds, so neither overwrites the other.
 * An engine also counts as chosen on this computer, and answers the notice about
 * a retired OpenAI address. With `ifUnset`, write only when no engine is saved
 * yet (the install default); resolves to whether it wrote. `onUnrecorded` is
 * called when the choice is saved but may not count as made on this computer.
 */
export function saveEngineChoice(values, { ifUnset = false, onUnrecorded = null } = {}) {
  return withSecretLock(async () => {
    if (ifUnset) {
      const { provider } = await chrome.storage.sync.get(['provider']);
      if (provider) return false;
    }
    await chrome.storage.sync.set(values.provider === 'openai' ? { ...values, ...await emptiedOpenaiAddress() } : values);
    if (values.provider) {
      await afterChoice(async () => {
        const saved = await chrome.storage.sync.get(['groupingStrategy', OPENAI_ADDRESS_NOTICE_KEY]);
        await writeEngineHere(values.provider, saved.groupingStrategy);
        if (Object.hasOwn(saved, OPENAI_ADDRESS_NOTICE_KEY)) await chrome.storage.sync.remove(OPENAI_ADDRESS_NOTICE_KEY);
      }, onUnrecorded);
    }
    return true;
  });
}

/** Save the grouping strategy. It counts as chosen on this computer; the engine beside it does so only if it did before. */
export function saveGroupingStrategy(groupingStrategy, { onUnrecorded = null } = {}) {
  return withSecretLock(async () => {
    await chrome.storage.sync.set({ groupingStrategy });
    await afterChoice(async () => {
      const here = (await chrome.storage.local.get(ENGINE_HERE_KEY))[ENGINE_HERE_KEY];
      const { provider } = here || await chrome.storage.sync.get(['provider']);
      await writeEngineHere(provider, groupingStrategy);
    }, onUnrecorded);
  });
}

/** Save credentials on this computer. An Ollama token comes with its server, so one write holds both. */
export function saveProviderSecrets(values) {
  const secrets = Object.fromEntries(Object.entries(values || {})
    .filter(([key, value]) => (secretKeys.has(key) || key === OLLAMA_TOKEN_SERVER_KEY) && typeof value === 'string'));
  return withSecretLock(async () => {
    if (!Object.keys(secrets).length) return;
    await trustLocalStorage();
    await chrome.storage.local.set(secrets);
    await chrome.storage.sync.remove(Object.keys(secrets));
  });
}
