import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const guide = read('docs/user-guide.md');

test('the repository map names every file in src/ and no other', () => {
  const map = read('docs/reference.md').split('## Repository map')[1];
  const named = [...map.matchAll(/^(src\/\S+)/gm)].map(match => match[1]);
  const files = fs.readdirSync(new URL('../src/', import.meta.url)).map(name => `src/${name}`);
  assert.deepEqual(named.sort(), files.sort());
  assert.match(map, /^tokens\.css /m);
});

// The names a person looks for on the page after reading them in the guide.
const CONTROLS = {
  'popup.html': [
    'Clean up and group', 'Which tabs will close', 'Ungroup this window', 'Group again from scratch', 'Apply', 'Keep current',
    'Run from toolbar', 'Rules and settings', 'Offline smart mode', 'Cloud AI', 'By task'
  ],
  'popup.js': ['Ask for a new plan', 'Access needed'],
  'options/options.html': [
    'Change engine', 'Save provider', 'Test connection', 'Refresh models', 'Use the default address', 'Priority processing', 'Saved keys',
    'This site only', 'This site and everything below it', 'Import', 'Export', 'Keep mine', 'Use the file', 'Undo', 'Clear all rules and memory',
    'Auto-group new tabs', 'Auto-collapse new groups', 'Last cleanup', 'Clear last run', 'Provider request usage since last cleared', 'Clear provider usage'
  ],
  'options/options.js': ['Remove saved key', 'Edit', 'Remove']
};

test('the user guide calls the controls what the pages call them', () => {
  for (const [page, names] of Object.entries(CONTROLS)) {
    const source = read(page);
    for (const name of names) {
      const shown = page.endsWith('.html') ? new RegExp(`>\\s*${name}\\s*<`) : new RegExp(`'${name}'`);
      assert.match(source, shown, `${page} shows "${name}"`);
      assert.ok(guide.includes(`**${name}**`), `the user guide names "${name}"`);
    }
  }
});

test('no document sends a person to a control by a name it no longer has', () => {
  const retired = ['Ungroup current window', 'Clear run history', 'Clear all rules**', 'Import JSON', 'Export JSON', 'Rules & memory', 'Grouping engines'];
  const documents = ['README.md', 'docs/user-guide.md', 'docs/reference.md', 'docs/architecture/product.md', 'docs/development/chromewebstore.md', '.github/SUPPORT.md'];
  for (const file of documents) {
    const text = read(file);
    for (const name of retired) assert.ok(!text.includes(name), `${file} still says "${name}"`);
  }
});
