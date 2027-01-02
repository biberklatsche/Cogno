import { ActionCatalogEntryContract } from "@cogno/shared/domain";

/** One shortcut the welcome screen compares, with its key in both ways of working. */
export interface ShortcutChoice {
  readonly what: string;
  readonly app: string;
  readonly terminal: string;
  readonly action: string;
}

/**
 * The keys "Like a terminal" moves to Ctrl+Shift, so the shell keeps the Ctrl
 * keys. Linux and Windows only: macOS uses Command and has no conflict. Every
 * action says itself where it moves to (`defaultKeys.terminal`), core's and
 * the features' alike.
 */
export function terminalShortcuts(
  actions: ReadonlyArray<ActionCatalogEntryContract>,
): ReadonlyArray<ShortcutChoice> {
  return actions.flatMap((action) => {
    const keys = action.defaultKeys;
    const app = keys?.default[0]?.combo;
    return keys?.terminal && app
      ? [{ what: action.label, app, terminal: keys.terminal, action: action.name }]
      : [];
  });
}

/** Moved along, because the keys above take theirs. Not in the table: nobody chooses them. */
const MOVED_ALONG = [
  "always:Alt+F4=close_window",
  "always:Ctrl+Alt+Shift+Q=close_all_tabs",
  "Shift+Home=select_text_to_start_of_line",
  "Shift+End=select_text_to_end_of_line",
];

/** The `keybind` values "Like a terminal" writes: each one moves its action off its default key. */
export function terminalShortcutLines(
  actions: ReadonlyArray<ActionCatalogEntryContract>,
): string[] {
  return [
    ...terminalShortcuts(actions).map(
      (shortcut) => `always:${shortcut.terminal}=${shortcut.action}`,
    ),
    ...MOVED_ALONG,
  ];
}
