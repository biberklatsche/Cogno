import { beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalMockFactory } from "../../../__test__/mocks/terminal-mock.factory";
import type { MachineTerminal } from "../machine-terminal";
import { FocusHandler } from "./focus.handler";

describe("FocusHandler", () => {
  let handler: FocusHandler;
  let mockTerminal: MachineTerminal;
  let focusChanges: boolean[];

  function getRegisteredListener(type: "focus" | "blur"): () => void {
    const addEventListener = mockTerminal.textarea?.addEventListener;
    if (!addEventListener) throw new Error("The mock terminal has no textarea.");
    const listener = vi.mocked(addEventListener).mock.calls.find((call) => call[0] === type)?.[1];
    if (typeof listener !== "function") {
      throw new Error(`No ${type} listener registered.`);
    }
    return listener as () => void;
  }

  beforeEach(() => {
    focusChanges = [];
    handler = new FocusHandler((focused) => focusChanges.push(focused));
    mockTerminal = TerminalMockFactory.createTerminal();
  });

  it("listens on the terminal's textarea", () => {
    const addEventListenerSpy = vi.spyOn(mockTerminal.textarea!, "addEventListener");

    handler.registerTerminal(mockTerminal);

    expect(addEventListenerSpy).toHaveBeenCalledWith("focus", expect.any(Function));
    expect(addEventListenerSpy).toHaveBeenCalledWith("blur", expect.any(Function));
  });

  it("hears native focus and blur once the terminal opens after registration", () => {
    // xterm creates its textarea only in open(), after the handler is registered.
    const terminal = { textarea: undefined } as { textarea: HTMLTextAreaElement | undefined };
    handler.registerTerminal(terminal as unknown as MachineTerminal);

    const textarea = document.createElement("textarea");
    terminal.textarea = textarea;
    handler.watchTextarea();
    textarea.dispatchEvent(new FocusEvent("focus"));
    textarea.dispatchEvent(new FocusEvent("blur"));

    expect(focusChanges).toEqual([true, false]);
  });

  it("takes a key in the focused textarea as focus when the focus event went missing", () => {
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    handler.registerTerminal({ textarea } as unknown as MachineTerminal);
    textarea.focus();
    textarea.dispatchEvent(new FocusEvent("blur"));

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "b" }));

    expect(handler.hasFocus()).toBe(true);
    expect(focusChanges).toEqual([true, false, true]);
    textarea.remove();
  });

  it("ignores a key while the textarea does not have the keyboard", () => {
    const textarea = document.createElement("textarea");
    handler.registerTerminal({ textarea } as unknown as MachineTerminal);

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));

    expect(focusChanges).toEqual([]);
  });

  it("stops listening when disposed", () => {
    const textarea = document.createElement("textarea");
    handler.registerTerminal({ textarea } as unknown as MachineTerminal);

    handler.dispose();
    textarea.dispatchEvent(new FocusEvent("focus"));

    expect(focusChanges).toEqual([]);
  });

  it("reports and remembers focus when the user clicks in", () => {
    handler.registerTerminal(mockTerminal);

    getRegisteredListener("focus")();

    expect(handler.hasFocus()).toBe(true);
    expect(focusChanges).toEqual([true]);
  });

  it("reports and remembers the loss of focus", () => {
    handler.registerTerminal(mockTerminal);

    getRegisteredListener("focus")();
    getRegisteredListener("blur")();

    expect(handler.hasFocus()).toBe(false);
    expect(focusChanges).toEqual([true, false]);
  });

  it("hands the keyboard to xterm and reports it", () => {
    handler.registerTerminal(mockTerminal);

    handler.focus();

    expect(mockTerminal.focus).toHaveBeenCalled();
    expect(focusChanges).toEqual([true]);
  });
});
