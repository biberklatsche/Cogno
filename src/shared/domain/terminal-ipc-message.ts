export type TerminalIpcMessage = {
  command: string;
  args?: string[];
  terminalId?: string;
  /** Arbitrary JSON forwarded as-is (e.g. an agent hook's stdin payload). */
  payload?: unknown;
  /** The paired machine it comes from, by its id; left out for this one. */
  host?: string | null;
  /**
   * Whether this window is the one to notify the user of it: what no window
   * shows reaches every window. Left out where only this one hears.
   */
  notify?: boolean;
};
