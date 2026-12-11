/** One shortcut the welcome screen compares, with its key in both ways of working. */
export interface ShortcutChoice {
  readonly what: string;
  readonly app: string;
  readonly terminal: string;
  readonly action: string;
}

/**
 * The keys "Like a terminal" moves to Ctrl+Shift, so the shell keeps the Ctrl
 * keys. Linux and Windows only: macOS uses Command and has no conflict. The
 * `app` keys are the defaults (`terminal-shortcuts.spec.ts` checks them).
 */
export const TERMINAL_SHORTCUTS: ReadonlyArray<ShortcutChoice> = [
  { what: "New tab", app: "Ctrl+T", terminal: "Ctrl+Shift+T", action: "new_tab" },
  { what: "Close terminal", app: "Ctrl+W", terminal: "Ctrl+Shift+W", action: "close_terminal" },
  { what: "Close tab", app: "Ctrl+Shift+W", terminal: "Ctrl+Alt+Shift+W", action: "close_tab" },
  { what: "Search", app: "Ctrl+F", terminal: "Ctrl+Shift+F", action: "open_terminal_search" },
  {
    what: "Command palette",
    app: "Ctrl+P",
    terminal: "Ctrl+Shift+P",
    action: "open_command_palette",
  },
  { what: "Paste", app: "Ctrl+V", terminal: "Ctrl+Shift+V", action: "paste" },
  { what: "New window", app: "Ctrl+N", terminal: "Ctrl+Shift+N", action: "new_window" },
  { what: "Quit", app: "Ctrl+Q", terminal: "Ctrl+Shift+Q", action: "quit" },
];

/** Moved along, because the keys above take theirs. */
const MOVED_ALONG = [
  "always:Alt+F4=close_window",
  "always:Ctrl+Alt+Shift+Q=close_all_tabs",
  "Shift+Home=select_text_to_start_of_line",
  "Shift+End=select_text_to_end_of_line",
];

/** The `keybind` values "Like a terminal" writes: each one moves its action off its default key. */
export function terminalShortcutLines(): string[] {
  return [
    ...TERMINAL_SHORTCUTS.map((shortcut) => `always:${shortcut.terminal}=${shortcut.action}`),
    ...MOVED_ALONG,
  ];
}
