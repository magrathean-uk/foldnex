// Chrome lets the extension call only the hosts its manifest names. Without a
// matching entry a provider's own cross-origin rules decide, and may block it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { PROVIDER_CATALOG, providerHostPermission, resolveProviderEndpoint } from '../src/ai-engine.js';

test('the manifest names the host of every engine, in the list the engine reads it from, and no other', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const required = new Set();
  const optional = new Set();
  for (const provider of Object.keys(PROVIDER_CATALOG)) {
    if (PROVIDER_CATALOG[provider].mode === 'local') continue;
    const pattern = `${new URL(resolveProviderEndpoint(provider)).origin}/*`;
    const asked = providerHostPermission(provider);
    if (asked) assert.equal(asked, pattern, `${provider} asks for the host it calls`);
    (asked ? optional : required).add(pattern);
  }
  assert.equal(required.size + optional.size, 9);
  assert.deepEqual([...(manifest.host_permissions || [])].sort(), [...required].sort());
  assert.deepEqual([...(manifest.optional_host_permissions || [])].sort(), [...optional].sort());
});
