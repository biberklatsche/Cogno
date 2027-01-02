import { ActionCatalogEntryContract } from "@cogno/shared/domain";

/** One shortcut the welcome screen compares, with its key in both ways of working. */
export interface ShortcutChoice {
  readonly what: string;
  readonly app: string;
  readonly terminal: string;
  readonly action: string;
  /** When the key fires, as its default does: `always:`, `performable:` or nothing. */
  readonly when: string;
}

/**
 * The keys "Like a terminal" moves, so the shell keeps the Ctrl keys. Linux
 * and Windows only: macOS uses Command and has no conflict. Every action says
 * itself where it moves to (`defaultKeys.terminal`), core's and the features'
 * alike - also the ones that only move because another takes their key.
 */
export function terminalShortcuts(
  actions: ReadonlyArray<ActionCatalogEntryContract>,
): ReadonlyArray<ShortcutChoice> {
  return actions.flatMap((action) => {
    const keys = action.defaultKeys;
    const standard = keys?.default[0];
    return keys?.terminal && standard
      ? [
          {
            what: action.label,
            app: standard.combo,
            terminal: keys.terminal,
            action: action.name,
            when: `${standard.always ? "always:" : ""}${standard.performable ? "performable:" : ""}`,
          },
        ]
      : [];
  });
}

/** The `keybind` values "Like a terminal" writes: each one moves its action off its default key. */
export function terminalShortcutLines(
  actions: ReadonlyArray<ActionCatalogEntryContract>,
): string[] {
  return terminalShortcuts(actions).map(
    (shortcut) => `${shortcut.when}${shortcut.terminal}=${shortcut.action}`,
  );
}
