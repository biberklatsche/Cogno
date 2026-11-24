export abstract class TerminalNavigator {
  /** Shows the terminal - its workspace, its tab - and gives it the keyboard. */
  abstract navigateToTerminal(terminalId: string): Promise<void>;
  /**
   * Shows the terminal like `navigateToTerminal`, for a panel that goes on
   * working with it: a side panel that has the keyboard keeps it.
   */
  abstract showTerminal(terminalId: string): Promise<void>;
  /**
   * Opens a new tab in `cwd`, with the shell of the terminal `besideTerminalId`,
   * on the machine it runs on and in its workspace, and shows it. A side panel
   * that has the keyboard keeps it. `cwd` is in that shell's own form, as a
   * command run there reports it.
   */
  abstract openTabAt(cwd: string, besideTerminalId: string): Promise<void>;
}
