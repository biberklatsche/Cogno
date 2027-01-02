import type { MachineTerminal } from "@cogno/core/terminal/machine-terminal";
import { IPty } from "@cogno/core/terminal/pty";
import { ITerminalHandler } from "@cogno/core/terminal/terminal-handler";
import { IDisposable } from "@cogno/shared/support";
import { SessionModel } from "../model/session-model";

/**
 * Writes into the terminal as if typed, and clears it. Who asks is not its
 * business.
 */
export class InputHandler implements ITerminalHandler {
  private _terminal?: MachineTerminal;
  private terminalInputDisposable?: IDisposable;

  constructor(
    private readonly model: SessionModel,
    private readonly pty: IPty,
    /** Fired on user-initiated raw writes so the session can scroll back to the prompt. */
    private readonly onUserInput?: () => void,
  ) {}

  dispose(): void {
    this.terminalInputDisposable?.dispose();
    this.terminalInputDisposable = undefined;
    this._terminal = undefined;
  }

  registerTerminal(terminal: MachineTerminal): IDisposable {
    this._terminal = terminal;
    this.terminalInputDisposable = terminal.onData(() => {
      this.model.clearUnreadNotification();
    });
    return this;
  }

  clearBuffer(): void {
    this._terminal?.clear();
  }

  /** Writes text as if typed. */
  writeRaw(text: string): void {
    this.model.discardExpectedCursor();
    this.pty.write(text);
    this.onUserInput?.();
  }
}
