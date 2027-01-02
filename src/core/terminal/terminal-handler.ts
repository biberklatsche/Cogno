import { IDisposable } from "@cogno/shared/support";
import { FitAddon } from "@xterm/addon-fit";
import type { MachineTerminal, TerminalSearch } from "./machine-terminal";

export interface ITerminalHandler extends IDisposable {
  registerTerminal(terminal: MachineTerminal): IDisposable;
}

export function isTerminalHandler(h: unknown): h is ITerminalHandler {
  return (
    typeof h === "object" &&
    h !== null &&
    "registerTerminal" in h &&
    typeof (h as ITerminalHandler).registerTerminal === "function"
  );
}

export interface IFitHandler {
  registerFitAddon(fitAddon: FitAddon): void;
}

export function isFitHandler(h: unknown): h is IFitHandler {
  return (
    typeof h === "object" &&
    h !== null &&
    "registerFitAddon" in h &&
    typeof (h as IFitHandler).registerFitAddon === "function"
  );
}

export interface ISearchHandler {
  registerSearch(search: TerminalSearch): void;
}

export function isSearchHandler(handler: unknown): handler is ISearchHandler {
  return (
    typeof handler === "object" &&
    handler !== null &&
    "registerSearch" in handler &&
    typeof (handler as ISearchHandler).registerSearch === "function"
  );
}
