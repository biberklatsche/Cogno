import { IDisposable } from "@cogno/shared/support";
import { Observable, Subject, Subscription } from "rxjs";
import type { MachineTerminal } from "../machine-terminal";
import { ITerminalHandler } from "../terminal-handler";
import type { TerminalMachineState } from "../terminal-machine.state";

export class SelectionHandler implements ITerminalHandler {
  private subscription: Subscription = new Subscription();
  private terminal?: MachineTerminal;
  /** The primary button went down in this terminal and what it selects is not reported yet. */
  private pointerSelecting = false;
  private readonly _selectedByPointer = new Subject<void>();

  /**
   * The user selected text with the pointer: dragged, double- or triple-clicked.
   * A selection made otherwise - by the keyboard in the input line, by the
   * search - is not one.
   */
  readonly selectedByPointer$: Observable<void> = this._selectedByPointer.asObservable();

  constructor(private terminalStateManager: TerminalMachineState) {}

  dispose(): void {
    this.subscription.unsubscribe();
  }

  registerTerminal(terminal: MachineTerminal): IDisposable {
    this.terminal = terminal;
    this.syncSelectionState();
    const selectionDisposable = this.terminal.onSelectionChange(() => {
      this.syncSelectionState();
      if (this.pointerSelecting && this.hasSelection()) this._selectedByPointer.next();
    });
    this.subscription.add(() => selectionDisposable.dispose());
    this.followPointer(terminal);
    return this;
  }

  hasSelection(): boolean {
    return this.terminal?.hasSelection() ?? false;
  }

  getSelection(): string {
    return this.terminal?.getSelection() ?? "";
  }

  getSelectionPosition() {
    return this.terminal?.getSelectionPosition();
  }

  clearSelection(): void {
    this.terminal?.clearSelection();
    this.syncSelectionState();
  }

  /**
   * xterm reports a selection when the button is released, and reports one
   * made without the pointer just the same. So the handler remembers that the
   * button went down in this terminal, until xterm had its turn at the release.
   * The terminal has no element yet when it is registered, hence the document.
   */
  private followPointer(terminal: MachineTerminal): void {
    const pressed = (event: MouseEvent) => {
      this.pointerSelecting =
        event.button === 0 && (terminal.element?.contains(event.target as Node) ?? false);
    };
    const released = () => {
      if (this.pointerSelecting) setTimeout(() => (this.pointerSelecting = false));
    };
    document.addEventListener("mousedown", pressed, true);
    document.addEventListener("mouseup", released, true);
    this.subscription.add(() => {
      document.removeEventListener("mousedown", pressed, true);
      document.removeEventListener("mouseup", released, true);
    });
  }

  private syncSelectionState(): void {
    this.terminalStateManager.setHasSelection(this.hasSelection());
  }
}
