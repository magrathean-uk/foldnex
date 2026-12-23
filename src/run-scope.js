/**
 * Foldnex - Run scope
 * What the saved settings mean for a cleanup: the engine, the strategy and the
 * scope its results are stored under.
 */

import {
  engineSettings,
  labelCacheScope,
  planReasoningEffort,
  providerSettingKey,
  resolveProvider,
  sendsPlanRequest
} from './ai-engine.js';
import { loadSettings, settingsHere } from './settings.js';

// Cloud engines and Ollama now plan the window in one request; results
// cached under the label pipeline are not reused.
const PROMPT_VERSION = 'plan-v1-window';

function modelForSettings(settings) {
  return engineSettings(settings).model || resolveProvider(settings.provider);
}

/**
 * Saved settings with the engine resolved: a value that names no engine, and an
 * engine chosen on another computer only, run as Offline smart mode.
 */
export async function loadGroupingSettings() {
  return settingsHere(await loadSettings());
}

/** Engine, strategy, and the cache scope that results for them are stored under. */
export function getRunScope(settings) {
  const provider = resolveProvider(settings.provider);
  const requestedModel = modelForSettings(settings);
  const groupingStrategy = settings.groupingStrategy === 'site' ? 'site' : 'task';
  // A plan request ignores the saved effort (planReasoningEffort), so its
  // results are scoped by the effort it sends, not the saved one.
  const planEngine = usesPlanRequest(settings);
  const scopeSettings = planEngine
    ? { ...settings, [providerSettingKey(provider, 'reasoningEffort')]: planReasoningEffort(provider, requestedModel) ?? undefined }
    : settings;
  return {
    provider,
    requestedModel,
    groupingStrategy,
    // Offline smart mode results come from the local engine (local-v1), not
    // the rule cascade cached under 'refined' before it.
    cacheScope: `${PROMPT_VERSION}:${groupingStrategy}:${labelCacheScope(scopeSettings)}:${planEngine ? 'plan'
      : provider === 'offline' ? 'local-v1'
        : 'refined'}`
  };
}

/** Engines whose click sends one plan request for the window: cloud engines and Ollama, By task. */
export function usesPlanRequest(settings = {}) {
  return settings?.groupingStrategy !== 'site' && sendsPlanRequest(resolveProvider(settings?.provider));
}
