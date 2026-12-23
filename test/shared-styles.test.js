import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { GROUP_COLOUR_ORDER } from '../src/label-vocabulary.js';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('automatic group colours keep their original order, shared by the local engine and plans', async () => {
  assert.deepEqual([...GROUP_COLOUR_ORDER], ['blue', 'green', 'purple', 'orange', 'cyan', 'pink', 'yellow', 'red']);
  for (const file of ['src/local-engine.js', 'src/planner.js']) {
    const source = await read(file);
    assert.ok(!/\['blue', 'green'/.test(source), `${file} holds no second copy of the palette`);
    assert.ok(source.includes('GROUP_COLOUR_ORDER'), `${file} uses the shared order`);
  }
});

test('both headers show the toolbar icon, and primary hover/disabled styles live once in tokens.css', async () => {
  const [tokens, popup, options] = await Promise.all([read('tokens.css'), read('popup.css'), read('options/options.css')]);
  const [popupHtml, optionsHtml] = await Promise.all([read('popup.html'), read('options/options.html')]);
  assert.match(popupHtml, /<img class="brand-mark" src="icons\/icon48\.png" alt="">/);
  assert.match(optionsHtml, /<img class="brand-mark" src="\.\.\/icons\/icon48\.png" alt="">/);
  assert.match(tokens, /\.primary-btn:hover:not\(:disabled\), \.btn\.fill:hover:not\(:disabled\) \{ background: var\(--accent-hover\)/);
  assert.match(tokens, /\.btn\.line:disabled/);
  for (const [name, css] of [['popup.css', popup], ['options.css', options]]) {
    assert.ok(!css.includes('.brand-mark'), `${name} does not redefine the brand mark`);
    assert.ok(!/color-mix/.test(css), `${name} has no private colour mixtures`);
  }
  assert.ok(!/text-decoration: underline/.test(popup.match(/\.primary-btn[^\n]*/g).join('\n')), 'popup primary hover no longer differs');
  // Both themes define the roles the shared rules read.
  for (const role of ['--accent', '--on-accent', '--track', '--tint-accent', '--tint-warning']) {
    assert.ok(tokens.split('@media (prefers-color-scheme: dark)')[0].includes(`${role}:`), `${role} in light`);
  }
});

test('every shared style variable has a user, and every variable used is defined', async () => {
  const sheets = await Promise.all(['tokens.css', 'popup.css', 'options/options.css'].map(read));
  const all = sheets.join('\n');
  const defined = new Set([...all.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
  const used = new Set([...all.matchAll(/var\((--[\w-]+)/g)].map(match => match[1]));
  assert.deepEqual([...used].filter(name => !defined.has(name)), []);
  // options.js builds the group colour names, one for each of Chrome's colours.
  assert.deepEqual([...defined].filter(name => !used.has(name) && !name.startsWith('--group-')), []);
});

test('the unused provider-entering hook and timer are gone', async () => {
  const [js, ...sheets] = await Promise.all([read('options/options.js'), read('popup.css'), read('options/options.css'), read('tokens.css')]);
  assert.ok(!js.includes('providerTransitionId'));
  assert.ok(!js.includes('is-provider-entering'));
  for (const css of sheets) assert.ok(!css.includes('is-provider-entering'));
  assert.ok(js.includes("panel.scrollIntoView"), 'deep-link scrolling to the detail panel stays');
});

test('UK wording and version presentation agree across popup and Settings', async () => {
  const [popupJs, resultText, popupHtml, optionsJs, optionsHtml, manifest] = await Promise.all([
    read('popup.js'), read('src/result-text.js'), read('popup.html'), read('options/options.js'), read('options/options.html'), read('manifest.json')
  ]);
  const { version } = JSON.parse(manifest);
  assert.ok(popupHtml.includes(`>Foldnex ${version}<`));
  assert.ok(optionsHtml.includes(`>Foldnex ${version}<`));
  assert.ok(!/slice\(0, 2\)/.test(popupJs), 'popup shows the full version');
  assert.ok(!/model catalog[^u]/i.test(optionsJs.replace(/\/\/.*$/gm, '')), 'no US spelling in Settings text');
  assert.ok(!/live catalog[^u]/i.test(optionsHtml) && !/provider’s live catalog[^u]/.test(optionsHtml));
  assert.ok(popupHtml.includes('Run from toolbar') && optionsHtml.includes('Run from toolbar'));
  assert.ok(resultText.includes("toLocaleString('en-GB')") && optionsJs.includes("toLocaleString('en-GB')"));
});
