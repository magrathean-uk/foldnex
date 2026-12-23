import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
const doc = await read('docs/development/icons.md');

test('the documented checksum is that of the bundled icon font', async () => {
  const font = await readFile(new URL('icons/material-symbols-rounded.ttf', root));
  const documented = doc.match(/^\| SHA-256 \| `([0-9a-f]{64})` \|$/m)?.[1];
  assert.equal(documented, createHash('sha256').update(font).digest('hex'));
});

test('every icon a page uses is in the bundled subset', async () => {
  const row = doc.match(/^\| Icons in the font \| (.+) \|$/m)?.[1] || '';
  const bundled = new Set([...row.matchAll(/`([a-z0-9_]+)`/g)].map(match => match[1]));

  const used = new Set();
  for (const file of ['popup.html', 'popup.js', 'options/options.html', 'options/options.js']) {
    const source = await read(file);
    for (const match of source.matchAll(/class="[^"]*\bmaterial-symbols-rounded\b[^"]*"[^>]*>\s*([^<\s]+)\s*</g)) used.add(match[1]);
    // A script changes an icon by writing its name into the element.
    for (const line of source.matchAll(/\bicon\.textContent = ([^;]+);/g)) {
      for (const name of line[1].matchAll(/'([^']+)'/g)) used.add(name[1]);
    }
  }

  // One name from each source, so that an empty search cannot pass.
  assert.ok(used.has('settings'), 'no icon was found in the pages');
  assert.ok(used.has('visibility_off'), 'no icon was found in the scripts');
  for (const name of used) assert.ok(bundled.has(name), `${name} is not in the bundled icon font`);
});
