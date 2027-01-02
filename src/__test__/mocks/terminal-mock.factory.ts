import type {
  MachineTerminal,
  TerminalBuffer,
  TerminalBufferCell,
  TerminalBufferLine,
} from "@cogno/core/terminal/machine-terminal";
import { vi } from "vitest";

interface TerminalMockOptions {
  cursorX?: number;
  cursorY?: number;
  viewportY?: number;
  cols?: number;
  rows?: number;
  onCursorMove?: (callback: () => void) => { dispose: () => void };
  onData?: (callback: (data: string) => void) => { dispose: () => void };
  onResize?: (callback: (event: { cols: number; rows: number }) => void) => { dispose: () => void };
  onSelectionChange?: (callback: () => void) => { dispose: () => void };
  onWriteParsed?: (callback: () => void) => { dispose: () => void };
  onKey?: (callback: (event: { key: string; domEvent: KeyboardEvent }) => void) => {
    dispose: () => void;
  };
  onScroll?: (callback: () => void) => { dispose: () => void };
  onRender?: (callback: (event: { start: number; end: number }) => void) => { dispose: () => void };
}

interface BufferMockOptions {
  cursorX?: number;
  cursorY?: number;
  viewportY?: number;
  baseY?: number;
  length?: number;
}

export interface CellMockOptions {
  width?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  invisible?: boolean;
  fg?: number;
  bg?: number;
  fgRgb?: boolean;
  bgRgb?: boolean;
}

export class TerminalMockFactory {
  static createTerminal(options: TerminalMockOptions = {}): MachineTerminal {
    const {
      cursorX = 0,
      cursorY = 0,
      viewportY = 0,
      cols = 80,
      rows = 24,
      onCursorMove = () => ({ dispose: vi.fn() }),
      onData = () => ({ dispose: vi.fn() }),
      onResize = () => ({ dispose: vi.fn() }),
      onSelectionChange = () => ({ dispose: vi.fn() }),
      onWriteParsed = () => ({ dispose: vi.fn() }),
      onKey = () => ({ dispose: vi.fn() }),
      onScroll = () => ({ dispose: vi.fn() }),
      onRender = () => ({ dispose: vi.fn() }),
    } = options;

    const buffer = TerminalMockFactory.createBuffer({ cursorX, cursorY, viewportY });

    return {
      cols,
      rows,
      buffer: {
        active: buffer,
      },
      onCursorMove: vi.fn().mockImplementation(onCursorMove),
      onData: vi.fn().mockImplementation(onData),
      onResize: vi.fn().mockImplementation(onResize),
      onSelectionChange: vi.fn().mockImplementation(onSelectionChange),
      onWriteParsed: vi.fn().mockImplementation(onWriteParsed),
      onKey: vi.fn().mockImplementation(onKey),
      onScroll: vi.fn().mockImplementation(onScroll),
      onRender: vi.fn().mockImplementation(onRender),
      parser: {
        registerCsiHandler: vi.fn().mockReturnValue({ dispose: vi.fn() }),
        registerOscHandler: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      },
      focus: vi.fn(),
      blur: vi.fn(),
      resize: vi.fn(),
      write: vi.fn(),
      reset: vi.fn(),
      clear: vi.fn(),
      scrollToLine: vi.fn(),
      scrollToBottom: vi.fn(),
      scrollLines: vi.fn(),
      paste: vi.fn(),
      getSelection: vi.fn(),
      getSelectionPosition: vi.fn(),
      hasSelection: vi.fn(),
      clearSelection: vi.fn(),
      select: vi.fn(),
      attachCustomKeyEventHandler: vi.fn(),
      registerLinkProvider: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      registerMarker: vi.fn().mockImplementation((cursorYOffset?: number) => ({
        line: (buffer.baseY ?? 0) + (buffer.cursorY ?? 0) + (cursorYOffset ?? 0),
        isDisposed: false,
        onDispose: vi.fn().mockImplementation(() => ({ dispose: vi.fn() })),
        dispose: vi.fn(),
      })),
      registerDecoration: vi.fn().mockImplementation(() => ({
        isDisposed: false,
        onRender: vi.fn().mockImplementation((listener: (element: HTMLElement) => void) => {
          listener(document.createElement("div"));
          return { dispose: vi.fn() };
        }),
        onDispose: vi.fn().mockImplementation(() => ({ dispose: vi.fn() })),
        dispose: vi.fn(),
      })),
      options: {},
      element: document.createElement("div"),
      textarea: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        focus: vi.fn(),
        blur: vi.fn(),
      } as unknown as HTMLTextAreaElement,
    };
  }

  static createBuffer(options: BufferMockOptions = {}): TerminalBuffer {
    const { cursorX = 0, cursorY = 0, viewportY = 0, baseY = 0, length = 100 } = options;

    return {
      type: "normal",
      cursorX,
      cursorY,
      viewportY,
      baseY,
      length,
      getLine: vi.fn(),
    };
  }

  static createLine(content: string | TerminalBufferCell[]): TerminalBufferLine {
    const cells =
      typeof content === "string"
        ? content.split("").map((char) => TerminalMockFactory.createCell(char))
        : content;

    return {
      length: cells.length,
      getCell: vi.fn((index: number) => cells[index]),
      translateToString: vi.fn((trimRight?: boolean, startColumn?: number, endColumn?: number) => {
        let str = typeof content === "string" ? content : cells.map((c) => c.getChars()).join("");
        if (startColumn !== undefined || endColumn !== undefined) {
          str = str.substring(startColumn || 0, endColumn);
        }
        if (trimRight) {
          str = str.trimEnd();
        }
        return str;
      }),
      isWrapped: false,
    };
  }

  static createCell(char: string, options: CellMockOptions = {}): TerminalBufferCell {
    return {
      getChars: () => char,
      getWidth: () => options.width ?? (char.length > 0 ? 1 : 0),
      getFgColor: () => options.fg ?? -1,
      getBgColor: () => options.bg ?? -1,
      isBold: () => (options.bold ? 1 : 0),
      isItalic: () => (options.italic ? 1 : 0),
      isDim: () => 0,
      isUnderline: () => (options.underline ? 1 : 0),
      isBlink: () => 0,
      isInverse: () => (options.inverse ? 1 : 0),
      isInvisible: () => (options.invisible ? 1 : 0),
      isStrikethrough: () => 0,
      isOverline: () => 0,
      isFgRGB: () => options.fgRgb === true,
      isBgRGB: () => options.bgRgb === true,
      isFgDefault: () => options.fg === undefined,
      isBgDefault: () => options.bg === undefined,
    };
  }
}
