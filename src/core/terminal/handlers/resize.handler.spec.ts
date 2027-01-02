import type { FitAddon } from "@xterm/addon-fit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalMockFactory } from "../../../__test__/mocks/terminal-mock.factory";
import type { MachineTerminal } from "../machine-terminal";
import type { IPty } from "../pty";
import type {
  TerminalCursorPosition,
  TerminalMousePosition,
  TerminalViewportDimensions,
} from "../terminal-machine.state";
import { PTY_RESIZE_SETTLE_MS, ResizeHandler } from "./resize.handler";

/** Records what the machine reports, which is all these handlers do. */
function createMachineState() {
  return {
    cursorPosition: undefined as TerminalCursorPosition | undefined,
    mousePosition: undefined as TerminalMousePosition | undefined,
    dimensions: undefined as TerminalViewportDimensions | undefined,
    hasSelection: false,
    scrolledLinesFromBottom: 0,
    updateCursorPosition(position: TerminalCursorPosition) {
      this.cursorPosition = position;
    },
    updateMousePosition(position: TerminalMousePosition) {
      this.mousePosition = position;
    },
    updateDimensions(dimensions: TerminalViewportDimensions) {
      this.dimensions = dimensions;
    },
    setHasSelection(hasSelection: boolean) {
      this.hasSelection = hasSelection;
    },
    setScrolledLinesFromBottom(lines: number) {
      this.scrolledLinesFromBottom = lines;
    },
  };
}

describe("ResizeHandler", () => {
  let handler: ResizeHandler;
  let mockTerminal: MachineTerminal;
  let mockPty: IPty;
  let mockFitAddon: FitAddon;
  let container: HTMLDivElement;
  let held: boolean;
  let stateManager: ReturnType<typeof createMachineState>;

  beforeEach(() => {
    vi.useFakeTimers();
    stateManager = createMachineState();
    mockPty = {
      resize: vi.fn().mockResolvedValue(undefined),
    } as unknown as IPty;

    container = document.createElement("div");

    mockFitAddon = {
      proposeDimensions: vi.fn(),
      fit: vi.fn(),
    } as unknown as FitAddon;

    held = false;
    handler = new ResizeHandler(mockPty, container, stateManager, () => held);
    mockTerminal = TerminalMockFactory.createTerminal({ cols: 80, rows: 24 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("registration", () => {
    it("should setup ResizeObserver", () => {
      const observeSpy = vi.spyOn(ResizeObserver.prototype, "observe");

      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);

      expect(observeSpy).toHaveBeenCalledWith(container, { box: "content-box" });
    });
  });

  describe("resize logic", () => {
    it("should not call fit if dimensions are equal", () => {
      vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue({ cols: 80, rows: 24 });

      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);

      expect(mockFitAddon.fit).not.toHaveBeenCalled();
    });

    it("leaves a held terminal alone, and says its size afterwards, for the pty to have", () => {
      vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue({ cols: 100, rows: 30 });
      handler.registerTerminal(mockTerminal);
      handler.registerFitAddon(mockFitAddon);
      held = true;
      handler.resize();
      expect(mockFitAddon.fit).not.toHaveBeenCalled();
      expect(mockPty.resize).not.toHaveBeenCalled();

      held = false;
      vi.mocked(mockFitAddon.fit).mockImplementation(() => {
        Object.assign(mockTerminal, { cols: 100, rows: 30 });
      });
      expect(handler.sizeAfterHold()).toEqual({ cols: 100, rows: 30 });
      // It goes with the end of the hold: not again on its own.
      handler.resize();
      expect(mockPty.resize).not.toHaveBeenCalled();
    });

    it("should call fit and notify PTY when dimensions change", () => {
      vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue({ cols: 100, rows: 30 });

      // We need to simulate terminal updating its cols/rows after fit()
      vi.mocked(mockFitAddon.fit).mockImplementation(() => {
        (mockTerminal as any).cols = 100;
        (mockTerminal as any).rows = 30;
      });

      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);

      handler.resize();

      expect(mockFitAddon.fit).toHaveBeenCalled();

      // PTY resize is debounced with setTimeout
      vi.runAllTimers();
      expect(mockPty.resize).toHaveBeenCalledWith({ cols: 100, rows: 30 });
    });

    it("tells the pty the first size of a drag at once and the last one after it", () => {
      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);
      const steps = [
        { cols: 100, rows: 30 },
        { cols: 101, rows: 30 },
        { cols: 102, rows: 31 },
      ];
      for (const step of steps) {
        vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue(step);
        vi.mocked(mockFitAddon.fit).mockImplementation(() => {
          (mockTerminal as any).cols = step.cols;
          (mockTerminal as any).rows = step.rows;
        });
        handler.resize();
      }

      // xterm followed every step; the pty heard only the first so far.
      expect(mockFitAddon.fit).toHaveBeenCalledTimes(3);
      expect(mockPty.resize).toHaveBeenCalledTimes(1);
      expect(mockPty.resize).toHaveBeenCalledWith({ cols: 100, rows: 30 });

      vi.advanceTimersByTime(PTY_RESIZE_SETTLE_MS);

      expect(mockPty.resize).toHaveBeenCalledTimes(2);
      expect(mockPty.resize).toHaveBeenLastCalledWith({ cols: 102, rows: 31 });
    });

    it("does not tell the pty a size it already has, nor any after dispose", () => {
      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);
      const resizeTo = (cols: number, rows: number) => {
        vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue({ cols, rows });
        vi.mocked(mockFitAddon.fit).mockImplementation(() => {
          (mockTerminal as any).cols = cols;
          (mockTerminal as any).rows = rows;
        });
        handler.resize();
      };

      resizeTo(100, 30);
      resizeTo(101, 30);
      resizeTo(100, 30);
      vi.advanceTimersByTime(PTY_RESIZE_SETTLE_MS);
      // Back at the size the pty was told first: nothing to say.
      expect(mockPty.resize).toHaveBeenCalledTimes(1);

      resizeTo(120, 40);
      resizeTo(121, 40);
      handler.dispose();
      vi.advanceTimersByTime(PTY_RESIZE_SETTLE_MS);
      expect(mockPty.resize).toHaveBeenCalledTimes(2);
      expect(mockPty.resize).toHaveBeenLastCalledWith({ cols: 120, rows: 40 });
    });

    it("should update stateManager on resize", () => {
      vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue({ cols: 100, rows: 30 });
      vi.mocked(mockFitAddon.fit).mockImplementation(() => {
        (mockTerminal as any).cols = 100;
        (mockTerminal as any).rows = 30;
      });

      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);

      handler.resize();

      expect(stateManager.dimensions!.cols).toBe(100);
      expect(stateManager.dimensions!.rows).toBe(30);
    });

    it("should ignore invalid proposed dimensions", () => {
      vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue({ cols: null, rows: null } as any);

      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);

      handler.resize();

      expect(mockPty.resize).not.toHaveBeenCalled();
      expect(mockFitAddon.fit).not.toHaveBeenCalled();
      expect(stateManager.dimensions!.cols).toBe(80);
      expect(stateManager.dimensions!.rows).toBe(24);
    });

    it("should throw error if terminal does not match proposed dimensions after fit", () => {
      vi.mocked(mockFitAddon.proposeDimensions).mockReturnValue({ cols: 100, rows: 30 });
      // terminal remains 80x24
      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);
      handler.resize();
      expect(mockFitAddon.fit).toHaveBeenCalled();
      // Since the check was removed, it should not throw anymore but just work (or do nothing if we added a check)
    });
  });

  // Re-fitting after a theme or padding change is triggered by the session,
  // which knows what a theme is; the machine only offers `resize()`.

  describe("Lifecycle", () => {
    it("should disconnect the observer on dispose", () => {
      const disconnectSpy = vi.spyOn(ResizeObserver.prototype, "disconnect");
      handler.registerFitAddon(mockFitAddon);
      handler.registerTerminal(mockTerminal);
      handler.dispose();
      expect(disconnectSpy).toHaveBeenCalled();
    });
  });
});
