// Keeps the evaluation scripts loadable while src/ changes. Reads files only: most scripts start
// working when they are imported.
//   node eval/check-imports.mjs
// Fails (exit 1) when
//   1. a live script, or a module it reaches, imports a name that its target file does not export,
//   2. a live script reaches legacy-labels.mjs or lib-legacy.mjs through static imports, or
//   3. a script under eval/ is in neither of the two lists below.
// Dynamic import() is not followed: a live script may load legacy-labels.mjs lazily for a baseline mode
// (run-provider.mjs --mode labels, report-phase1.mjs on a label recording).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EVAL = path.dirname(fileURLToPath(import.meta.url));

// Scripts that must keep running (paths relative to eval/).
const LIVE = [
  'check.mjs', 'check-imports.mjs', 'product-local.mjs', 'upkeep-unseen.mjs', 'run-upkeep-plans.mjs', 'run-engine.mjs', 'run-options.mjs',
  'phase1-lib.mjs', 'run-provider.mjs', 'report-phase1.mjs', 'local-ablation.mjs', 'local-embedders.mjs', 'local-refcheck.mjs',
  'local-upkeep.mjs', 'local-channels.mjs', 'local-cluster.mjs', 'scoring.mjs', 'lib.mjs', 'frozen.mjs', 'provider-claude.mjs', 'provider-summary.mjs',
  'planning-bench.mjs', '../models/make-embedder-fixtures.mjs'
];
// Records that need the removed label pipeline and cannot run ("Historical scripts" in README.md).
const RECORDS = [
  'legacy-labels.mjs', 'lib-legacy.mjs', 'run-local.mjs', 'local-timing.mjs', 'local-classifier.mjs', 'rescore.mjs',
  'local-variants.mjs', 'probe.mjs', 'probe-llm.mjs',
  'nano/common.mjs', 'nano/nano-eval.mjs', 'nano/page.mjs', 'nano/stub-check.mjs'
];
const LEGACY = new Set(['legacy-labels.mjs', 'lib-legacy.mjs']);

/** The names in an import or export clause's braces: as the other module knows them, or as this one does. */
function namesIn(braces, side) {
  return braces.replace(/\/\/.*$/gm, '').split(',').map(part => part.trim().split(/\s+as\s+/).at(side === 'outer' ? 0 : -1)).filter(Boolean);
}

// Both patterns are anchored to the start of a line and comments are not stripped first: a host
// pattern such as "https://example.com/*" inside a string would look like the start of a comment.

/** Static imports and re-exports of a module: [{specifier, names}] (names: the named imports). */
export function staticImports(source) {
  const pattern = /^(?:import|export)\s+([\w$*\s{},]+?)\s+from\s*['"]([^'"]+)['"]|^import\s*['"]([^'"]+)['"]/gm;
  return [...source.matchAll(pattern)].map(match => {
    const braces = match[1]?.match(/\{([^}]*)\}/);
    return { specifier: match[2] || match[3], names: braces ? namesIn(braces[1], 'outer') : [] };
  });
}

/** Names a module exports: declarations and export lists. */
export function exportedNames(source) {
  const names = new Set();
  for (const match of source.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|class|function\s*\*?)\s+([\w$]+)/gm)) names.add(match[1]);
  for (const match of source.matchAll(/^export\s*\{([^}]*)\}/gm)) namesIn(match[1], 'own').forEach(name => names.add(name));
  return names;
}

function listScripts(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['results', 'fixtures', 'data'].includes(entry.name) ? [] : listScripts(full);
    return entry.name.endsWith('.mjs') ? [path.relative(EVAL, full).split(path.sep).join('/')] : [];
  });
}

function main() {
  const errors = new Set();
  const sources = new Map();
  const read = name => {
    if (!sources.has(name)) {
      const file = path.join(EVAL, name);
      sources.set(name, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    }
    return sources.get(name);
  };

  for (const name of listScripts(EVAL)) {
    if (!LIVE.includes(name) && !RECORDS.includes(name)) errors.add(`${name}: add it to the live scripts or to the records in check-imports.mjs`);
  }

  for (const start of LIVE) {
    if (read(start) === null) {
      errors.add(`${start}: listed as live but missing`);
      continue;
    }
    // Walk the static imports from this script.
    const seen = new Set([start]);
    const queue = [[start, [start]]];
    while (queue.length) {
      const [current, trail] = queue.shift();
      for (const { specifier, names } of staticImports(read(current))) {
        if (!specifier.startsWith('.')) continue;
        const target = path.posix.join(path.posix.dirname(current), specifier);
        if (LEGACY.has(target)) {
          errors.add(`${start}: reaches ${target} through ${[...trail, target].join(' -> ')}`);
          continue;
        }
        const source = read(target);
        if (source === null) {
          errors.add(`${current}: imports ${specifier}, which does not exist`);
          continue;
        }
        const exported = exportedNames(source);
        for (const name of names) if (!exported.has(name)) errors.add(`${current}: imports ${name}, which ${specifier} does not export`);
        if (!seen.has(target)) {
          seen.add(target);
          queue.push([target, [...trail, target]]);
        }
      }
    }
  }

  if (errors.size) {
    console.error([...errors].join('\n'));
    process.exit(1);
  }
  console.log(`check-imports: ok (${LIVE.length} live scripts, ${sources.size} files read)`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
