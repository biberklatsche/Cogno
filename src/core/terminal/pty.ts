import {
  HostErrorCode,
  isHostError,
  isSameCogno,
  OtherCognoContract,
  PtyChunkContract,
  PtyExitEventContract,
  PtyOpenHandleContract,
  PtyOutputListenerContract,
  PtyShellProfileContract,
  PtyTransport,
  SessionInfoContract,
  SessionStateContract,
} from "@cogno/platform";
import { IDisposable } from "@cogno/shared/support";
import { Observable, Subject } from "rxjs";
import {
  isValidTerminalDimensions,
  TerminalDimensions,
  TerminalMachineFault,
} from "./terminal-machine.events";

type PtyChunkListener = (chunk: PtyChunkContract) => void;
type PtyExitListener = (exit: PtyExitEventContract) => void;

/** Where the shell runs and how it is started. */
export type PtyOptions = {
  /**
   * The connected host on another machine the shell runs on; left out for
   * this one. A shell there is only ever attached to, never started.
   */
  readonly host?: string;
  /** The version of the shell integration a shell started here sources. */
  readonly integrationVersion: string;
};

export interface IPty extends IDisposable {
  /** Things the machine could not do; the host decides who is told. */
  readonly faults$: Observable<TerminalMachineFault>;
  /** Whether the shell is shown here: started or attached, not taken over and not ended. */
  readonly isLive: boolean;

  /**
   * Gives the shell up without ending it: another session of this terminal
   * takes it on. `dispose` ends the terminal for good, and the shell with it.
   */
  release(): void;

  /**
   * Spawns the shell. `onData` receives raw output chunks in order, from the
   * first byte on (the listener is wired before the shell starts).
   */
  spawn(
    terminalId: string,
    shellProfile: PtyShellProfileContract,
    dimensions: TerminalDimensions,
    onData: PtyChunkListener,
  ): Promise<void>;
  /**
   * Shows a shell that already runs under `terminalId` instead of starting
   * one. `onData` first receives what its host kept of the output.
   */
  attach(terminalId: string, onData: PtyChunkListener): Promise<void>;
  /**
   * The shell under `terminalId` runs but is shown elsewhere (`by`), and is
   * not opened here: the PTY stands as after a takeover. It follows the
   * shell: hears how it stands now and whenever that changes, so also that
   * it was handed back or ended before. A shell of this machine ends with
   * its terminal.
   */
  watchShownElsewhere(terminalId: string, by?: OtherCognoContract): Promise<void>;
  /**
   * Another Cogno took the shell over: it runs on, but not here any more.
   * A listener that subscribes afterwards is told at once.
   */
  onTakenOver(listener: (by?: OtherCognoContract) => void): IDisposable;
  /**
   * The Cogno that took the shell over let it go: it can be shown here
   * again. A listener that subscribes afterwards is told at once.
   */
  onHandedBack(listener: () => void): IDisposable;
  /**
   * While another Cogno shows the shell: reads it along. `onData` first gets
   * what its host kept, in the sizes it was written for, then what comes,
   * and a chunk with `resized` whenever the size changes there. Nothing is
   * typed or sized through it; in place of what was read along before.
   * Resolves without reading along when reading along ended meanwhile.
   */
  readAlong(onData: PtyChunkListener): Promise<void>;
  /** The chunks read along up to and including `seq` are parsed. */
  ackReadAlong(seq: number): void;
  /**
   * Reading along ended without being asked to: it fell behind. It may be
   * started again. When the connection ends, `onExit` says so instead.
   */
  onReadAlongEnded(listener: () => void): IDisposable;
  /**
   * Whoever shows the shell ended reading along here. It does not start
   * again by itself.
   */
  onReadAlongStopped(listener: () => void): IDisposable;
  /**
   * Reads the shell along no more; the host is told, also when nothing is
   * read along now: one that fell behind still counts as reading along there.
   * Nothing to do when the host ended reading along itself.
   */
  stopReadingAlong(): void;
  /**
   * Who reads along the shell this terminal shows; none while it shows
   * nothing. A listener that subscribes is told at once.
   */
  onReaders(listener: (readers: readonly OtherCognoContract[]) => void): IDisposable;
  /** Ends everybody reading along the shell this terminal shows. */
  stopReadAlong(): void;
  resize(dimensions: TerminalDimensions): void;
  /** Flow control: the terminal has parsed every chunk up to and including `seq`. */
  ack(seq: number): void;
  /** What was played back is parsed; the pane has `size`, if it is shown. */
  replayed(size?: TerminalDimensions): void;
  write(data: string): void;
  executeLineEditorAction(action: string, payload?: object): void;
  /**
   * The shell ended. A listener that subscribes after the exit is told
   * immediately, so an exit racing the spawn is never lost.
   */
  onExit(listener: PtyExitListener): IDisposable;
}

/**
 * Where the PTY is. `opening` and `live` hold the open output; the others
 * hold none. Taken over and handed back are kept for whoever asks later.
 */
type PtyState =
  | { readonly kind: "idle" }
  | { readonly kind: "opening"; readonly terminalId: string; readonly output?: OpenOutput }
  | { readonly kind: "live"; readonly terminalId: string; readonly output: OpenOutput }
  | { readonly kind: "takenOver"; readonly terminalId: string; readonly by?: OtherCognoContract }
  | { readonly kind: "handedBack"; readonly terminalId: string; readonly by?: OtherCognoContract }
  /** `endsShell`: disposed for good, not released to another session. */
  | { readonly kind: "disposed"; readonly endsShell: boolean };

type OpenOutput = PtyOpenHandleContract<unknown>;

/**
 * Reading along `terminalId`, from asking for it until the host is told it
 * ends - or ended it itself. `output` while a watch stands.
 */
type ReadingAlong = { readonly terminalId: string; output?: OpenOutput };

/**
 * Failures a request can meet without anything being wrong: the session
 * ended or passed to another Cogno while the request was on its way.
 */
export const RACED_AN_END: readonly HostErrorCode[] = [
  "sessionNotFound",
  "attachedElsewhere",
  "connectionLost",
  "notConnected",
];

export class Pty implements IPty {
  private readonly faults$$ = new Subject<TerminalMachineFault>();
  private state: PtyState = { kind: "idle" };
  private _pendingResize?: TerminalDimensions;
  private _unlisten: (() => void) | undefined = undefined;
  private _exit: PtyExitEventContract | undefined = undefined;
  private readonly _exitListeners = new Set<PtyExitListener>();
  private readonly _takenOverListeners = new Set<(by?: OtherCognoContract) => void>();
  private readonly _handedBackListeners = new Set<() => void>();
  private readonly _readAlongEndedListeners = new Set<() => void>();
  private readonly _readAlongStoppedListeners = new Set<() => void>();
  private readonly _readersListeners = new Set<(readers: readonly OtherCognoContract[]) => void>();
  /** Who reads along what this terminal shows: only while it is live. */
  private _readers: readonly OtherCognoContract[] = [];
  /** Reading along here, while the host counts this window as reading along. */
  private _readingAlong?: ReadingAlong;
  /** The last watch or unwatch asked for: the next goes out once it is answered. */
  private _readAlongTurn: Promise<unknown> = Promise.resolve();
  /**
   * The version of the shell's state taken in last (`SessionStateContract`):
   * one no later is old news.
   */
  private _version = 0;
  /**
   * While an open waits for its answer: the latest state heard meanwhile.
   * It may be older than the open, which the answer tells; it is taken in
   * then, if it is not.
   */
  private _held?: SessionStateContract;

  constructor(
    private readonly _transport: PtyTransport,
    private readonly _options: PtyOptions,
  ) {}

  /**
   * Things that went wrong down here. The machine reports, it does not
   * handle: the session host subscribes and decides who is told.
   */
  get faults$(): Observable<TerminalMachineFault> {
    return this.faults$$.asObservable();
  }

  get isLive(): boolean {
    return this.state.kind === "live" && this._exit === undefined;
  }

  /** The terminal the PTY belongs to, while it has one. */
  private get terminalId(): string | undefined {
    return "terminalId" in this.state ? this.state.terminalId : undefined;
  }

  /** Reports a failure, unless it only raced the end of the session. */
  private reportUnlessRaced(fault: TerminalMachineFault): void {
    if (isHostError(fault.error, ...RACED_AN_END)) return;
    this.faults$$.next(fault);
  }

  spawn(
    terminalId: string,
    shellProfile: PtyShellProfileContract,
    dimensions: TerminalDimensions,
    onData: PtyChunkListener,
  ): Promise<void> {
    if (this._options.host !== undefined) {
      return Promise.reject(new Error("A shell on another machine is never started from here."));
    }
    return this.open(terminalId, onData, (output) =>
      this._transport.spawn(
        {
          terminalId,
          size: { cols: dimensions.cols, rows: dimensions.rows },
          profile: shellProfile,
          integrationVersion: this._options.integrationVersion,
        },
        output,
      ),
    );
  }

  attach(terminalId: string, onData: PtyChunkListener): Promise<void> {
    return this.open(
      terminalId,
      onData,
      (output) => this._transport.attach({ terminalId, host: this._options.host }, output),
      (session) => (session as SessionInfoContract).version,
    );
  }

  /**
   * Starts or attaches (`start`), with everything around it that both need:
   * the listeners that must exist before the first byte, and the cleanup of
   * a session that is no longer wanted when it comes into being.
   */
  private async open(
    terminalId: string,
    onData: PtyChunkListener,
    start: (output: PtyOutputListenerContract) => OpenOutput,
    versionOf: (answer: unknown) => number = () => 0,
  ): Promise<void> {
    if (this.state.kind === "disposed") throw new Error("The PTY is disposed.");
    this.closeOutput();
    // What it shows itself, it reads along no more.
    this.stopReadingAlong();
    this.state = { kind: "opening", terminalId };
    this._pendingResize = undefined;
    this._exit = undefined;
    this._held = undefined;
    this._unlisten?.();
    this._unlisten = undefined;
    // Listen before the shell exists: a shell that dies at once emits its
    // exit before the call even returns, and a takeover can cross an attach.
    const unlisten = await this.listen(terminalId);
    if (!this.isOpening(terminalId)) {
      unlisten();
      throw new Error("The PTY was closed while it opened.");
    }
    this._unlisten = unlisten;
    const output = start({
      onChunk: onData,
      onChunksLost: (fromSeq, toSeq) => this.reportLostChunks(terminalId, fromSeq, toSeq),
    });
    this.state = { kind: "opening", terminalId, output };
    let answer: unknown;
    try {
      answer = await output.ready;
    } catch (error) {
      // A rejected open must not leave the channel's callback registration
      // behind: closing the output releases it (see PtyDataChannel.close).
      output.closeOutput();
      if (this.isOpening(terminalId, output)) {
        this.state = { kind: "idle" };
        this._held = undefined;
      }
      throw error;
    }
    if (!this.isOpening(terminalId, output)) {
      // Disposed, opened anew or ended while the host was still at it.
      output.closeOutput();
      if (this.disposedForGood()) this.letGo(terminalId);
      return;
    }
    this.state = { kind: "live", terminalId, output };
    // What was said before the host took the open is older than it.
    this._version = Math.max(this._version, versionOf(answer));
    const held = this._held;
    this._held = undefined;
    if (held) this.takeIn(terminalId, held);
    this.flushPendingResize();
  }

  async watchShownElsewhere(terminalId: string, by?: OtherCognoContract): Promise<void> {
    if (this.state.kind !== "idle") return;
    this.state = { kind: "takenOver", terminalId, by };
    const unlisten = await this.listen(terminalId);
    // Disposed or opened meanwhile: that owns the listeners now, or nobody.
    if (!this.waitsFor(terminalId) || this._unlisten !== undefined) {
      unlisten();
      return;
    }
    this._unlisten = unlisten;
    // Listening first: what changes after the answer is heard.
    let state: SessionStateContract;
    try {
      state = await this._transport.follow({ terminalId, host: this._options.host });
    } catch (error) {
      if (!this.waitsFor(terminalId)) return;
      // It ended before it could be followed.
      if (isHostError(error, "sessionNotFound")) {
        this.notifyExit({ reason: { kind: "killedByAnotherClient" } });
        return;
      }
      if (isHostError(error, ...RACED_AN_END)) return;
      throw error;
    }
    if (this.waitsFor(terminalId)) this.takeIn(terminalId, state);
  }

  /** Whether the shell of `terminalId` is shown elsewhere and waited for here. */
  private waitsFor(terminalId: string): boolean {
    const state = this.state;
    return (
      (state.kind === "takenOver" || state.kind === "handedBack") && state.terminalId === terminalId
    );
  }

  /** Hears what the host says about the shell; the result stops listening. */
  private async listen(terminalId: string): Promise<() => void> {
    const unlistens = await Promise.all([
      this._transport.onExit(terminalId, (exit) => this.notifyExit(exit)),
      this._transport.onSessionState(terminalId, (state) => this.hear(terminalId, state)),
      this._transport.onWatchEnded(terminalId, () =>
        this.notifyReadAlongClosed(terminalId, this._readAlongEndedListeners, true),
      ),
    ]);
    return () => {
      for (const stop of unlistens) stop();
    };
  }

  /**
   * A state the host said. Its end counts at once; anything else waits while
   * an open is answered, which may be later than it.
   */
  private hear(terminalId: string, state: SessionStateContract): void {
    if (this.terminalId !== terminalId) return;
    if (this.state.kind === "opening" && !state.ended) {
      if (!this._held || state.version > this._held.version) this._held = state;
      return;
    }
    this.takeIn(terminalId, state);
  }

  /**
   * Takes in how the shell stands, unless something later was taken in
   * already: each state is whole, so the latest is right, whatever came
   * before it or got lost.
   */
  private takeIn(terminalId: string, state: SessionStateContract): void {
    if (this._exit !== undefined || this.isDisposed()) return;
    if (state.version <= this._version && !state.ended) return;
    this._version = Math.max(this._version, state.version);
    if (state.ended) {
      this.notifyExit({ reason: state.ended });
      return;
    }
    this.takeInShown(terminalId, state);
    if (state.stopped) {
      this.notifyReadAlongClosed(terminalId, this._readAlongStoppedListeners, false);
    }
  }

  /** Who shows the shell now, and who reads it along where that is here. */
  private takeInShown(terminalId: string, state: SessionStateContract): void {
    const shown = state.shown;
    const current = this.state;
    if (shown.kind === "other") {
      const known = current.kind === "takenOver" && isSameCogno(current.by, shown.by);
      if (!known) this.notifyTakenOver(terminalId, shown.by);
    } else if (shown.kind === "nobody" && shown.yours) {
      this.notifyHandedBack(terminalId);
    } else if (shown.kind === "you" && current.kind === "live") {
      this.setReaders(state.readers);
    }
  }

  /** The terminal whose output is open, and that output: the host knows it, answered or not. */
  private withOutput(): { terminalId: string; output: OpenOutput } | undefined {
    const state = this.state;
    if (state.kind === "live") return state;
    if (state.kind === "opening" && state.output !== undefined) {
      return { terminalId: state.terminalId, output: state.output };
    }
    return undefined;
  }

  private isDisposed(): boolean {
    return this.state.kind === "disposed";
  }

  /** Disposed, not released: the shell goes with the terminal. */
  private disposedForGood(): boolean {
    return this.state.kind === "disposed" && this.state.endsShell;
  }

  private isOpening(terminalId: string, output?: OpenOutput): boolean {
    return (
      this.state.kind === "opening" &&
      this.state.terminalId === terminalId &&
      (output === undefined || this.state.output === output)
    );
  }

  /**
   * Acknowledges as soon as there is output to acknowledge: a host sends
   * what it kept of an attached shell before it answers, and a reader that
   * waits for acks must not wait for that answer.
   */
  ack(seq: number): void {
    const open = this.withOutput();
    if (open === undefined) return;
    const { terminalId } = open;
    this._transport
      .ack(terminalId, open.output.channel, seq)
      .catch((error) =>
        this.reportUnlessRaced({ operation: "ack", error, context: { seq, terminalId } }),
      );
  }

  async readAlong(onData: PtyChunkListener): Promise<void> {
    const state = this.state;
    if (state.kind !== "takenOver") throw new Error("Only a shell shown elsewhere is read along.");
    this._readingAlong?.output?.closeOutput();
    const { terminalId } = state;
    const reading: ReadingAlong = { terminalId };
    this._readingAlong = reading;
    await this.inTurn(async () => {
      // Ended or asked for anew while the turn came.
      if (this._readingAlong !== reading) return;
      const output = this._transport.watch(
        { terminalId, host: this._options.host },
        {
          onChunk: onData,
          onChunksLost: (fromSeq, toSeq) => this.reportLostChunks(terminalId, fromSeq, toSeq),
        },
      );
      reading.output = output;
      try {
        await output.ready;
      } catch (error) {
        output.closeOutput();
        if (reading.output === output) reading.output = undefined;
        throw error;
      }
    });
  }

  /**
   * Watches and unwatches go out one after the other, each once the one
   * before was answered: the host hears them in the order they were asked for.
   */
  private inTurn(request: () => Promise<void>): Promise<void> {
    const answered = this._readAlongTurn.then(request);
    this._readAlongTurn = answered.catch(() => undefined);
    return answered;
  }

  ackReadAlong(seq: number): void {
    const output = this._readingAlong?.output;
    if (!output || !this._readingAlong) return;
    const { terminalId } = this._readingAlong;
    this._transport
      .ack(terminalId, output.channel, seq)
      .catch((error) =>
        this.reportUnlessRaced({ operation: "ack", error, context: { seq, terminalId } }),
      );
  }

  onReadAlongEnded(listener: () => void): IDisposable {
    this._readAlongEndedListeners.add(listener);
    return { dispose: () => this._readAlongEndedListeners.delete(listener) };
  }

  onReadAlongStopped(listener: () => void): IDisposable {
    this._readAlongStoppedListeners.add(listener);
    return { dispose: () => this._readAlongStoppedListeners.delete(listener) };
  }

  stopReadingAlong(): void {
    const reading = this._readingAlong;
    if (!reading) return;
    this._readingAlong = undefined;
    reading.output?.closeOutput();
    const { terminalId } = reading;
    void this.inTurn(() =>
      this._transport
        .unwatch({ terminalId, host: this._options.host })
        .catch((error) =>
          this.reportUnlessRaced({ operation: "unwatch", error, context: { terminalId } }),
        ),
    );
  }

  onReaders(listener: (readers: readonly OtherCognoContract[]) => void): IDisposable {
    this._readersListeners.add(listener);
    listener(this._readers);
    return { dispose: () => this._readersListeners.delete(listener) };
  }

  stopReadAlong(): void {
    const state = this.state;
    if (state.kind !== "live") return;
    const { terminalId } = state;
    this._transport
      .stopReadAlong(terminalId)
      .catch((error) =>
        this.reportUnlessRaced({ operation: "stopReadAlong", error, context: { terminalId } }),
      );
  }

  /**
   * Reading along ended without being asked here: it fell behind, and the
   * host still counts it, as it reads along again at once (`ended`), or
   * whoever shows the shell stopped it, and the host counts it no more
   * (`stopped`).
   */
  private notifyReadAlongClosed(
    terminalId: string,
    listeners: ReadonlySet<() => void>,
    counted: boolean,
  ): void {
    const reading = this._readingAlong;
    if (reading?.terminalId !== terminalId || !reading.output) return;
    reading.output.closeOutput();
    reading.output = undefined;
    if (!counted) this._readingAlong = undefined;
    for (const listener of listeners) listener();
  }

  private setReaders(readers: readonly OtherCognoContract[]): void {
    if (readers.length === 0 && this._readers.length === 0) return;
    this._readers = readers;
    for (const listener of this._readersListeners) listener(readers);
  }

  private reportLostChunks(terminalId: string, fromSeq: number, toSeq: number): void {
    this.faults$$.next({
      operation: "onData",
      error: new Error(
        `PTY output chunks ${fromSeq}..${toSeq - 1} were lost in transit and skipped`,
      ),
      context: { fromSeq, toSeq, terminalId },
    });
  }

  /**
   * This terminal is done with the session. What becomes of the shell its
   * host decides: one that belongs to this window, or was opened there from
   * this machine, ends; a borrowed one runs on.
   */
  private letGo(terminalId: string): void {
    this._transport
      .paneClosed(terminalId, this._options.host)
      .catch((error) =>
        this.reportUnlessRaced({ operation: "paneClosed", error, context: { terminalId } }),
      );
  }

  resize(dimensions: TerminalDimensions) {
    if (!isValidTerminalDimensions(dimensions)) return;
    if (this.state.kind === "opening") {
      this._pendingResize = dimensions;
      return;
    }
    if (this.state.kind !== "live") return;
    this.sendResize(this.state.terminalId, dimensions, "resize");
  }

  replayed(size?: TerminalDimensions): void {
    // A replay comes only once the host attached: the shell is there, though
    // its answer may not have arrived yet.
    const state = this.state;
    if (state.kind !== "opening" && state.kind !== "live") return;
    // The size goes with it: a pending one is old.
    if (size) this._pendingResize = undefined;
    this._transport
      .replayed(state.terminalId, size && { cols: size.cols, rows: size.rows })
      .catch((error) =>
        this.reportUnlessRaced({
          operation: "replayed",
          error,
          context: { terminalId: state.terminalId },
        }),
      );
  }

  private flushPendingResize(): void {
    const pending = this._pendingResize;
    this._pendingResize = undefined;
    if (pending && this.state.kind === "live") {
      this.sendResize(this.state.terminalId, pending, "flushPendingResize");
    }
  }

  private sendResize(terminalId: string, dimensions: TerminalDimensions, operation: string): void {
    this._transport
      .resize(terminalId, { cols: dimensions.cols, rows: dimensions.rows })
      .catch((error) =>
        this.reportUnlessRaced({
          operation,
          error,
          context: { columns: dimensions.cols, rows: dimensions.rows, terminalId },
        }),
      );
  }

  /** Typed into a shell this terminal does not show (any more) goes nowhere. */
  write(data: string) {
    if (this.state.kind !== "live") return;
    const terminalId = this.state.terminalId;
    this._transport
      .write(terminalId, data)
      .catch((error) =>
        this.reportUnlessRaced({ operation: "write", error, context: { terminalId } }),
      );
  }

  executeLineEditorAction(action: string, payload?: object) {
    if (this.state.kind !== "live") return;
    const terminalId = this.state.terminalId;
    this._transport.executeLineEditorAction(terminalId, action, payload).catch((error) =>
      this.reportUnlessRaced({
        operation: "executeLineEditorAction",
        error,
        context: { action, terminalId },
      }),
    );
  }

  onExit(listener: PtyExitListener): IDisposable {
    this._exitListeners.add(listener);
    if (this._exit) listener(this._exit);
    return { dispose: () => this._exitListeners.delete(listener) };
  }

  private notifyExit(exit: PtyExitEventContract): void {
    this._exit = exit;
    // An ended shell is read along by nobody, and the host knows that.
    this._readingAlong?.output?.closeOutput();
    this._readingAlong = undefined;
    this.setReaders([]);
    for (const listener of this._exitListeners) listener(exit);
  }

  onTakenOver(listener: (by?: OtherCognoContract) => void): IDisposable {
    this._takenOverListeners.add(listener);
    if (this.state.kind === "takenOver" || this.state.kind === "handedBack") {
      listener(this.state.by);
    }
    return { dispose: () => this._takenOverListeners.delete(listener) };
  }

  onHandedBack(listener: () => void): IDisposable {
    this._handedBackListeners.add(listener);
    if (this.state.kind === "handedBack") listener();
    return { dispose: () => this._handedBackListeners.delete(listener) };
  }

  /**
   * The shell is another Cogno's now. Nothing of it is this machine's to
   * touch any more: disposing must not kill what runs on elsewhere.
   */
  private notifyTakenOver(terminalId: string, by?: OtherCognoContract): void {
    if (this.terminalId !== terminalId || this.state.kind === "disposed") return;
    this.closeOutput();
    this._pendingResize = undefined;
    this.state = { kind: "takenOver", terminalId, by };
    // Who read along there is no matter of this terminal any more.
    this.setReaders([]);
    for (const listener of this._takenOverListeners) listener(by);
  }

  private notifyHandedBack(terminalId: string): void {
    if (this.state.kind !== "takenOver" || this.state.terminalId !== terminalId) return;
    // Nothing is shown elsewhere to read along any more.
    this.stopReadingAlong();
    this.state = { kind: "handedBack", terminalId, by: this.state.by };
    for (const listener of this._handedBackListeners) listener();
  }

  private closeOutput(): void {
    if (this.state.kind === "opening" || this.state.kind === "live") {
      this.state.output?.closeOutput();
    }
  }

  dispose(): void {
    this.teardown(true);
  }

  release(): void {
    this.teardown(false);
  }

  private teardown(endsShell: boolean): void {
    if (this.isDisposed()) return;
    // While an open is still in flight there is no session to end yet; the
    // open's continuation ends it as soon as it exists. A shell of this
    // machine that another Cogno shows ends with its terminal all the same;
    // one of another machine that it took again is not this one's to let go.
    const state = this.state;
    const shown = state.kind === "live" || state.kind === "handedBack";
    const lent = state.kind === "takenOver" && this._options.host === undefined;
    if (endsShell && (shown || lent)) {
      this.letGo(state.terminalId);
    }
    this.closeOutput();
    this.stopReadingAlong();
    this.state = { kind: "disposed", endsShell };
    this._pendingResize = undefined;
    this._held = undefined;
    this._unlisten?.();
    this._unlisten = undefined;
    this._exitListeners.clear();
    this._takenOverListeners.clear();
    this._handedBackListeners.clear();
    this._readAlongEndedListeners.clear();
    this._readAlongStoppedListeners.clear();
    this._readers = [];
    this._readersListeners.clear();
  }
}
