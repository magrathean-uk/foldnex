// How chrome.tabs.query chooses tabs, for the popup tests. Not a test file of its own.

const FILTERS = {
  active: (tab, value) => Boolean(tab.active) === value,
  windowId: (tab, value) => tab.windowId === value,
  currentWindow: (tab, value, currentWindowId) => (tab.windowId === currentWindowId) === value,
  // A pattern without a wildcard means the whole address, whatever its fragment.
  url: (tab, value) => tab.url?.split('#')[0] === value
};

/** Copies of the tabs that a query asks for. A filter that is not known here fails, so that none is ignored. */
export function queryTabs(tabs, query = {}, currentWindowId = 1) {
  const wanted = Object.entries(query);
  for (const [name] of wanted) if (!Object.hasOwn(FILTERS, name)) throw new Error(`Unsupported tab filter: ${name}`);
  return tabs.filter(tab => wanted.every(([name, value]) => FILTERS[name](tab, value, currentWindowId))).map(tab => ({ ...tab }));
}
