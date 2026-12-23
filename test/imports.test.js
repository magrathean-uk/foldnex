import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);

test('every name that a module imports is exported by the module it names', async () => {
  // Chrome refuses the whole module, and with it the page or the worker, when one name is missing.
  const files = ['background.js', 'popup.js', 'options/options.js',
    ...(await readdir(new URL('src/', root))).filter(name => name.endsWith('.js')).map(name => `src/${name}`)];
  let checked = 0;
  for (const file of files) {
    const url = new URL(file, root);
    const source = (await readFile(url, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const [, names, target] of source.matchAll(/^(?:import|export)\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      const exported = await import(new URL(target, url));
      for (const name of names.split(',').map(item => item.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
        assert.ok(name in exported, `${file} imports ${name}, which ${target} does not export`);
        checked++;
      }
    }
    const statements = source.match(/^import\b(?!\s*\()/gm)?.length ?? 0;
    const named = source.match(/^import\s*\{[^}]*\}\s*from\s*['"]/gm)?.length ?? 0;
    assert.equal(named, statements, `${file} has an import that this test does not read`);
  }
  assert.ok(checked > 100, `${checked} names were compared`);
});
