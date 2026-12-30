import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';
import { executeTabGrouping, mergeGroupsByName } from '../src/grouper.js';
import { installBrowser, makeTabs } from './plan-harness.js';

function addRule(local, host, category, color) {
  local.foldnex_learning_schema_version = 2;
  const rules = local[LearningCache.STORAGE_KEY] || [];
  local[LearningCache.STORAGE_KEY] = [...rules, { pattern: `${host}/*`, category, color, source: 'manual_rule', confidence: 1, userOverride: true }];
}

function colourByTitle(calls) {
  return Object.fromEntries(calls.update.map(call => [call.title, call.color]));
}

test('a deliberate colour stays as chosen whatever colour stands beside it', async () => {
  const rows = [
    {
      name: 'two adjacent rule colours that are the same',
      firstId: 100,
      secondHost: 'beta.example.com',
      strategy: 'task',
      arrange: async ({ local }) => {
        addRule(local, 'alpha.example.com', 'Alpha', 'red');
        addRule(local, 'beta.example.com', 'Beta', 'red');
      },
      check: ({ calls, name }) => {
        const colours = colourByTitle(calls);
        assert.equal(colours.Alpha, 'red', name);
        assert.equal(colours.Beta, 'red', name);
      }
    },
    {
      name: 'an automatic colour beside a rule colour',
      firstId: 200,
      secondHost: 'beta.example.org',
      strategy: 'site',
      baseline: true,
      arrange: async ({ local, automatic }) => addRule(local, 'alpha.example.com', 'Alpha', automatic.color),
      check: ({ calls, automatic, name }) => {
        const alpha = calls.update.find(call => call.title === 'Alpha');
        const beta = calls.update.find(call => call.title === automatic.title);
        assert.ok(alpha && beta, `${name}: both groups are placed`);
        assert.equal(alpha.color, automatic.color, `${name}: the deliberate colour stays`);
        assert.notEqual(beta.color, alpha.color, `${name}: the automatic neighbour rotates`);
      }
    },
    {
      name: 'a saved rename beside a rule of the same colour, which is also the automatic one',
      firstId: 300,
      secondHost: 'www.sample-ledger.org',
      strategy: 'site',
      baseline: true,
      arrange: async ({ local, tabs, automatic }) => {
        addRule(local, 'alpha.example.com', 'Alpha', automatic.color);
        await LearningCache.learnGroupRename(tabs.slice(2), 'Taxes', automatic.color);
      },
      check: ({ calls, automatic, name }) => {
        assert.deepEqual(colourByTitle(calls), { Alpha: automatic.color, Taxes: automatic.color }, name);
      }
    }
  ];
  for (const { name, firstId, secondHost, strategy, baseline, arrange, check } of rows) {
    const settings = { provider: 'offline', groupingStrategy: strategy };
    const tabs = makeTabs(1, firstId, { count: 4 });
    tabs[0].url = 'https://alpha.example.com/a';
    tabs[1].url = 'https://alpha.example.com/b';
    tabs[2].url = `https://${secondHost}/a`;
    tabs[3].url = `https://${secondHost}/b`;
    // Baseline: what the automatic group asks for when nothing precedes it.
    let automatic;
    if (baseline) {
      const base = installBrowser(tabs.slice(2).map(tab => ({ ...tab })));
      await executeTabGrouping(1, settings);
      automatic = base.calls.update[0];
    }
    const { local, calls } = installBrowser(tabs);
    await arrange({ local, tabs, automatic });
    await executeTabGrouping(1, settings);
    check({ calls, automatic, name });
  }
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
