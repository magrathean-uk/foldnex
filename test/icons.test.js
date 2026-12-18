import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
const script = await readFile(new URL('scripts/package-store.sh', root), 'utf8');

function pngSize(buffer) {
  assert.equal(buffer.subarray(1, 4).toString('latin1'), 'PNG');
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
}

test('extension and action icon declarations agree and name real, correctly sized PNGs', async () => {
  assert.deepEqual(manifest.action.default_icon, manifest.icons);
  for (const [size, file] of Object.entries(manifest.icons)) {
    const buffer = await readFile(new URL(file, root));
    assert.deepEqual(pngSize(buffer), [Number(size), Number(size)], file);
  }
});

test('every declared icon and the symbol font with its licence are in the package list', () => {
  for (const file of Object.values(manifest.icons)) {
    assert.ok(script.includes(`  ${file}\n`), `${file} missing from package-store.sh`);
  }
  for (const file of ['icons/material-symbols-rounded.ttf', 'icons/material-symbols-LICENSE.txt']) {
    assert.ok(script.includes(`  ${file}\n`), `${file} missing from package-store.sh`);
  }
});

test('the runtime 128px icon is the store icon and icon.svg stays out of the package', async () => {
  const [runtime, store] = await Promise.all([
    readFile(new URL('icons/icon128.png', root)),
    readFile(new URL('store-assets/store-icon-128.png', root)),
  ]);
  assert.ok(runtime.equals(store));
  assert.ok(!script.includes('icon.svg'));
});

test('the maintained artwork source is documented', async () => {
  const doc = await readFile(new URL('docs/development/icons.md', root), 'utf8');
  assert.match(doc, /icon-concept-4-tab-tray\.png/);
  assert.match(doc, /material-symbols-LICENSE\.txt/);
});
