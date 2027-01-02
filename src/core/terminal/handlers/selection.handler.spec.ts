import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalMockFactory } from "../../../__test__/mocks/terminal-mock.factory";
import { clear, getMachineState, getSelectionHandler } from "../../../__test__/test-factory";
import type { MachineTerminal } from "../machine-terminal";
import type { SelectionHandler } from "./selection.handler";

describe("SelectionHandler", () => {
  let handler: SelectionHandler;
  let mockTerminal: MachineTerminal;
  const terminalId = "test-terminal-id";

  beforeEach(() => {
    clear();
    handler = getSelectionHandler(terminalId);
    mockTerminal = TerminalMockFactory.createTerminal();
  });

  describe("selection methods", () => {
    beforeEach(() => {
      handler.registerTerminal(mockTerminal);
    });

    it("should proxy hasSelection", () => {
      vi.mocked(mockTerminal.hasSelection).mockReturnValue(true);
      expect(handler.hasSelection()).toBe(true);

      vi.mocked(mockTerminal.hasSelection).mockReturnValue(false);
      expect(handler.hasSelection()).toBe(false);
    });

    it("should proxy getSelection", () => {
      vi.mocked(mockTerminal.getSelection).mockReturnValue("selected text");
      expect(handler.getSelection()).toBe("selected text");
    });

    it("should proxy clearSelection", () => {
      handler.clearSelection();
      expect(mockTerminal.clearSelection).toHaveBeenCalled();
    });

    it("should report selection changes to terminal state", () => {
      const stateManager = getMachineState();
      vi.mocked(mockTerminal.hasSelection).mockReturnValue(true);

      const selectionChangeCallback = vi.mocked(mockTerminal.onSelectionChange).mock
        .calls[0]?.[0] as () => void;
      selectionChangeCallback();

      expect(stateManager.hasSelection).toBe(true);
    });
  });

  describe("selectedByPointer$", () => {
    let element: HTMLElement;
    let selected: ReturnType<typeof vi.fn<() => void>>;
    let xtermReportsASelection: () => void;

    beforeEach(() => {
      vi.useFakeTimers();
      element = document.createElement("div");
      document.body.appendChild(element);
      (mockTerminal as { element?: HTMLElement }).element = element;
      vi.mocked(mockTerminal.hasSelection).mockReturnValue(true);
      handler.registerTerminal(mockTerminal);
      xtermReportsASelection = vi.mocked(mockTerminal.onSelectionChange).mock
        .calls[0]?.[0] as () => void;
      selected = vi.fn<() => void>();
      handler.selectedByPointer$.subscribe(selected);
    });

    afterEach(() => {
      handler.dispose();
      element.remove();
      vi.useRealTimers();
    });

    function press(target: Element, button = 0): void {
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button }));
    }

    function release(): void {
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }

    it("reports what the pointer selected in this terminal, when xterm reports it at the release", () => {
      press(element);
      release();
      xtermReportsASelection();

      expect(selected).toHaveBeenCalledTimes(1);
    });

    it("does not report a selection made without the pointer", () => {
      xtermReportsASelection();

      press(element);
      release();
      vi.runAllTimers();
      xtermReportsASelection();

      expect(selected).not.toHaveBeenCalled();
    });

    it("does not report for a press outside the terminal or with another button", () => {
      press(document.body);
      xtermReportsASelection();
      press(element, 2);
      xtermReportsASelection();

      expect(selected).not.toHaveBeenCalled();
    });

    it("does not report a click that only takes the selection away", () => {
      vi.mocked(mockTerminal.hasSelection).mockReturnValue(false);
      press(element);
      xtermReportsASelection();

      expect(selected).not.toHaveBeenCalled();
    });
  });

  describe("Lifecycle", () => {
    it("should dispose xterm selection listener on dispose", () => {
      const disposeSelection = vi.fn();
      vi.mocked(mockTerminal.onSelectionChange).mockReturnValueOnce({ dispose: disposeSelection });

      handler.registerTerminal(mockTerminal);
      handler.dispose();

      expect(disposeSelection).toHaveBeenCalled();
    });
  });
});
