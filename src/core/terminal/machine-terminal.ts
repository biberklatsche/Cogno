import type { IDisposable } from "@cogno/shared/support";

/**
 * The terminal the machine hands out: the part of the public xterm API Cogno
 * uses, member for member, as types of its own. xterm's `Terminal` fulfils
 * them as it is, and so does any other implementation of that API - which is
 * why nothing outside `core/terminal/` imports xterm (ARCHITECTURE.md 2.1).
 *
 * A member comes in here with its first user, not before.
 */
export interface MachineTerminal {
  readonly cols: number;
  readonly rows: number;
  readonly element: HTMLElement | undefined;
  readonly textarea: HTMLTextAreaElement | undefined;
  readonly buffer: { readonly active: TerminalBuffer };
  readonly parser: TerminalParser;
  readonly options: {
    linkHandler?: TerminalLinkHandler | null;
    disableStdin?: boolean;
  };

  readonly onData: TerminalEvent<string>;
  readonly onKey: TerminalEvent<{ key: string; domEvent: KeyboardEvent }>;
  readonly onCursorMove: TerminalEvent<void>;
  readonly onRender: TerminalEvent<{ start: number; end: number }>;
  readonly onScroll: TerminalEvent<number>;
  readonly onResize: TerminalEvent<{ cols: number; rows: number }>;
  readonly onWriteParsed: TerminalEvent<void>;
  readonly onSelectionChange: TerminalEvent<void>;

  write(data: string | Uint8Array, callback?: () => void): void;
  paste(data: string): void;
  clear(): void;
  reset(): void;
  resize(cols: number, rows: number): void;
  focus(): void;
  blur(): void;

  select(column: number, row: number, length: number): void;
  getSelection(): string;
  getSelectionPosition(): TerminalBufferRange | undefined;
  hasSelection(): boolean;
  clearSelection(): void;

  scrollLines(amount: number): void;
  scrollToLine(line: number): void;
  scrollToBottom(): void;

  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void;
  registerMarker(cursorYOffset?: number): TerminalMarker;
  registerDecoration(options: TerminalDecorationOptions): TerminalDecoration | undefined;
  registerLinkProvider(provider: TerminalLinkProvider): IDisposable;
}

type TerminalEvent<T> = (listener: (value: T) => void) => IDisposable;

export interface TerminalBuffer {
  readonly type: "normal" | "alternate";
  readonly length: number;
  readonly baseY: number;
  readonly viewportY: number;
  readonly cursorX: number;
  readonly cursorY: number;
  getLine(y: number): TerminalBufferLine | undefined;
}

export interface TerminalBufferLine {
  readonly isWrapped: boolean;
  readonly length: number;
  getCell(x: number): TerminalBufferCell | undefined;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}

export interface TerminalBufferCell {
  getChars(): string;
  getWidth(): number;
  getFgColor(): number;
  getBgColor(): number;
  isFgRGB(): boolean;
  isBgRGB(): boolean;
  isFgDefault(): boolean;
  isBgDefault(): boolean;
  isBold(): number;
  isItalic(): number;
  isDim(): number;
  isUnderline(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  isOverline(): number;
}

interface TerminalBufferRange {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

interface TerminalParser {
  registerOscHandler(
    ident: number,
    callback: (data: string) => boolean | Promise<boolean>,
  ): IDisposable;
  registerCsiHandler(
    id: { prefix?: string; final: string },
    callback: (params: (number | number[])[]) => boolean | Promise<boolean>,
  ): IDisposable;
}

export interface TerminalMarker extends IDisposable {
  readonly line: number;
  readonly isDisposed: boolean;
  readonly onDispose: TerminalEvent<void>;
}

interface TerminalDecorationOptions {
  readonly marker: TerminalMarker;
  readonly x?: number;
  readonly width?: number;
  readonly anchor?: "left" | "right";
  readonly backgroundColor?: string;
  readonly overviewRulerOptions?: {
    color: string;
    position?: "left" | "center" | "right" | "full";
  };
}

export interface TerminalDecoration extends IDisposable {
  readonly isDisposed: boolean;
  readonly onRender: TerminalEvent<HTMLElement>;
  readonly onDispose: TerminalEvent<void>;
}

/** What a click on an OSC 8 hyperlink does. */
interface TerminalLinkHandler {
  allowNonHttpProtocols?: boolean;
  activate(event: MouseEvent, text: string, range: TerminalBufferRange): void;
  hover?(event: MouseEvent, text: string, range: TerminalBufferRange): void;
  leave?(event: MouseEvent, text: string, range: TerminalBufferRange): void;
}

interface TerminalLinkProvider {
  provideLinks(
    bufferLineNumber: number,
    callback: (links: TerminalLink[] | undefined) => void,
  ): void;
}

interface TerminalLink {
  range: TerminalBufferRange;
  text: string;
  decorations?: { pointerCursor: boolean; underline: boolean };
  activate(event: MouseEvent, text: string): void;
  hover?(event: MouseEvent, text: string): void;
  leave?(event: MouseEvent, text: string): void;
}

/** The search of the terminal: the part of xterm's search addon Cogno uses. */
export interface TerminalSearch {
  findNext(term: string, options?: TerminalSearchOptions): boolean;
  /** Selects the next match and leaves the viewport where it is. */
  findNextInPlace(term: string, options?: TerminalSearchOptions): boolean;
  clearDecorations(): void;
}

export interface TerminalSearchOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  decorations?: TerminalSearchDecorations;
}

interface TerminalSearchDecorations {
  matchBackground?: string;
  matchBorder?: string;
  matchOverviewRuler: string;
  activeMatchBackground?: string;
  activeMatchBorder?: string;
  activeMatchColorOverviewRuler: string;
}

/** The palette the terminal draws with. */
export interface TerminalTheme {
  foreground?: string;
  background?: string;
  cursor?: string;
  cursorAccent?: string;
  selectionBackground?: string;
  selectionInactiveBackground?: string;
  scrollbarSliderBackground?: string;
  scrollbarSliderHoverBackground?: string;
  scrollbarSliderActiveBackground?: string;
  overviewRulerBorder?: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
}

export type TerminalFontWeight =
  | "normal"
  | "bold"
  | "100"
  | "200"
  | "300"
  | "400"
  | "500"
  | "600"
  | "700"
  | "800"
  | "900"
  | number;
