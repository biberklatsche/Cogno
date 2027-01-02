import { ActionCatalogEntryContract } from "@cogno/shared/domain";

/** One shortcut the welcome screen compares, with its key in both ways of working. */
export interface ShortcutChoice {
  readonly what: string;
  readonly app: string;
  readonly terminal: string;
  readonly action: string;
  /** Whether the key also fires while a dialog or a fullscreen program has the keyboard, as its default does. */
  readonly always: boolean;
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
            always: standard.always ?? false,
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
    (shortcut) => `${shortcut.always ? "always:" : ""}${shortcut.terminal}=${shortcut.action}`,
  );
}
