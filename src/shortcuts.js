/**
 * Keyboard shortcuts as Chrome reports them (`chrome.commands.getAll`). The
 * manifest's suggested keys are only defaults: Chrome leaves a command
 * unassigned when another extension holds the key or Chrome uses it itself, as
 * it does Command+Shift+G on a Mac, and the user can change either at
 * chrome://extensions/shortcuts.
 */

const MAC_SYMBOLS = { Command: '⌘', MacCtrl: '⌃', Ctrl: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧' };

/** Text for a shortcut string; '' when none is assigned. Mac names become symbols, others read "Ctrl + Shift + G". */
export function formatShortcut(shortcut) {
  const text = String(shortcut ?? '').trim();
  if (!text) return '';
  // Chrome on Mac can already return symbols (for example "⇧⌘G").
  if (!text.includes('+') || text === '+') return text;
  const parts = text.split('+').map(part => part.trim()).filter(Boolean);
  if (parts.some(part => part === 'Command' || part === 'MacCtrl')) {
    return parts.map(part => MAC_SYMBOLS[part] || part).join('');
  }
  return parts.join(' + ');
}

/**
 * What a command row should say: `assigned` is Chrome's current binding, and
 * `suggested` the manifest default shown only while nothing is assigned.
 */
export function describeCommand(commands, name, suggested = null) {
  const command = (Array.isArray(commands) ? commands : []).find(entry => entry?.name === name);
  const assigned = formatShortcut(command?.shortcut);
  const suggestedKeys = suggested && typeof suggested === 'object'
    ? [formatShortcut(suggested.default), formatShortcut(suggested.mac)] : [];
  return {
    assigned,
    unassigned: !assigned,
    suggested: assigned ? '' : suggestedKeys[0]
      ? `${suggestedKeys[0]}${suggestedKeys[1] ? ` (Mac ${suggestedKeys[1]})` : ''}` : ''
  };
}
