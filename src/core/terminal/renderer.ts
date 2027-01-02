import { OsType } from "@cogno/platform/os";
import { IDisposable } from "@cogno/shared/support";
import { FitAddon } from "@xterm/addon-fit";
import type { ImageAddon } from "@xterm/addon-image";
import type { LigaturesAddon } from "@xterm/addon-ligatures";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { type ITerminalOptions, Terminal } from "@xterm/xterm";
import { BehaviorSubject, Observable, Subject } from "rxjs";
import type { MachineTerminal } from "./machine-terminal";
import {
  IFitHandler,
  ISearchHandler,
  ITerminalHandler,
  isFitHandler,
  isSearchHandler,
  isTerminalHandler,
} from "./terminal-handler";
import { TerminalMachineOptions } from "./terminal-machine.options";
import { fitAlternateBuffer } from "./xterm-internals";

export interface IRenderer {
  open(terminalContainer: HTMLDivElement, enableLigatures: boolean): void;
  setOptions(options: TerminalMachineOptions): void;
  restoreCursorColor(): void;
  readonly terminal: MachineTerminal;
  readonly isWebglContextLost$: Observable<boolean>;
  /** WebGL given up on for good (not available, or lost and not restorable); the DOM renderer draws from here on. */
  readonly webglGivenUp$: Observable<WebglGivenUp>;

  dispose(): void;

  register(handler: ITerminalHandler | IFitHandler | ISearchHandler): IDisposable;

  setVisible(visible: boolean): void;
}

/**
 * xterm takes an option that is there and `undefined` as a value, not as "use
 * your default": an undefined `scrollback` ends in a buffer of length NaN.
 */
function withoutUndefined(options: ITerminalOptions): ITerminalOptions {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
}

interface WebglGivenUp {
  readonly reason: "unavailable" | "lost";
  readonly error: unknown;
}

interface WebglPoolMember {
  isVisible(): boolean;
  dropWebglContext(): void;
}

/**
 * Browsers cap the number of live WebGL contexts (~8-16); beyond that the
 * oldest context is force-lost. Instead of disposing every hidden terminal's
 * context (which forces a full context + glyph-atlas rebuild on each tab
 * switch), this pool keeps up to `maxContexts` contexts alive and evicts
 * least-recently-used ones — hidden terminals first — only when the budget is
 * exceeded. Switching between the handful of recently used tabs therefore
 * costs nothing.
 */
export class WebglContextPool {
  private static _instance?: WebglContextPool;

  static get instance(): WebglContextPool {
    WebglContextPool._instance ??= new WebglContextPool();
    return WebglContextPool._instance;
  }

  /** Least-recently-used first. */
  private members: WebglPoolMember[] = [];

  constructor(private readonly maxContexts: number = 6) {}

  /** Register a member that just created a WebGL context. */
  registerActive(member: WebglPoolMember): void {
    this.remove(member);
    this.members.push(member);
    this.enforceBudget(member);
  }

  /** Move a member to the most-recently-used end. */
  touch(member: WebglPoolMember): void {
    const index = this.members.indexOf(member);
    if (index < 0) return;
    this.members.splice(index, 1);
    this.members.push(member);
  }

  remove(member: WebglPoolMember): void {
    const index = this.members.indexOf(member);
    if (index >= 0) this.members.splice(index, 1);
  }

  private enforceBudget(protectedMember: WebglPoolMember): void {
    while (this.members.length > this.maxContexts) {
      const victim =
        this.members.find((member) => member !== protectedMember && !member.isVisible()) ??
        this.members.find((member) => member !== protectedMember);
      if (!victim) return;
      this.remove(victim);
      victim.dropWebglContext();
    }
  }
}

export class Renderer implements IRenderer, IDisposable, WebglPoolMember {
  private static readonly WEBGL_RESTORE_DELAYS_MS = [0, 250, 1000, 3000] as const;

  private _terminal: Terminal;
  /** Off once WebGL is known not to work here; xterm's DOM renderer then stays. */
  private _webglEnabled: boolean;
  private _disposed = false;

  private _fitAddon = new FitAddon();
  private _searchAddon = new SearchAddon();
  private _unicodeAddon = new Unicode11Addon();
  private _ligaturesAddon: LigaturesAddon | undefined = undefined;
  private _webglAddon: WebglAddon | undefined = undefined;
  /** Inline images (sixel, OSC 1337); loaded only when asked for. */
  private _imageAddon: ImageAddon | undefined = undefined;
  private _imagesEnabled = false;
  private _imageStorageLimitMb: number | undefined = undefined;
  private _webglContextLossDisposable: IDisposable | undefined = undefined;
  private _webglRestoreTimeout: ReturnType<typeof setTimeout> | undefined = undefined;
  private _webglRestoreAttempt = 0;
  /**
   * A terminal starts hidden and takes a WebGL context only once shown: sessions
   * are created for every tab, and a context per hidden session would crowd the
   * shown ones out of the pool.
   */
  private _visible = false;
  private readonly _isWebglContextLostSubject = new BehaviorSubject<boolean>(false);
  private readonly _webglGivenUpSubject = new Subject<WebglGivenUp>();

  constructor(
    options: TerminalMachineOptions,
    backendOs: OsType,
    private readonly webglPool: WebglContextPool = WebglContextPool.instance,
  ) {
    this._webglEnabled = options.webgl ?? false;
    this._terminal = new Terminal(
      withoutUndefined({
        overviewRuler: {
          width: options.overviewRulerWidth,
          showBottomBorder: false,
          showTopBorder: false,
        },
        scrollback: options.scrollbackLines,
        tabStopWidth: options.tabStopWidth,
        scrollSensitivity: options.scrollSensitivity,
        fastScrollSensitivity: options.fastScrollSensitivity,
        scrollOnUserInput: options.scrollOnUserInput,
        smoothScrollDuration: options.smoothScrollDuration,
        allowTransparency: options.allowTransparency,
        altClickMovesCursor: options.altClickMovesCursor,
        customGlyphs: options.customGlyphs,
        drawBoldTextInBrightColors: options.drawBoldTextInBrightColors,
        ignoreBracketedPasteMode: options.ignoreBracketedPasteMode,
        minimumContrastRatio: options.minimumContrastRatio,
        rescaleOverlappingGlyphs: options.rescaleOverlappingGlyphs,
        rightClickSelectsWord: options.rightClickSelectsWord,
        screenReaderMode: options.screenReaderMode,
        wordSeparator: options.wordSeparator,
        windowsPty: backendOs === "windows" ? { backend: "conpty" } : undefined,
        allowProposedApi: true,
        windowOptions: {
          pushTitle: true, //handle CSI Ps=22 vim on gitbash uses this to enter full screen
          popTitle: true, //handle CSI Ps=23 vim on gitbash uses this to leaf full screen
        },
        // Font settings - must be set during initialization
        fontFamily: options.fontFamily,
        fontSize: options.fontSize,
        fontWeight: options.fontWeight,
        fontWeightBold: options.fontWeightBold,
      }),
    );

    fitAlternateBuffer(this._terminal);
    this._terminal.loadAddon(this._fitAddon);
    this._terminal.loadAddon(this._searchAddon);
    this._terminal.loadAddon(this._unicodeAddon);
    this._terminal.unicode.activeVersion = "11";
    this.applyImages(options);
  }

  register(handler: ITerminalHandler | IFitHandler | ISearchHandler): IDisposable {
    if (isFitHandler(handler)) {
      handler.registerFitAddon(this._fitAddon);
    }
    if (isSearchHandler(handler)) {
      handler.registerSearch(this._searchAddon);
    }
    if (isTerminalHandler(handler)) {
      return handler.registerTerminal(this._terminal);
    }
    throw new Error("unknown handler type");
  }

  /**
   * Applies options to the running terminal. Called once at construction and
   * again whenever they change - the machine takes values and never asks
   * where they came from (ARCHITECTURE.md 2.1).
   */
  public setOptions(options: TerminalMachineOptions): void {
    const target = this._terminal.options;
    target.fontFamily = options.fontFamily;
    target.fontSize = options.fontSize;
    target.fontWeight = options.fontWeight;
    target.fontWeightBold = options.fontWeightBold;
    if (options.scrollbackLines !== undefined) target.scrollback = options.scrollbackLines;
    target.cursorWidth = options.cursorWidth;
    target.cursorBlink = options.cursorBlink;
    target.cursorStyle = options.cursorStyle;
    target.cursorInactiveStyle = options.cursorInactiveStyle;
    target.allowTransparency = options.allowTransparency;
    if (options.theme) {
      target.theme = options.theme;
    }
    this.applyImages(options);
  }

  /**
   * Images are off unless asked for: the addon is fetched and loaded on the
   * first "on", dropped with everything it stored on "off".
   */
  private applyImages(options: TerminalMachineOptions): void {
    this._imagesEnabled = options.images ?? false;
    this._imageStorageLimitMb = options.imageStorageLimitMb;
    if (!this._imagesEnabled) {
      this._imageAddon?.dispose();
      this._imageAddon = undefined;
      return;
    }
    if (this._imageAddon) {
      if (this._imageStorageLimitMb !== undefined) {
        this._imageAddon.storageLimit = this._imageStorageLimitMb;
      }
      return;
    }
    void this.useImages();
  }

  private async useImages() {
    const { ImageAddon } = await import("@xterm/addon-image");
    // The options may have changed, or the terminal gone, while the addon was fetched.
    if (this._disposed || !this._imagesEnabled || this._imageAddon) return;
    this._imageAddon = new ImageAddon(
      this._imageStorageLimitMb === undefined ? {} : { storageLimit: this._imageStorageLimitMb },
    );
    this._terminal.loadAddon(this._imageAddon);
  }

  /** Re-applies the cursor colour after something else overwrote it. */
  public restoreCursorColor(): void {
    const theme = this._terminal.options.theme;
    if (theme?.cursor) {
      this._terminal.options.theme = { ...theme, cursor: theme.cursor };
    }
  }

  public open(terminalContainer: HTMLDivElement, enableLigatures: boolean) {
    this._terminal.open(terminalContainer);
    if (enableLigatures) {
      void this.useLigatures();
    }
  }

  private async useLigatures() {
    if (!this._ligaturesAddon) {
      const { LigaturesAddon } = await import("@xterm/addon-ligatures");
      this._ligaturesAddon = new LigaturesAddon();
    }
    this._terminal.loadAddon(this._ligaturesAddon);
  }

  /**
   * Creating the context throws where WebGL2 is missing (a VM without GPU
   * acceleration, a remote desktop session, a crashed GPU process). That is
   * no reason to leave the terminal unsized or unspawned: the DOM renderer
   * takes over for good and the machine reports it once.
   */
  private useWebGl(reason: WebglGivenUp["reason"]): boolean {
    try {
      if (!this._webglAddon) {
        this._webglAddon = new WebglAddon();
        this._webglContextLossDisposable = this._webglAddon.onContextLoss(() => {
          this.handleWebGlContextLoss();
        });
      }
      this._terminal.loadAddon(this._webglAddon);
      this.webglPool.registerActive(this);
      return true;
    } catch (error) {
      this.giveUpWebGl(reason, error);
      return false;
    }
  }

  private giveUpWebGl(reason: WebglGivenUp["reason"], error: unknown): void {
    this.disposeWebGlAddon();
    this._webglEnabled = false;
    this._isWebglContextLostSubject.next(false);
    this._webglGivenUpSubject.next({ reason, error });
  }

  public dispose() {
    this._disposed = true;
    if (this._webglRestoreTimeout) {
      clearTimeout(this._webglRestoreTimeout);
      this._webglRestoreTimeout = undefined;
    }
    this.disposeWebGlAddon();
    this._terminal?.dispose();
    this._isWebglContextLostSubject.complete();
    this._webglGivenUpSubject.complete();
  }

  public get terminal(): MachineTerminal {
    return this._terminal;
  }

  public get isWebglContextLost$(): Observable<boolean> {
    return this._isWebglContextLostSubject.asObservable();
  }

  public get webglGivenUp$(): Observable<WebglGivenUp> {
    return this._webglGivenUpSubject.asObservable();
  }

  public setVisible(visible: boolean): void {
    if (!this._webglEnabled || this._disposed || this._visible === visible) {
      return;
    }
    this._visible = visible;
    if (!visible) {
      // Keep the context alive so switching back is instant; the pool evicts
      // it (and rebuilding is paid) only when the context budget runs out.
      if (this._webglRestoreTimeout) {
        clearTimeout(this._webglRestoreTimeout);
        this._webglRestoreTimeout = undefined;
      }
      return;
    }
    this._webglRestoreAttempt = 0;
    if (this._webglAddon) {
      this.webglPool.touch(this);
    } else if (!this.useWebGl("unavailable")) {
      return;
    }
    this._isWebglContextLostSubject.next(false);
  }

  isVisible(): boolean {
    return this._visible;
  }

  /** Pool eviction callback: give the WebGL context up; xterm falls back to its DOM renderer. */
  dropWebglContext(): void {
    this.disposeWebGlAddon();
  }

  private disposeWebGlAddon() {
    this.webglPool.remove(this);
    this._webglContextLossDisposable?.dispose();
    this._webglContextLossDisposable = undefined;
    this._webglAddon?.dispose();
    this._webglAddon = undefined;
  }

  private handleWebGlContextLoss() {
    this._isWebglContextLostSubject.next(true);
    this.disposeWebGlAddon();
    this.scheduleWebGlRestore();
  }

  /**
   * One attempt per delay in WEBGL_RESTORE_DELAYS_MS; a context that keeps
   * getting lost (the GPU is gone, a remote session without acceleration)
   * is given up on after the last, instead of retrying every few seconds for
   * the rest of the session.
   */
  private scheduleWebGlRestore() {
    if (!this._webglEnabled || this._disposed || this._webglRestoreTimeout) {
      return;
    }
    const restoreDelay = Renderer.WEBGL_RESTORE_DELAYS_MS[this._webglRestoreAttempt];
    if (restoreDelay === undefined) {
      this.giveUpWebGl("lost", new Error("WebGL context was lost repeatedly"));
      return;
    }
    this._webglRestoreAttempt += 1;
    this._webglRestoreTimeout = setTimeout(() => {
      this._webglRestoreTimeout = undefined;
      if (this._disposed) {
        return;
      }
      if (this.useWebGl("lost")) {
        this._isWebglContextLostSubject.next(false);
      }
    }, restoreDelay);
  }
}
