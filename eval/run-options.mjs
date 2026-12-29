// Reads the command line of the scripts that call paid models (run-provider, run-engine,
// run-upkeep-plans). A line that can be read in two ways stops the script before anything is sent.

/**
 * The options given in argv, by property name; an option that is not there is left out.
 * `flags` and `values` map an option to its property. A value may not look like another option:
 * "--out --dry-run" has lost its directory, and reading it as one would turn a dry run into a paid one.
 */
export function readOptions(argv, { flags = {}, values = {} }) {
  const given = {};
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i];
    const isFlag = Object.hasOwn(flags, option);
    if (!isFlag && !Object.hasOwn(values, option)) throw new Error(`Unknown option ${option}`);
    const property = isFlag ? flags[option] : values[option];
    if (Object.hasOwn(given, property)) throw new Error(`${option} is given twice`);
    if (isFlag) { given[property] = true; continue; }
    const value = argv[++i];
    if (value === undefined || !value.trim() || value.startsWith('--') || Object.hasOwn(flags, value)) throw new Error(`${option} needs a value`);
    given[property] = value;
  }
  return given;
}

/** The number of repeats: a whole number, 1 or more. */
export function readRepeats(value) {
  const repeats = Number(value);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error('--repeats must be a whole number, 1 or more');
  return repeats;
}

/** The names in a --windows value ("all" or a comma separated list); `all` holds the windows by name. */
export function readWindowNames(value, all) {
  if (value === 'all') return Object.keys(all);
  const names = value.split(',').map(name => name.trim());
  for (const name of names) if (!Object.hasOwn(all, name)) throw new Error(`Unknown window "${name}". Have: ${Object.keys(all).join(', ')}`);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) throw new Error(`--windows names ${twice} twice: use --repeats to measure a window again`);
  return names;
}
