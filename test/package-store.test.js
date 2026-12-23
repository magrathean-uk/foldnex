import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const script = await readFile(new URL('../scripts/package-store.sh', import.meta.url), 'utf8');
const files = script.match(/^FILES=\(\n([\s\S]*?)^\)/m)[1].trim().split(/\s+/);

// Neither the person's Git settings nor a Git hook that runs the tests may reach the sample repository.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
Object.assign(env, {
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Sample',
  GIT_AUTHOR_EMAIL: 'sample@example.com',
  GIT_COMMITTER_NAME: 'Sample',
  GIT_COMMITTER_EMAIL: 'sample@example.com'
});

test('the store archive comes from the tagged commit and leads back to it', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'foldnex-package-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = async (file, text) => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), text);
  };
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  const build = (args = [], extra = {}) => spawnSync('bash', ['scripts/package-store.sh', ...args], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });

  for (const file of files) await put(file, `${file}\n`);
  await put('manifest.json', '{ "version": "2026.1.1" }\n');
  await put('scripts/package-store.sh', script);
  await put('.gitignore', '/dist/\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'Sample');
  const commit = git('rev-parse', 'HEAD');
  const archive = path.join(dir, 'dist/foldnex-2026.1.1.zip');

  const untagged = build();
  assert.equal(untagged.status, 1);
  assert.match(untagged.stderr, /not the tag 2026\.1\.1/);

  git('tag', '-a', '2026.1.1', '-m', 'Sample');
  const first = build([], { TZ: 'UTC' });
  assert.equal(first.status, 0, first.stderr);
  const bytes = await readFile(archive);
  assert.ok(bytes.toString('latin1').endsWith(commit), 'the archive does not name its commit');
  assert.match(await readFile(`${archive}.sha256`, 'utf8'), new RegExp(`^# commit ${commit}\\n[0-9a-f]{64} `));

  // Another time zone and newer file times must not change the archive.
  await put('popup.js', 'popup.js\n');
  const second = build([], { TZ: 'Asia/Tokyo' });
  assert.equal(second.status, 0, second.stderr);
  assert.ok(bytes.equals(await readFile(archive)));

  await put('popup.js', 'half finished\n');
  const dirty = build();
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /not committed/);
  assert.ok(bytes.equals(await readFile(archive)), 'a refused build changed the archive');

  const trial = build(['--trial']);
  assert.equal(trial.status, 0, trial.stderr);
  const trialArchive = `dist/foldnex-2026.1.1-trial-${git('rev-parse', '--short', 'HEAD')}.zip`;
  assert.equal(execFileSync('unzip', ['-p', trialArchive, 'popup.js'], { cwd: dir, encoding: 'utf8' }), 'popup.js\n');
});
