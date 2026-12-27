// Provider request shapes that only the per-tab label tests used to cover,
// now sent through the plan request (planWindowWithCloud). The label requests
// themselves are gone.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildPlanSystem,
  ollamaKeepAlive,
  planGeminiSchema,
  planJsonSchema,
  planRequestBudget,
  planWindowWithCloud,
  supportsOpenAIStructuredOutputs
} from '../src/ai-engine.js';

function makeTabs(count, startId = 700001) {
  const topics = [
    ['Easy ramen recipe', 'https://www.justonecookbook.com/recipes/ramen/'],
    ['Cheap flights to Tokyo', 'https://www.skyscanner.net/transport/flights/lond/tyoa/'],
    ['React hooks reference', 'https://react.dev/reference/react/hooks']
  ];
  return Array.from({ length: count }, (_, index) => {
    const [title, url] = topics[index % topics.length];
    return { id: startId + index, title: `${title} ${index}`, url: `${url}?session=secret${index}` };
  });
}

function installFetchMock(respond) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    const request = { url, headers: options.headers, body: JSON.parse(options.body), signal: options.signal };
    requests.push(request);
    return respond(request, requests.length - 1);
  };
  return { requests, restore() { globalThis.fetch = original; } };
}

function chatResponse(content, model = 'gpt-6-luna') {
  return {
    ok: true,
    async json() {
      return {
        model,
        choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 64 } }
      };
    }
  };
}

function httpError(status, message, param = null) {
  return {
    ok: false,
    status,
    statusText: 'Error',
    async json() { return { error: { message, param } }; }
  };
}

const FOLDERS = { folders: [{ name: 'Japan Trip', ids: [0, 1] }] };

test('a Gemini plan request uses the folder responseSchema and the key header, and skips thought parts', async () => {
  let request;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    request = { url, headers: options.headers, body: JSON.parse(options.body) };
    return {
      ok: true,
      async json() {
        return {
          candidates: [{ content: { parts: [
            { thought: true, text: 'thinking' },
            { text: JSON.stringify(FOLDERS) }
          ] } }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10, thoughtsTokenCount: 5, totalTokenCount: 65 }
        };
      }
    };
  };
  try {
    const result = await planWindowWithCloud(makeTabs(3), 2, {
      provider: 'gemini_api',
      geminiApiKey: 'test-only',
      geminiModel: 'gemini-2.5-flash-lite'
    }, { recordUsage: false });
    assert.ok(request.url.endsWith('/models/gemini-2.5-flash-lite:generateContent'));
    assert.equal(request.headers['x-goog-api-key'], 'test-only');
    assert.equal(request.body.system_instruction.parts[0].text, buildPlanSystem(2));
    const config = request.body.generationConfig;
    assert.equal(config.responseMimeType, 'application/json');
    assert.deepEqual(config.responseSchema, planGeminiSchema());
    assert.deepEqual(result.json, FOLDERS, 'thought parts are not part of the answer');
    const { promptTokens, completionTokens, totalTokens, reasoningTokens } = result.meta.usage;
    assert.deepEqual({ promptTokens, completionTokens, totalTokens, reasoningTokens },
      { promptTokens: 50, completionTokens: 15, totalTokens: 65, reasoningTokens: 5 }, 'thinking is part of the output, as for the other engines');
  } finally {
    globalThis.fetch = original;
  }
});

test('provider details: OpenRouter headers, a missing key and Responses-only models', async () => {
  const fetchMock = installFetchMock(request => chatResponse(FOLDERS, request.body.model));
  try {
    await planWindowWithCloud(makeTabs(2), 2, { provider: 'openrouter', openrouterApiKey: 'test-only' }, { recordUsage: false });
    assert.equal(fetchMock.requests[0].headers['X-OpenRouter-Title'], 'Foldnex');
    assert.equal(fetchMock.requests[0].headers['HTTP-Referer'], 'https://github.com/magrathean-uk/foldnex');
    assert.equal(fetchMock.requests[0].body.response_format.type, 'json_object');

    await assert.rejects(
      planWindowWithCloud(makeTabs(2), 2, { provider: 'openai', openaiApiKey: 'test-only', openaiModel: 'gpt-5-pro' }, { recordUsage: false }),
      /requires the OpenAI Responses API/
    );
    await assert.rejects(planWindowWithCloud(makeTabs(2), 2, { provider: 'openai' }, { recordUsage: false }), /API key is not configured/);
    assert.equal(fetchMock.requests.length, 1);
  } finally {
    fetchMock.restore();
  }
});

test('OpenAI gets a strict schema only for Structured Outputs models on its own endpoint', async () => {
  const supported = [
    'gpt-6-luna', 'gpt-6-luna-2026-03-01', 'gpt-6', 'gpt-5', 'gpt-5.4-nano', 'gpt-5-mini', 'gpt-4.1', 'gpt-4.1-mini-2025-04-14',
    'gpt-4o', 'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20', 'gpt-4o-mini', 'gpt-4o-mini-2024-07-18',
    'o1', 'o1-2024-12-17', 'o3', 'o3-mini', 'o4-mini', 'ft:gpt-4o-2024-08-06:acme::abc123'
  ];
  const unsupported = [
    'gpt-4-turbo', 'gpt-4', 'gpt-3.5-turbo', 'gpt-4o-2024-05-13', 'chatgpt-4o-latest', 'gpt-4o-audio-preview',
    'o1-mini', 'o1-preview-2024-09-12', 'gpt-4.10', 'ft:gpt-3.5-turbo-0125:acme::abc123'
  ];
  for (const model of supported) assert.equal(supportsOpenAIStructuredOutputs(model), true, model);
  for (const model of unsupported) assert.equal(supportsOpenAIStructuredOutputs(model), false, model);
  assert.equal(supportsOpenAIStructuredOutputs('gpt-6-luna', 'https://api.openai.com/v1/'), true);
  assert.equal(supportsOpenAIStructuredOutputs('gpt-6-luna', 'https://proxy.example.com/v1'), false);

  const fetchMock = installFetchMock(request => chatResponse(FOLDERS, request.body.model));
  try {
    const tabs = makeTabs(3);
    const legacy = await planWindowWithCloud(tabs, 2, { provider: 'openai', openaiApiKey: 'test-only', openaiModel: 'gpt-4-turbo' }, { recordUsage: false });
    await planWindowWithCloud(tabs, 2, { provider: 'openai', openaiApiKey: 'test-only', openaiModel: 'gpt-4.1-mini' }, { recordUsage: false });
    await planWindowWithCloud(tabs, 2, { provider: 'openai', openaiApiKey: 'test-only', openaiBaseUrl: 'https://proxy.example.com/v1/' }, { recordUsage: false });
    // A saved override never moves OpenAI off its own endpoint (D40), so the schema stays strict.
    assert.deepEqual(fetchMock.requests.map(request => request.body.response_format.type), ['json_object', 'json_schema', 'json_schema']);
    assert.deepEqual(fetchMock.requests[1].body.response_format.json_schema.schema, planJsonSchema());
    assert.equal(fetchMock.requests[2].url, 'https://api.openai.com/v1/chat/completions');
    assert.deepEqual(legacy.json, FOLDERS, 'a JSON mode answer comes back for local validation');
    assert.equal(fetchMock.requests.some(request => 'prompt_cache_key' in request.body), false);
  } finally {
    fetchMock.restore();
  }
});

test('a plan rejected for its response_format is reported as such and not sent again', async () => {
  const settings = { provider: 'openai', openaiApiKey: 'test-only', openaiModel: 'gpt-4o-2024-08-06' };
  // A private window's plan: what one case rejects is not remembered for the next.
  const ask = (extra = {}) => planWindowWithCloud(makeTabs(2), 2, { ...settings, ...extra }, { recordUsage: false });
  const cases = [
    [httpError(400, "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model.", 'response_format'), {}, true],
    // A 400 that names only json_schema in its message is recognised too.
    [httpError(400, 'json_schema is not supported for this snapshot'), {}, true],
    // Any other rejection, one of a JSON-mode request or a server error says nothing about the schema.
    [httpError(400, 'max_completion_tokens is too large', 'max_completion_tokens'), {}, false],
    [httpError(400, 'response_format is not supported', 'response_format'), { openaiModel: 'gpt-4-turbo' }, false],
    [httpError(500, 'response_format backend unavailable', 'response_format'), {}, false]
  ];
  for (const [response, extra, schemaRejected] of cases) {
    const fetchMock = installFetchMock(() => response);
    try {
      await assert.rejects(ask(extra), error => {
        assert.equal(error.status, response.status);
        assert.equal(Boolean(error.schemaRejected), schemaRejected, error.message);
        return true;
      });
      assert.equal(fetchMock.requests.length, 1, 'one request, whatever the answer');
    } finally {
      fetchMock.restore();
    }
  }
});

test('a model that may think without being asked gets room for it; one known not to does not', async () => {
  const bare = planRequestBudget(2, 'none');
  const roomy = planRequestBudget(2, 'low');
  assert.ok(roomy > bare);
  const cases = [
    [{ provider: 'gemini_api', geminiApiKey: 'test-only', geminiModel: 'gemini-flash-latest' }, roomy],
    [{ provider: 'gemini_api', geminiApiKey: 'test-only', geminiModel: 'gemini-2.0-flash' }, bare],
    [{ provider: 'xai', xaiApiKey: 'test-only', xaiModel: 'grok-4' }, roomy],
    [{ provider: 'openrouter', openrouterApiKey: 'test-only', openrouterModel: 'x-ai/grok-4' }, roomy],
    [{ provider: 'openrouter', openrouterApiKey: 'test-only', openrouterModel: 'meta-llama/llama-3.3-70b-instruct' }, bare],
    [{ provider: 'openai', openaiApiKey: 'test-only', openaiModel: 'gpt-4-turbo' }, bare],
    [{ provider: 'ollama', ollamaModel: 'synthetic-local-model' }, roomy],
    [{ provider: 'ollama' }, bare]
  ];
  for (const [settings, budget] of cases) {
    const name = `${settings.provider} ${Object.values(settings).at(-1)}`;
    const fetchMock = installFetchMock(request => (request.body.contents
      ? { ok: true, async json() { return { candidates: [{ content: { parts: [{ text: JSON.stringify(FOLDERS) }] } }] }; } }
      : chatResponse(FOLDERS)));
    try {
      await planWindowWithCloud(makeTabs(2), 2, settings, { recordUsage: false });
      const { body } = fetchMock.requests[0];
      assert.equal(body.generationConfig?.maxOutputTokens ?? body.max_completion_tokens ?? body.max_tokens, budget, name);
      // The room comes without a foreign field.
      assert.equal(body.generationConfig?.thinkingConfig ?? body.reasoning ?? body.reasoning_effort, undefined, name);
    } finally {
      fetchMock.restore();
    }
  }
});

test('Ollama gets keep_alive from the unload setting; other providers do not', async () => {
  assert.deepEqual(
    ['immediately', '2m', '5m', '15m', '60m', 'never', undefined, 'forever'].map(ollamaKeepAlive),
    [0, '2m', '5m', '15m', '60m', -1, '5m', '5m']
  );
  const fetchMock = installFetchMock(() => chatResponse(FOLDERS));
  const tabs = makeTabs(2);
  const plan = settings => planWindowWithCloud(tabs, 2, settings, { recordUsage: false });
  const lastBody = () => fetchMock.requests.at(-1).body;
  try {
    for (const [setting, expected] of [['immediately', 0], ['2m', '2m'], ['5m', '5m'], ['15m', '15m'], ['60m', '60m'], ['never', -1]]) {
      await plan({ provider: 'ollama', modelUnloadAfter: setting });
      assert.equal(fetchMock.requests.at(-1).url, 'http://localhost:11434/v1/chat/completions');
      assert.equal(lastBody().keep_alive, expected, setting);
    }

    // Unset, it is '5m'; another loopback address follows the same setting.
    await plan({ provider: 'ollama' });
    assert.equal(lastBody().keep_alive, '5m');
    await plan({ provider: 'ollama', ollamaBaseUrl: 'http://127.0.0.1:11434/v1', modelUnloadAfter: 'never' });
    assert.equal(lastBody().keep_alive, -1);

    // Cloud providers keep their own policy.
    await plan({ provider: 'openai', openaiApiKey: 'test-only', modelUnloadAfter: 'never' });
    assert.equal('keep_alive' in lastBody(), false);
  } finally {
    fetchMock.restore();
  }
});

test('plan schemas keep integer folder ids and each provider’s object rules', () => {
  const strict = planJsonSchema();
  const gemini = planGeminiSchema();
  for (const schema of [strict, gemini]) {
    assert.deepEqual(schema.required, ['folders']);
    const folder = schema.properties.folders.items;
    assert.deepEqual(folder.required, ['name', 'ids']);
    assert.equal(folder.properties.ids.items.type, schema === strict ? 'integer' : 'INTEGER');
  }
  assert.equal(strict.additionalProperties, false);
  assert.equal(strict.properties.folders.items.additionalProperties, false);
  assert.deepEqual(gemini.properties.folders.items.propertyOrdering, ['name', 'ids']);
});
