import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { ShellProfile } from "@cogno/core/infrastructure/config/models/shell-config";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { ShellLineEditorActionContract } from "@cogno/core/session/shells/shell-definition";
import { CursorHandler } from "@cogno/core/terminal/handlers/cursor.handler";
import { FocusHandler } from "@cogno/core/terminal/handlers/focus.handler";
import { MouseHandler } from "@cogno/core/terminal/handlers/mouse.handler";
import {
  PtyHandler,
  PtyHandlerListener,
  PtyOpenMode,
} from "@cogno/core/terminal/handlers/pty.handler";
import { ResizeHandler } from "@cogno/core/terminal/handlers/resize.handler";
import { ScrollStateHandler } from "@cogno/core/terminal/handlers/scroll-state.handler";
import { SelectionHandler } from "@cogno/core/terminal/handlers/selection.handler";
import { MachineState, MachineStateSnapshot } from "@cogno/core/terminal/machine-state";
import type { MachineTerminal } from "@cogno/core/terminal/machine-terminal";
import { IPty, Pty } from "@cogno/core/terminal/pty";
import { ReadAlong } from "@cogno/core/terminal/read-along";
import { IRenderer, Renderer } from "@cogno/core/terminal/renderer";
import {
  isHostError,
  isSameCogno,
  Opener,
  OsPlatform,
  OtherCognoContract,
  PtyTransport,
  SESSION_TOKEN_VARIABLE,
  TerminalExitContract,
} from "@cogno/platform";
import { ClipboardAccess } from "@cogno/platform/clipboard";
import { ProcessTreeSnapshot, TauriPty } from "@cogno/platform/pty";
import {
  TerminalId,
  TerminalSearchRequestContract,
  TerminalSearchRevealRequestContract,
} from "@cogno/shared/domain";
import { IDisposable } from "@cogno/shared/support";
import { ContextMenuItem } from "@cogno/shared/ui";
import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  map,
  merge,
  Observable,
  Subject,
  Subscription,
} from "rxjs";
import { CommandBlockResolver } from "../decoration/command-block-resolver";
import { buildCommandMenuItems } from "../decoration/command-menu-items";
import { PromptMarkerRegistry, promptMarkerIdOf } from "../decoration/prompt-marker.registry";
import { ContextMenuOverlayPort } from "../decoration/prompt-renderer";
import { CommandLineEditor } from "../editor/command-line.editor";
import { TerminalInputWriter } from "../editor/input-writer";
import { ClipboardHandler } from "../handlers/clipboard.handler";
import { FullScreenAppHandler } from "../handlers/full-screen-app.handler";
import { InputHandler } from "../handlers/input.handler";
import { LinkHandler } from "../handlers/link.handler";
import { ResumeLinkHandler } from "../handlers/resume-link.handler";
import { TerminalNotificationHandler } from "../handlers/terminal-notification.handler";
import { TerminalPaddingHandler } from "../handlers/terminal-padding.handler";
import { TerminalSearchHandler } from "../handlers/terminal-search.handler";
import { TerminalTitleHandler } from "../handlers/terminal-title.handler";
import { Command } from "../model/command.model";
import { TerminalCommandHistoryStore } from "../model/command-history.store";
import { CommandLineBuffer } from "../model/command-line.buffer";
import { CommandLineObserver } from "../model/command-line.observer";
import { SessionModel, SessionModelSnapshot, TerminalInput } from "../model/session-model";
import { CommandRecorder, RECORDS_NOTHING } from "../recorder/command-recorder";
import { SessionFact } from "../session-facts";
import { shellDefinitions } from "../shells/shell-definitions";
import { INTEGRATION_VERSION } from "../shells/shell-integration.manifest";
import { serializeScrollback } from "./scrollback-serializer";
import { SessionBackend } from "./session-backend";
import {
  type CommandSnapshot,
  SESSION_SNAPSHOT_VERSION,
  type SessionSnapshot,
} from "./session-snapshot";
import { toTerminalMachineOptions } from "./terminal-machine-options.mapper";

/** Both halves of a session's state as one read-only view. */
export type SessionState = MachineStateSnapshot & SessionModelSnapshot;

/** The concealed prompt marker line the shell integration prints (`^^#<id>`). */
const MARKER_ID_PATTERN = /\^\^#(\d+)/g;
/**
 * A concealed anchor line written above a restored session's replay; a decoration
 * draws the visible divider on it. Concealed so no text shows, and stripped on
 * capture so boundaries never accumulate.
 */
const RESTORE_BOUNDARY_SENTINEL = "COGNO:RESTORE-BOUNDARY";
// Built from a char code so the ESC control char isn't a literal in a regex.
const SGR_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const SGR_RESET = `${String.fromCharCode(27)}[0m`;

function plainText(serialized: string): string {
  return serialized.replace(SGR_PATTERN, "").trim();
}

/**
 * Cut the idle prompt a session closed on off the end of its serialized
 * scrollback: the marker line and the blank line the prompt starts with. The
 * restored session prints its own prompt below the boundary, so the old one
 * would show as a second, dead prompt. A marker with anything after it (typed
 * input, a running command's output) is history and stays.
 */
function cutIdlePrompt(serialized: string): { scrollback: string; idlePromptId?: string } {
  const lines = serialized.split("\r\n");
  const dropTrailingBlankLines = () => {
    while (lines.length > 0 && plainText(lines[lines.length - 1]) === "") lines.pop();
  };
  dropTrailingBlankLines();
  const idlePromptId = promptMarkerIdOf(plainText(lines[lines.length - 1] ?? ""));
  if (idlePromptId === undefined) {
    return { scrollback: serialized };
  }
  lines.pop();
  dropTrailingBlankLines();
  // The cut took the serializer's closing reset along.
  return { scrollback: lines.length > 0 ? `${lines.join("\r\n")}${SGR_RESET}` : "", idlePromptId };
}
/**
 * Shift restored marker ids past any the live session will mint. bash/zsh count
 * from 1 each session, so without this a restored `^^#1` would collide with the
 * new `^^#1` and the registry would drop the live marker; PowerShell uses epoch
 * timestamps, which stay well below this bound for millennia.
 */
const RESTORED_MARKER_ID_OFFSET = 1_000_000_000_000_000;

/**
 * A restored session waits a frame after its first attach for the
 * container's layout before it replays. A hidden or minimized window draws
 * no frame, ever - this timer stands in, and the fit's measurements force
 * the layout anyway.
 */
export const RESTORE_FRAME_FALLBACK_MS = 100;

function offsetMarkerId(id: string): string {
  const numeric = Number(id);
  return Number.isFinite(numeric) ? String(numeric + RESTORED_MARKER_ID_OFFSET) : id;
}

/**
 * Axis A - runtime (ARCHITECTURE.md 2.3). `allocated` until started;
 * `starting` while the shell spawns; `running` once it does, `failed` with
 * a reason when it does not. A running shell either `exited` on its own or
 * is `closing` because the workbench said so; both end in `closed`.
 */
type SessionRuntimeStatus =
  | "allocated"
  | "starting"
  | "running"
  | "failed"
  | "exited"
  /** Another Cogno shows the shell now; it runs on, but not here. */
  | "takenOver"
  | "closing"
  | "closed";

export type SessionRuntime = {
  readonly status: SessionRuntimeStatus;
  /** Why the start failed; only while `failed`. */
  readonly reason?: string;
  /** How the shell ended; only from `exited` on. */
  readonly exit?: TerminalExitContract;
  /** Who shows the shell, when known; only while `takenOver`. */
  readonly takenBy?: OtherCognoContract;
};

/** Axis B - display: whether the machine is in the DOM right now. */
type SessionDisplay = "detached" | "attached";

/** How long after the shell started its COGNO:CAPS handshake is waited for. */
const HANDSHAKE_TIMEOUT_MS = 10_000;
/** Padding and theme changes settle before the terminal is measured again. */
const RESIZE_AFTER_LAYOUT_CHANGE_MS = 100;

/**
 * One running session: owns the machine (pty, renderer), the model, the
 * recorder and every handler, and composes them. It states facts on
 * `facts$` and offers methods; it holds no bus and knows nothing about
 * panes, tabs or the workbench (ARCHITECTURE.md 2.3).
 *
 * Two axes, independent of each other: the runtime (`start`, `retry`,
 * `close`) and the display (`attach`, `detach`). The shell runs and the
 * model is kept whether or not the terminal is on screen; `detach` never
 * ends a session, only `close` does.
 */
export class SessionHost {
  readonly machine = new MachineState();
  readonly model: SessionModel;

  private readonly renderer: IRenderer;
  private readonly pty: IPty;
  private readonly hostFacts = new Subject<SessionFact>();
  private readonly runtime$$ = new BehaviorSubject<SessionRuntime>({ status: "allocated" });
  private readonly canReadAlong$$ = new BehaviorSubject(true);
  private _display: SessionDisplay = "detached";
  /** A focus asked for while off screen, honoured on attach. */
  private _focusOnAttach = false;
  private readonly subscription = new Subscription();
  private readonly disposables: IDisposable[] = [];
  private readonly commandBlockResolver: CommandBlockResolver;

  private _terminalId?: TerminalId;
  private _shellProfile?: ShellProfile;
  /** The element the machine renders into; created on the first attach. */
  private hostElement?: HTMLDivElement;
  private ptyHandler?: PtyHandler;
  private resizeHandler?: ResizeHandler;
  private focusHandler?: FocusHandler;
  private inputHandler?: InputHandler;
  private clipboardHandler?: ClipboardHandler;
  private searchHandler?: TerminalSearchHandler;
  private editor?: CommandLineEditor;
  private promptMarkerRegistry?: PromptMarkerRegistry;
  /** A snapshot waiting to be replayed on the first attach. */
  private _pendingRestore?: SessionSnapshot;
  /** Whether the shell already runs and is shown, not started; see `showRunning`. */
  private _showsRunning = false;
  /** The token of a shell that already runs; see `showRunning`. */
  private _runningToken?: string;
  private _restoreScheduled = false;
  private handshakeTimeout?: ReturnType<typeof setTimeout>;

  constructor(
    /** The window's operating system: which key opens a link. */
    private readonly os: OsPlatform,
    private readonly clipboard: ClipboardAccess,
    private readonly configService: ConfigService,
    private readonly opener: Opener,
    private readonly contextMenuOverlay: ContextMenuOverlayPort,
    ptyTransport: PtyTransport,
    historyStore: TerminalCommandHistoryStore,
    recorder: CommandRecorder,
    private readonly backend: SessionBackend,
  ) {
    this.model = new SessionModel(this.backend.os, historyStore, recorder);
    this.pty = new Pty(ptyTransport, {
      host: this.backend.host,
      integrationVersion: INTEGRATION_VERSION,
    });
    this.renderer = new Renderer(
      toTerminalMachineOptions(this.configService.config),
      this.backend.os,
    );
    // The machine reports faults, it does not handle them: the host decides
    // who hears about it (ARCHITECTURE.md 2.1, boundary decision 2).
    this.subscription.add(
      this.pty.faults$.subscribe((fault) => {
        ErrorReporter.reportException({
          error: fault.error,
          handled: true,
          source: "Pty",
          context: { operation: fault.operation, ...fault.context },
        });
        // Output that did not arrive whole is the user's business too, not
        // only the log's: the shell may sit on a full buffer afterwards.
        const reason =
          fault.operation === "onData"
            ? "chunksLost"
            : fault.operation === "ack"
              ? "ackFailed"
              : undefined;
        if (reason) {
          const detail = fault.error instanceof Error ? fault.error.message : String(fault.error);
          this.hostFacts.next({ type: "outputDegraded", reason, detail });
        }
      }),
    );
    this.subscription.add(
      this.renderer.webglGivenUp$.subscribe((givenUp) =>
        ErrorReporter.reportWarning({
          message:
            givenUp.reason === "unavailable"
              ? "WebGL is unavailable; the DOM renderer draws this terminal"
              : "WebGL context was lost repeatedly; the DOM renderer draws this terminal from now on",
          source: "Renderer",
          context: {
            reason: givenUp.reason,
            error: String(givenUp.error),
            terminalId: this._terminalId,
          },
        }),
      ),
    );
    this.commandBlockResolver = new CommandBlockResolver(() => this.renderer.terminal);
  }

  // ---- what the session says and shows --------------------------------

  /** What happened in this session, in order: the model's facts and the host's own. */
  get facts$(): Observable<SessionFact> {
    return merge(this.model.facts$, this.hostFacts.asObservable());
  }

  get runtime(): SessionRuntime {
    return this.runtime$$.value;
  }

  get runtime$(): Observable<SessionRuntime> {
    return this.runtime$$.asObservable();
  }

  /** The session is closing or closed: nothing may start or write any more. */
  private get isEnding(): boolean {
    const status = this.runtime.status;
    return status === "closing" || status === "closed";
  }

  get display(): SessionDisplay {
    return this._display;
  }

  get terminalId(): TerminalId | undefined {
    return this._terminalId;
  }

  get state(): SessionState {
    return { ...this.machine.state, ...this.model.state };
  }

  get state$(): Observable<SessionState> {
    return combineLatest([this.machine.state$, this.model.state$]).pipe(
      map(([machine, model]) => ({ ...machine, ...model })),
    );
  }

  get isFocused(): boolean {
    return this.machine.isFocused;
  }

  get hasSelection(): boolean {
    return this.machine.hasSelection;
  }

  get isCommandRunning(): boolean {
    return this.model.isCommandRunning;
  }

  get input(): TerminalInput {
    return this.model.input;
  }

  get isWebglContextLost$(): Observable<boolean> {
    return this.renderer.isWebglContextLost$;
  }

  // ---- axis A: runtime ---------------------------------------------------

  initialize(terminalId: TerminalId, shellProfile: ShellProfile): void {
    if (!shellProfile.shell_type) {
      throw new Error("Shell profile must define a shell type.");
    }
    this._terminalId = terminalId;
    this._shellProfile = shellProfile;
    this.model.initialize(
      terminalId,
      shellProfile.shell_type,
      shellProfile,
      this.backend.os,
      this.backend.host,
    );
  }

  /**
   * Spawns the shell and wires everything that works without a DOM: the
   * core parses, the markers anchor, the model lives - on screen or not.
   */
  start(): void {
    const terminalId = this._terminalId;
    const shellProfile = this._shellProfile;
    if (!terminalId || !shellProfile) {
      throw new Error("SessionHost must be initialized before start");
    }
    if (this.runtime.status !== "allocated") return;
    this.setRuntime({ status: "starting" });

    // The session's secret: the integration scripts echo it back in every
    // model-changing OSC sequence, so output content cannot impersonate
    // them. Created here, before the first byte can arrive - or, for a
    // shell that already runs, the one it was started with.
    const running = this._showsRunning;
    const sessionToken = this._runningToken ?? createSessionToken();
    if (running) {
      // The host plays back what it kept, which is newer than any snapshot.
      this._pendingRestore = undefined;
    }
    this.model.setSessionToken(sessionToken);
    const spawnProfile: ShellProfile = {
      ...shellProfile,
      env: { ...shellProfile.env, [SESSION_TOKEN_VARIABLE]: sessionToken },
    };

    // The machine takes values; reading the config and pushing them again
    // when it changes is the host's job (ARCHITECTURE.md 2.1). A theme
    // change alters the usable area, so the terminal is measured again.
    this.subscription.add(
      this.configService.config$.subscribe((config) => {
        this.renderer.setOptions(toTerminalMachineOptions(config));
        this.resizeSoon();
      }),
    );
    this.subscription.add(
      this.model.facts$.subscribe((fact) => {
        if (fact.type === "paddingChanged") this.resizeSoon();
      }),
    );

    this.ptyHandler = new PtyHandler(terminalId, this.pty, spawnProfile, {
      mode: running ? "attach" : "spawn",
      listener: this.ptyListener(spawnProfile),
    });
    // A restored session defers the shell spawn to its first attach: the saved
    // scrollback must be written into an open, final-sized terminal before the
    // shell (ConPTY on Windows especially) paints, so it paints below the
    // scrollback, not over it.
    if (!this._pendingRestore) {
      this.disposables.push(this.renderer.register(this.ptyHandler));
    }

    this.focusHandler = new FocusHandler((focused) => this.onFocusChanged(focused));
    this.disposables.push(this.renderer.register(new TerminalTitleHandler(this.model)));
    this.disposables.push(
      this.renderer.register(new TerminalNotificationHandler(this.model, this.machine)),
    );
    this.disposables.push(
      this.renderer.register(new FullScreenAppHandler(this.model, this.machine)),
    );
    this.disposables.push(this.renderer.register(this.focusHandler));
    const selectionHandler = new SelectionHandler(this.machine);
    this.disposables.push(this.renderer.register(selectionHandler));
    this.searchHandler = new TerminalSearchHandler(this.model, this.configService);
    this.disposables.push(this.renderer.register(this.searchHandler));
    this.disposables.push(this.renderer.register(new CursorHandler(this.machine)));
    this.disposables.push(this.renderer.register(new ScrollStateHandler(this.machine)));
    this.disposables.push(
      this.renderer.register(new LinkHandler(this.clipboard, this.model, this.opener, this.os)),
    );
    this.disposables.push(
      this.renderer.register(new ResumeLinkHandler(this.clipboard, this.pty, this.os)),
    );

    this.registerCommandLine(shellProfile, selectionHandler);
  }

  /** What the session does with what its shell's start and end report. */
  private ptyListener(spawnProfile: ShellProfile): PtyHandlerListener {
    return {
      onSpawned: (mode) => {
        this.setRuntime({ status: "running" });
        // A shell that already runs made its handshake long ago; the host
        // plays it back with the output it kept. A new one makes it now.
        if (mode === "spawn") this.watchForHandshake(spawnProfile);
      },
      onReplayed: () => {
        // Off screen there is no size to have: the next attach gives it.
        const size = this.display === "attached" ? this.resizeHandler?.sizeAfterHold() : undefined;
        this.pty.replayed(size);
      },
      onTakenOver: (by) => {
        this.stopWatchingForHandshake();
        this.setRuntime({ status: "takenOver", takenBy: by });
      },
      onHandedBack: () => {
        // Only a session that still waits for its shell has use for it.
        if (this.runtime.status === "takenOver") {
          this.hostFacts.next({ type: "handedBack" });
        }
      },
      onFailed: (error, mode) => this.onStartFailed(error, mode),
      onExited: (exit) => {
        this.stopWatchingForHandshake();
        this.setRuntime({ status: "exited", exit });
        this.hostFacts.next({ type: "exited", exit });
      },
      onOutput: () => this.hostFacts.next({ type: "outputReceived" }),
    };
  }

  /** Wires what reads and writes the command line: clipboard, input, editor. */
  private registerCommandLine(
    shellProfile: ShellProfile,
    selectionHandler: SelectionHandler,
  ): void {
    const shellDefinition = shellProfile.enable_shell_integration
      ? shellDefinitions.find(
          (definition) => definition.support.shellType === shellProfile.shell_type,
        )
      : undefined;

    // Shared prompt-marker positions, buffer reads and input writes: the
    // observer anchors/maintains the markers, the editor and clipboard
    // handler read them for selection math and share one pty-writing path. A
    // single instance per session keeps them consistent after a `clear` or
    // reflow.
    const promptMarkerRegistry = new PromptMarkerRegistry();
    this.promptMarkerRegistry = promptMarkerRegistry;
    const commandLineBuffer = new CommandLineBuffer(promptMarkerRegistry);
    const inputWriter = new TerminalInputWriter(
      this.pty,
      this.model,
      shellDefinition?.lineEditor,
      () => this.scrollToBottomOnUserInput(),
    );
    this.disposables.push(promptMarkerRegistry);

    this.clipboardHandler = new ClipboardHandler(
      this.clipboard,
      this.model,
      this.pty,
      this.configService,
      selectionHandler,
      commandLineBuffer,
      inputWriter,
    );
    this.disposables.push(this.renderer.register(this.clipboardHandler));
    this.inputHandler = new InputHandler(this.model, this.pty, () =>
      this.scrollToBottomOnUserInput(),
    );
    this.disposables.push(this.renderer.register(this.inputHandler));

    if (shellProfile.enable_shell_integration) {
      this.disposables.push(
        this.renderer.register(
          new CommandLineObserver(
            this.model,
            this.configService.getPromptSegments(),
            this.contextMenuOverlay,
            this.clipboard,
            promptMarkerRegistry,
            commandLineBuffer,
            this.configService.getPromptSeparator(),
          ),
        ),
      );
      this.editor = new CommandLineEditor(
        this.clipboard,
        this.model,
        shellDefinition?.lineEditor,
        commandLineBuffer,
        inputWriter,
      );
      this.disposables.push(this.renderer.register(this.editor));
    }
  }

  /** Whether the shell runs on this machine, where Cogno starts shells. */
  get runsOnThisMachine(): boolean {
    return this.backend.host === undefined;
  }

  /**
   * Tries the shell again after a failed start, or after it ended without the
   * user ending it. On this machine that starts a new one - or shows the one
   * that still runs; on another, Cogno attaches again to the shell there.
   */
  retry(): void {
    if (!this.canRetry() || !this.ptyHandler) return;
    this.setRuntime({ status: "starting" });
    this.ptyHandler.restart(this.backend.host === undefined ? "spawn" : "attach");
  }

  /**
   * The start found its shell running (`shellAlreadyRuns`), but it cannot be
   * shown: the start failed after all, and Retry tries again.
   */
  failStart(error: unknown): void {
    if (this.runtime.status !== "starting") return;
    this.fail(error);
  }

  /**
   * Ends the session: the workbench decided so. `endsShell`: the terminal
   * goes for good; otherwise another session of it takes the shell on.
   * Idempotent.
   */
  close(endsShell: boolean): void {
    if (this.isEnding) return;
    this.setRuntime({ status: "closing" });
    this.stopWatchingForHandshake();
    this.detach();
    this.model.dispose();
    this.hostFacts.complete();
    this.renderer.dispose();
    if (endsShell) this.pty.dispose();
    else this.pty.release();
    this.disposables.forEach((disposable) => {
      disposable.dispose();
    });
    this.subscription.unsubscribe();
    this.setRuntime({ status: "closed" });
    this.runtime$$.complete();
  }

  // ---- axis B: display -----------------------------------------------------

  /**
   * Puts the terminal on screen inside `parent`. The first time it opens the
   * machine and hooks up what needs a DOM; afterwards it only moves the
   * element. Sizing happens here, never while detached: a detached resize
   * reflows nothing the cursor sits on (session-headless.spec.ts).
   */
  attach(parent: HTMLElement): void {
    if (!this._terminalId) {
      throw new Error("SessionHost must be initialized before attach");
    }
    if (!this.hostElement) {
      this.hostElement = this.openInto(document.createElement("div"));
    }
    if (this.hostElement.parentElement !== parent) {
      parent.appendChild(this.hostElement);
    }
    this._display = "attached";
    this.renderer.setVisible(true);
    this.resizeHandler?.resize();
    if (this._focusOnAttach) {
      this._focusOnAttach = false;
      this.focusHandler?.focus();
    }
    this.scheduleRestoreIfPending();
  }

  /**
   * While another Cogno shows the shell: shows it in `container` as it is
   * shown there, read only, in a terminal of its own. Ends with the returned
   * handle, and by itself when the shell comes back or ends. Once it failed
   * or was stopped, `readsAlong$` says so.
   */
  readAlong(container: HTMLDivElement): IDisposable {
    const terminalId = this._terminalId;
    const config = this.configService.config;
    const renderer = new Renderer(toTerminalMachineOptions(config), this.backend.os);
    // Before it opens: what was kept is played back at once, its prompts with it.
    const prompts = this.showPromptsReadAlong(renderer);
    const readAlong = new ReadAlong(this.pty, renderer, {
      onFailed: (error) => {
        ErrorReporter.reportException({
          error,
          handled: true,
          source: "SessionHost",
          context: { operation: "readAlong", terminalId },
        });
        this.canReadAlong$$.next(false);
      },
      onStopped: () => this.canReadAlong$$.next(false),
    });
    readAlong.open(container, config.font?.enable_ligatures ?? false);
    const configChanges = this.configService.config$.subscribe((changed) =>
      readAlong.setOptions(toTerminalMachineOptions(changed)),
    );
    return {
      dispose: () => {
        configChanges.unsubscribe();
        prompts?.dispose();
        readAlong.dispose();
      },
    };
  }

  /**
   * The prompts read along, as this Cogno draws its own. They come from a
   * model of their own, which records nothing and which nothing listens to:
   * what runs there is the other Cogno's, its log and its notifications too.
   * Without a menu: what it offers acts on this session.
   */
  private showPromptsReadAlong(renderer: IRenderer): IDisposable | undefined {
    const shellProfile = this._shellProfile;
    const terminalId = this._terminalId;
    if (!shellProfile?.enable_shell_integration || !terminalId) return undefined;
    const model = new SessionModel(
      this.backend.os,
      new TerminalCommandHistoryStore(),
      RECORDS_NOTHING,
    );
    model.initialize(
      terminalId,
      shellProfile.shell_type,
      shellProfile,
      this.backend.os,
      this.backend.host,
    );
    // The shell's prompts carry the token it was started with.
    const sessionToken = this.model.sessionToken;
    if (sessionToken !== undefined) model.setSessionToken(sessionToken);
    const markerRegistry = new PromptMarkerRegistry();
    const observer = renderer.register(
      new CommandLineObserver(
        model,
        this.configService.getPromptSegments(),
        undefined,
        this.clipboard,
        markerRegistry,
        new CommandLineBuffer(markerRegistry),
        this.configService.getPromptSeparator(),
      ),
    );
    return {
      dispose: () => {
        observer.dispose();
        markerRegistry.dispose();
        model.dispose();
      },
    };
  }

  /**
   * Whether the shell, shown by another Cogno, is read along here: until that
   * failed or was stopped, and again once the shell is taken over anew.
   */
  get readsAlong$(): Observable<boolean> {
    return combineLatest([this.runtime$, this.canReadAlong$$]).pipe(
      map(([runtime, canReadAlong]) => runtime.status === "takenOver" && canReadAlong),
      distinctUntilChanged(),
    );
  }

  /**
   * Who reads along the shell this session shows; none while it shows
   * nothing.
   */
  get readers$(): Observable<readonly OtherCognoContract[]> {
    return new Observable((subscriber) => {
      const readers = this.pty.onReaders((cognos) => subscriber.next(cognos));
      return () => readers.dispose();
    });
  }

  /** Ends everybody reading along the shell this session shows. */
  stopReadAlong(): void {
    this.pty.stopReadAlong();
  }

  /** Takes the terminal off screen; the shell and the model carry on. */
  detach(): void {
    if (this.display === "detached") return;
    this.hostElement?.remove();
    this.renderer.setVisible(false);
    this._display = "detached";
  }

  private openInto(element: HTMLDivElement): HTMLDivElement {
    element.classList.add("session-host");
    element.style.width = "100%";
    element.style.height = "100%";
    this.renderer.open(element, this.configService.config.font?.enable_ligatures ?? false);
    // xterm has a textarea only now; native focus and blur are reported from here on.
    this.focusHandler?.watchTextarea();
    this.resizeHandler = new ResizeHandler(
      this.pty,
      element,
      this.machine,
      () => this.ptyHandler?.isReplaying ?? false,
    );
    this.disposables.push(this.renderer.register(this.resizeHandler));
    this.disposables.push(this.renderer.register(new MouseHandler(element, this.machine)));
    this.disposables.push(
      this.renderer.register(
        new TerminalPaddingHandler(this.model, this.configService, element, this.renderer),
      ),
    );
    return element;
  }

  // ---- focus and view --------------------------------------------------

  /**
   * Hands the keyboard to the terminal. Off screen there is nothing to hand
   * it to yet, so the wish keeps until the attach: the workbench names the
   * pane that gets the keyboard (a fresh split, the pane of a selected tab)
   * before its view exists. The session never takes the keyboard on its
   * own: a restored workspace's shells answer in no particular order, and
   * the last one must not snatch it from the pane the user had.
   */
  focus(): void {
    if (this.display !== "attached") {
      this._focusOnAttach = true;
      return;
    }
    this.focusHandler?.focus();
  }

  blur(): void {
    this._focusOnAttach = false;
    this.focusHandler?.blur();
  }

  setVisible(visible: boolean): void {
    this.renderer.setVisible(visible);
  }

  scrollToBottom(): void {
    this.renderer.terminal.scrollToBottom();
  }

  // ---- input -----------------------------------------------------------

  clearBuffer(): void {
    this.inputHandler?.clearBuffer();
  }

  /** Writes text as if typed. */
  writeRaw(text: string): void {
    this.inputHandler?.writeRaw(text);
  }

  /** Types dropped or picked paths, rendered for this session's shell. */
  insertPaths(paths: readonly string[]): void {
    const renderedPaths = paths
      .map((path) => this.model.renderPathForInsertion(path))
      .filter((path): path is string => Boolean(path));
    if (renderedPaths.length === 0) return;
    this.writeRaw(renderedPaths.join(" "));
  }

  paste(): Promise<void> {
    return this.clipboardHandler?.paste() ?? Promise.resolve();
  }

  copy(): Promise<void> {
    return this.clipboardHandler?.copy() ?? Promise.resolve();
  }

  /** The user's answer to the fact `clipboardReadRequested`. */
  answerClipboardRead(allowed: boolean): Promise<void> {
    return this.clipboardHandler?.answerClipboardRead(allowed) ?? Promise.resolve();
  }

  cut(): void {
    this.editor?.cut();
  }

  runEditorAction(actionId: ShellLineEditorActionContract): void {
    this.editor?.runEditorAction(actionId);
  }

  replaceInput(inputText: string, cursorIndex: number, autoExecute?: boolean): void {
    this.editor?.replaceInput(inputText, cursorIndex, autoExecute);
  }

  search(request: TerminalSearchRequestContract): void {
    this.searchHandler?.search(request);
  }

  reveal(request: TerminalSearchRevealRequestContract): void {
    this.searchHandler?.reveal(request);
  }

  // ---- reading the buffer ---------------------------------------------

  /**
   * Record this session's running command (if any) as aborted, before the shell
   * is killed on quit, so it isn't lost from history. Awaited.
   */
  recordAbortedCommand(): Promise<void> {
    return this.model.recordAbortedCommand();
  }

  /**
   * A restorable snapshot of the buffer: the scrollback serialized to text with
   * SGR colours and the concealed `^^#` marker lines, plus per-command metadata,
   * so a restored session looks and behaves like it did at close.
   * The idle prompt it closed on is left out - the restored session has its own.
   * `maxLines <= 0` captures nothing.
   */
  snapshot(maxLines: number): SessionSnapshot {
    if (maxLines <= 0) {
      return { version: SESSION_SNAPSHOT_VERSION, scrollback: null, commands: [] };
    }
    // Restored but never shown: the buffer is still empty, the session's
    // content is the snapshot waiting to be replayed. Saving the empty buffer
    // would lose it.
    if (this._pendingRestore) {
      return this._pendingRestore;
    }
    const captured = this.captureScrollback(maxLines);
    return {
      version: SESSION_SNAPSHOT_VERSION,
      scrollback: captured?.scrollback ?? null,
      commands: captured ? this.captureCommands(captured.idlePromptId) : [],
    };
  }

  /**
   * The recent buffer serialized with colours and attributes (incl. the conceal
   * that hides `^^#` marker lines). Restored marker ids are shifted into a range
   * the live session's ids never reach, so restored markers can't collide with
   * new ones - bash/zsh restart their counter at 1.
   */
  private captureScrollback(
    maxLines: number,
  ): { scrollback: string; idlePromptId: string | undefined } | null {
    const terminal = this.renderer?.terminal;
    if (!terminal) {
      return null;
    }
    const buffer = terminal.buffer.active;
    const beginLineIndex = Math.max(0, buffer.length - maxLines);
    const serialized = serializeScrollback(buffer, beginLineIndex, buffer.length);
    if (serialized === "") {
      return null;
    }
    // Drop any boundary lines from earlier restores so they don't accumulate:
    // each restore writes its own, and re-capturing the previous one would stack
    // them.
    const withoutBoundaries = serialized
      .split("\r\n")
      .filter((line) => plainText(line) !== RESTORE_BOUNDARY_SENTINEL)
      .join("\r\n");
    const { scrollback, idlePromptId } = cutIdlePrompt(withoutBoundaries);
    if (plainText(scrollback) === "") {
      return null;
    }
    return {
      scrollback: scrollback.replace(
        MARKER_ID_PATTERN,
        (_match, digits: string) => `^^#${offsetMarkerId(digits)}`,
      ),
      idlePromptId,
    };
  }

  /**
   * The reported metadata of every command, with marker ids shifted to match.
   * The shell integration's own bootstrap dot-source is dropped: the user did not
   * run it, and without metadata its (concealed) restored marker renders nothing
   *.
   */
  private captureCommands(idlePromptId: string | undefined): CommandSnapshot[] {
    return this.model.commands
      .filter((command) => !command.isIntegrationBootstrap && command.id !== idlePromptId)
      .map((command) => ({
        id: offsetMarkerId(command.id),
        directory: command.directory ?? "",
        machine: command.machine ?? "",
        user: command.user ?? "",
        data: command.rawData,
      }));
  }

  /**
   * The session's shell already runs (Cogno was closed and it went on, or
   * another Cogno started it): `start()` shows it instead of starting one.
   * `sessionToken` is the secret it was started with; without one, the
   * session makes up a secret nothing can echo back. Called before start().
   */
  showRunning(sessionToken: string | undefined): void {
    this._showsRunning = true;
    this._runningToken = sessionToken;
  }

  /**
   * The session's shell runs, but another Cogno - or another window of this
   * one - shows it: instead of `start()`, the session says so and waits.
   * Taking the shell is the user's to decide; a new session does that.
   */
  startShownElsewhere(by: OtherCognoContract | undefined): void {
    const terminalId = this._terminalId;
    if (!terminalId) throw new Error("SessionHost must be initialized before start");
    if (this.runtime.status !== "allocated") return;
    this.setRuntime({ status: "takenOver", takenBy: by });
    // No shell is opened, so nothing listens yet: the session hears like one
    // whose shell was taken over that it came back, or that it ended.
    this.pty.onHandedBack(() => {
      if (this.runtime.status === "takenOver") this.hostFacts.next({ type: "handedBack" });
    });
    this.pty.onExit(({ reason }) => {
      this.setRuntime({ status: "exited", exit: reason });
      this.hostFacts.next({ type: "exited", exit: reason });
    });
    this.pty.watchShownElsewhere(terminalId, by).catch((error) =>
      ErrorReporter.reportException({
        error,
        handled: true,
        source: "SessionHost",
        context: { operation: "watchShownElsewhere", terminalId },
      }),
    );
  }

  /**
   * Replay a snapshot's scrollback into the buffer, above a separator line, then
   * re-anchor its markers and seed their command metadata so the decorations
   * render. The replay is dead scrollback - the live prompt runs below it - so
   * the model must not read it as input: `beginRestore` gates the observer's
   * input mirror until the writes are parsed. A snapshot of a different version
   * or without scrollback is ignored.
   */
  restore(snapshot: SessionSnapshot): void {
    if (snapshot.version !== SESSION_SNAPSHOT_VERSION || !snapshot.scrollback) {
      return;
    }
    // Stash it; the replay waits for the first attach, when the terminal is open
    // and at its final size. Called before start() so start() defers the pty.
    this._pendingRestore = snapshot;
  }

  private scheduleRestoreIfPending(): void {
    if (!this._pendingRestore || this._restoreScheduled) {
      return;
    }
    this._restoreScheduled = true;
    // A frame after the first attach the container has laid out, so the fit
    // yields the real row count the fill and the pty spawn depend on.
    // Whichever comes first replays; the other is cancelled, and so are both
    // when the session closes before either fires.
    const settle = () => {
      clearTimeout(fallback);
      cancelAnimationFrame(frame);
    };
    const complete = () => {
      settle();
      this.completeRestore();
    };
    const fallback = setTimeout(complete, RESTORE_FRAME_FALLBACK_MS);
    const frame = requestAnimationFrame(complete);
    this.disposables.push({ dispose: settle });
  }

  /**
   * Replay the stashed snapshot into the now-open, final-sized terminal, then
   * spawn the shell. On Windows the restored scrollback is pushed above the
   * viewport with a screenful of blank lines first and the cursor set to the
   * top of that fresh area: a ConPTY takes its screen to begin there. The one
   * of Windows clears the screen on start and would paint over the scrollback;
   * the one Cogno ships clears nothing and would write where the cursor was
   * left. The observer must not read the replay as input: `beginRestore` gates
   * it until the writes are parsed.
   */
  private completeRestore(): void {
    const snapshot = this._pendingRestore;
    this._pendingRestore = undefined;
    const terminal = this.renderer?.terminal;
    // Snapshots saved before the capture cut the idle prompt still carry it.
    const { scrollback, idlePromptId } = cutIdlePrompt(snapshot?.scrollback ?? "");
    if (!snapshot || !scrollback || !terminal) {
      this.startDeferredPty();
      return;
    }
    // Fit the terminal (not the pty - it isn't spawned yet) so the fill and the
    // pty's spawn size use the real row count.
    this.resizeHandler?.fitTerminalWithoutPty();

    this.model.beginRestore();
    terminal.write(scrollback);
    // A concealed anchor line for the boundary; a decoration draws the visible
    // divider on it once it is parsed. Concealed + stripped on capture, so no
    // text is written and boundaries never stack.
    terminal.write(`\r\n\x1b[8m${RESTORE_BOUNDARY_SENTINEL}\x1b[0m`, () =>
      this.renderRestoreBoundary(terminal),
    );
    const trailer =
      this.backend.os === "windows" ? `${"\r\n".repeat(terminal.rows)}\x1b[H` : "\r\n";
    terminal.write(trailer, () => {
      // xterm may call back after the session closed.
      if (this.isEnding) return;
      this.model.updateCommands(
        snapshot.commands
          .filter((command) => command.id !== idlePromptId)
          .map((command) => {
            const restored = new Command(
              command.id,
              command.directory,
              command.machine,
              command.user,
            );
            restored.setData(command.data);
            return restored;
          }),
      );
      this.promptMarkerRegistry?.anchorRestoredMarkers();
      this.model.endRestore();
      this.startDeferredPty();
    });
  }

  /**
   * Draw the subtle full-width divider marking where the restored scrollback
   * ends. It is a decoration on the concealed sentinel line - no buffer text, so
   * it neither shows as characters nor gets re-captured.
   */
  private renderRestoreBoundary(terminal: MachineTerminal): void {
    if (this.isEnding) return;
    const marker = terminal.registerMarker(0);
    if (!marker) {
      return;
    }
    const decoration = terminal.registerDecoration({ marker, x: 0, width: terminal.cols });
    decoration?.onRender((element) => {
      // `display` on the decoration element belongs to xterm: it hides the
      // element with it once the line scrolls out of view (and in the alt
      // buffer) and fires this callback right after. The layout therefore
      // lives on an inner element, created once.
      // xterm recomputes the width in cells on a resize; the divider spans the pane.
      element.style.width = "100%";
      if (element.dataset["restoreBoundary"]) {
        return;
      }
      element.dataset["restoreBoundary"] = "1";
      element.style.pointerEvents = "none";
      const centered = document.createElement("div");
      centered.style.display = "flex";
      centered.style.flexDirection = "column";
      centered.style.justifyContent = "center";
      centered.style.height = "100%";
      const line = document.createElement("div");
      line.style.height = "1px";
      line.style.background = "currentColor";
      line.style.opacity = "0.25";
      centered.appendChild(line);
      element.appendChild(centered);
    });
  }

  /** Register the pty handler that `start()` held back for a restored session. */
  private startDeferredPty(): void {
    if (!this.ptyHandler || this.isEnding) {
      return;
    }
    this.disposables.push(this.renderer.register(this.ptyHandler));
  }

  /**
   * The session's process tree, queried fresh on every call - it is a live
   * view of what the shell is running now, never cached or reported as a fact.
   */
  getProcessTree(): Promise<ProcessTreeSnapshot> {
    const terminalId = this.terminalId;
    if (!terminalId) {
      return Promise.reject(new Error("Session has no terminal id yet."));
    }
    return TauriPty.getProcessTreeByTerminalId(terminalId);
  }

  /** Ends a process running under the session's shell, with everything it started. */
  terminateProcess(processId: number): Promise<void> {
    const terminalId = this.terminalId;
    if (!terminalId) {
      return Promise.reject(new Error("Session has no terminal id yet."));
    }
    return TauriPty.terminateProcess(terminalId, processId);
  }

  /** Ends what runs in the foreground of the session; the shell and its background jobs stay. */
  terminateForegroundJob(): Promise<void> {
    const terminalId = this.terminalId;
    if (!terminalId) {
      return Promise.reject(new Error("Session has no terminal id yet."));
    }
    return TauriPty.terminateForegroundJob(terminalId);
  }

  /** The marker menu for the first command scrolled out of view; empty when there is none. */
  buildCommandOutOfViewMenu(): ContextMenuItem[] {
    const commandOutOfView = this.model.commands.find(
      (command) => command.isFirstCommandOutOfViewport,
    );
    if (!commandOutOfView?.command) {
      return [];
    }

    return buildCommandMenuItems({
      clipboard: this.clipboard,
      commandText: commandOutOfView.command,
      ...this.commandBlockResolver.menuActions(
        () =>
          this.promptMarkerRegistry?.markers.find(
            ({ commandId }) => commandId === commandOutOfView.id,
          )?.marker.line ??
          this.commandBlockResolver.findMarkerLineByCommandId(commandOutOfView.id),
      ),
      onFilterBlock: (range) => this.model.report({ type: "filterBlockRequested", range }),
    });
  }

  // ---- internals -------------------------------------------------------

  private setRuntime(runtime: SessionRuntime): void {
    if (this.runtime$$.closed) return;
    if (isNewTakeover(this.runtime, runtime)) this.canReadAlong$$.next(true);
    this.runtime$$.next(runtime);
  }

  /**
   * A profile with the integration on is expected to handshake soon after
   * the shell starts. When nothing arrives, the session says so instead of
   * looking like a plain terminal that just happens to record nothing.
   */
  private watchForHandshake(profile: ShellProfile): void {
    this.stopWatchingForHandshake();
    if (!profile.enable_shell_integration) return;
    this.handshakeTimeout = setTimeout(() => {
      this.handshakeTimeout = undefined;
      if (this.model.sessionCapabilities !== undefined) return;
      this.hostFacts.next({ type: "integrationMissing", shellType: profile.shell_type });
    }, HANDSHAKE_TIMEOUT_MS);
  }

  private stopWatchingForHandshake(): void {
    if (!this.handshakeTimeout) return;
    clearTimeout(this.handshakeTimeout);
    this.handshakeTimeout = undefined;
  }

  private onStartFailed(error: unknown, mode: PtyOpenMode): void {
    if (isHostError(error, "shellAlreadyRuns")) {
      // Nothing is wrong: the shell is there, it only has to be shown. The
      // session stays starting until it is.
      this.hostFacts.next({ type: "shellAlreadyRuns" });
      return;
    }
    if (mode === "attach" && isHostError(error, "sessionNotFound")) {
      // The shell ended between being found and being attached to.
      this.hostFacts.next({ type: "shellGone" });
      return;
    }
    if (mode === "attach" && isHostError(error, "notConnected", "connectionLost")) {
      // The connection broke before the shell was shown: as when it breaks
      // after, the shell may run on there. Trying again here could not
      // connect; whoever owns the pane waits for the machine.
      const exit = { kind: "connectionLost" } as const;
      this.setRuntime({ status: "exited", exit });
      this.hostFacts.next({ type: "exited", exit });
      return;
    }
    this.fail(error);
  }

  private canRetry(): boolean {
    const { status, exit } = this.runtime;
    return status === "failed" || (status === "exited" && exit?.kind !== "exited");
  }

  private fail(error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error);
    this.setRuntime({ status: "failed", reason });
    ErrorReporter.reportException({
      error,
      handled: true,
      source: "SessionHost",
      context: { operation: "start", terminalId: this._terminalId },
    });
  }

  private onFocusChanged(focused: boolean): void {
    this.machine.setFocus(focused);
    if (focused) {
      this.model.clearUnreadNotification();
    }
    this.hostFacts.next({ type: "focusChanged", focused });
  }

  private resizeSoon(): void {
    if (this.display !== "attached") return;
    setTimeout(() => this.resizeHandler?.resize(), RESIZE_AFTER_LAYOUT_CHANGE_MS);
  }

  /**
   * Scrolls back to the prompt when the user types while scrolled up. xterm
   * does this on its own for keys it handles (`scrollOnUserInput`); this is
   * the equivalent for input paths that bypass xterm's key handling, such as
   * autocomplete inserts, composer submits and line-editor actions.
   */
  private scrollToBottomOnUserInput(): void {
    if (this.configService.config.scrollbar?.scroll_on_user_input ?? true) {
      this.renderer.terminal.scrollToBottom();
    }
  }
}

function createSessionToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether `runtime` is a takeover that `previous` was not: the shell was
 * not taken over before, or by another one.
 */
function isNewTakeover(previous: SessionRuntime, runtime: SessionRuntime): boolean {
  if (runtime.status !== "takenOver") return false;
  return previous.status !== "takenOver" || !isSameCogno(previous.takenBy, runtime.takenBy);
}
