import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';
import { executeTabGrouping, hasExplicitColor, mergeGroupsByName } from '../src/grouper.js';
import { installBrowser, makeTabs } from './plan-harness.js';

function addRule(local, host, category, color) {
  local.foldnex_learning_schema_version = 2;
  const rules = local[LearningCache.STORAGE_KEY] || [];
  local[LearningCache.STORAGE_KEY] = [...rules, { pattern: `${host}/*`, category, color, source: 'manual_rule', confidence: 1, userOverride: true }];
}

function colourByTitle(calls) {
  return Object.fromEntries(calls.update.map(call => [call.title, call.color]));
}

test('two adjacent deliberate rule colours both keep the chosen colour', async () => {
  const tabs = makeTabs(1, 100, { count: 4 });
  tabs[0].url = 'https://alpha.example.com/a';
  tabs[1].url = 'https://alpha.example.com/b';
  tabs[2].url = 'https://beta.example.com/a';
  tabs[3].url = 'https://beta.example.com/b';
  const { local, calls } = installBrowser(tabs);
  addRule(local, 'alpha.example.com', 'Alpha', 'red');
  addRule(local, 'beta.example.com', 'Beta', 'red');
  await executeTabGrouping(1, { provider: 'offline', groupingStrategy: 'task' });
  const colours = colourByTitle(calls);
  assert.equal(colours.Alpha, 'red');
  assert.equal(colours.Beta, 'red');
});

test('an automatic colour beside a deliberate one rotates, the deliberate one stays', async () => {
  const build = () => {
    const tabs = makeTabs(1, 200, { count: 4 });
    tabs[0].url = 'https://alpha.example.com/a';
    tabs[1].url = 'https://alpha.example.com/b';
    tabs[2].url = 'https://beta.example.org/a';
    tabs[3].url = 'https://beta.example.org/b';
    return tabs;
  };
  const settings = { provider: 'offline', groupingStrategy: 'site' };

  // Baseline: what the automatic group asks for when nothing precedes it.
  const base = installBrowser(build().slice(2));
  await executeTabGrouping(1, settings);
  const automatic = base.calls.update[0];

  const { local, calls } = installBrowser(build());
  addRule(local, 'alpha.example.com', 'Alpha', automatic.color);
  await executeTabGrouping(1, settings);
  const alpha = calls.update.find(call => call.title === 'Alpha');
  const beta = calls.update.find(call => call.title === automatic.title);
  assert.ok(alpha && beta, 'both groups are placed');
  assert.equal(alpha.color, automatic.color, 'the deliberate colour stays');
  assert.notEqual(beta.color, alpha.color, 'the automatic neighbour rotates');
});

test('a saved rename keeps its colour beside the same one, also when it equals the automatic colour', async () => {
  const settings = { provider: 'offline', groupingStrategy: 'site' };
  const tabs = makeTabs(1, 300, { count: 4 });
  tabs[0].url = 'https://alpha.example.com/a';
  tabs[1].url = 'https://alpha.example.com/b';
  tabs[2].url = 'https://www.sample-ledger.org/a';
  tabs[3].url = 'https://www.sample-ledger.org/b';
  const base = installBrowser(tabs.slice(2).map(tab => ({ ...tab })));
  await executeTabGrouping(1, settings);
  const automatic = base.calls.update[0].color;

  const { local, calls } = installBrowser(tabs);
  addRule(local, 'alpha.example.com', 'Alpha', automatic);
  await LearningCache.learnGroupRename(tabs.slice(2), 'Taxes', automatic);
  await executeTabGrouping(1, settings);
  assert.deepEqual(colourByTitle(calls), { Alpha: automatic, Taxes: automatic });
});

test('same-name merges: the explicit colour wins, else the first colour', () => {
  const merged = mergeGroupsByName([
    { name: 'Docs', color: 'blue', tabIds: [1] },
    { name: 'docs', color: 'green', kind: 'rule', tabIds: [2] },
    { name: 'Other', color: 'pink', tabIds: [3] },
    { name: 'Other', color: 'cyan', tabIds: [4] },
    { name: 'Saved', color: 'red', colorExplicit: true, tabIds: [5] },
    { name: 'saved', color: 'purple', kind: 'rule', tabIds: [6] }
  ]);
  assert.deepEqual(merged.map(g => [g.name, g.color, g.tabIds]), [
    ['Docs', 'green', [1, 2]], ['Other', 'pink', [3, 4]], ['Saved', 'red', [5, 6]]
  ]);
});

test('Review Later keeps grey beside another grey group, and batches stay consistent', async () => {
  assert.equal(hasExplicitColor({ name: 'Review Later', kind: 'review', color: 'grey' }), true);
  const merged = mergeGroupsByName([
    { name: 'Review Later', color: 'grey', kind: 'review', tabIds: [1] },
    { name: 'Review Later', color: 'grey', kind: 'review', tabIds: [2] }
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].color, 'grey');
  assert.deepEqual(merged[0].tabIds, [1, 2]);
});

test('By site category: a rule that names a category\'s group gives it the rule\'s colour, but Review Later stays grey', async () => {
  const tabs = makeTabs(1, 300, { count: 6 });
  tabs[0].url = 'https://mail.google.com/mail/first';
  tabs[1].url = 'https://mail.google.com/mail/second';
  tabs[2].url = 'https://wiki.example.com/mail';
  tabs[3].url = 'https://notes.example.com/later';
  const { local, calls } = installBrowser(tabs);
  addRule(local, 'wiki.example.com', 'Email', 'red');
  addRule(local, 'notes.example.com', 'Review Later', 'red');
  const result = await executeTabGrouping(1, { provider: 'offline', groupingStrategy: 'site' });
  assert.deepEqual(result.groups.map(group => [group.name, group.tabIds.length]), [['Email', 3], ['Review Later', 3]]);
  assert.deepEqual(colourByTitle(calls), { Email: 'red', 'Review Later': 'grey' });
});
