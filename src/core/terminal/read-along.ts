import { isHostError, PtyChunkContract, TerminalSizeContract } from "@cogno/platform";
import { IDisposable } from "@cogno/shared/support";
import { CoalescedAcks } from "./coalesced-acks";
import { HIDDEN_UNPARSED_BUDGET_BYTES } from "./handlers/pty.handler";
import type { MachineTerminal } from "./machine-terminal";
import { IPty, RACED_AN_END } from "./pty";
import { IRenderer } from "./renderer";
import { TerminalMachineOptions } from "./terminal-machine.options";

/** Written only for its callback, which runs between two chunks. */
const NO_OUTPUT = new Uint8Array();

/** What the view that reads along hears. */
export type ReadAlongListener = {
  /** Reading along failed for another reason than the end of the session. */
  readonly onFailed: (error: unknown) => void;
  /** Whoever shows the shell ended reading along: it does not start again. */
  readonly onStopped: () => void;
};

/**
 * Shows a shell that another Cogno shows, as that one shows it: in its size,
 * which may be larger or smaller than the pane, with nothing typed or sized
 * from here. A terminal of its own, apart from the session's: nothing it
 * shows reaches the session's model, its command log or its notifications.
 * One that fell behind reads along again, from what the host kept.
 */
export class ReadAlong implements IDisposable {
  private _disposed = false;
  /** Counts the starts; output of a replaced one counts for nothing. */
  private _starts = 0;
  /** The start whose stream wrote first: the screen was cleared for it. */
  private _clearedFor = 0;
  private _unparsedBytes = 0;
  private readonly _acks: CoalescedAcks;
  private readonly _ended: IDisposable;
  private readonly _stopped: IDisposable;

  constructor(
    private readonly _pty: IPty,
    private readonly _renderer: IRenderer,
    private readonly _listener: ReadAlongListener,
    private readonly _isWindowHidden: () => boolean = () => document.visibilityState === "hidden",
  ) {
    this._acks = new CoalescedAcks((seq) => this._pty.ackReadAlong(seq));
    this._ended = this._pty.onReadAlongEnded(() => this.restart());
    this._stopped = this._pty.onReadAlongStopped(() => {
      if (!this._disposed) this._listener.onStopped();
    });
  }

  private get terminal(): MachineTerminal {
    return this._renderer.terminal;
  }

  /** Opens the terminal in `container` and starts reading along. */
  open(container: HTMLDivElement, enableLigatures: boolean): void {
    this.terminal.options.disableStdin = true;
    this._renderer.open(container, enableLigatures);
    this._renderer.setVisible(true);
    this.start();
  }

  /** Font and theme as the session's terminal has them. */
  setOptions(options: TerminalMachineOptions): void {
    this._renderer.setOptions(options);
  }

  /**
   * Reads along again, once what the ended stream wrote is parsed: `reset`
   * clears the screen, not what still waits to be written.
   */
  private restart(): void {
    if (this._disposed) return;
    const start = ++this._starts;
    this.terminal.write(NO_OUTPUT, () => {
      if (start === this._starts) this.start();
    });
  }

  private start(): void {
    if (this._disposed) return;
    const start = ++this._starts;
    // A new stream counts its chunks from 0, and plays back what was kept.
    this._acks.restart();
    this._unparsedBytes = 0;
    this._pty
      .readAlong((chunk) => this.onChunk(chunk, start))
      .catch((error: unknown) => {
        if (start !== this._starts || this._disposed) return;
        // Stopped while it fell behind: it hears so when it comes again.
        if (isHostError(error, "readAlongStopped")) {
          this._listener.onStopped();
          return;
        }
        // The session ended or came back meanwhile, or the connection ended:
        // the pane hears that itself, or the next end starts it again.
        if (isHostError(error, ...RACED_AN_END)) return;
        this._listener.onFailed(error);
      });
  }

  private onChunk(chunk: PtyChunkContract, start: number): void {
    if (this._disposed || start !== this._starts) return;
    // Cleared only once the new stream writes: a start that fails leaves
    // what was shown, not an empty screen.
    if (this._clearedFor !== start) {
      this._clearedFor = start;
      this.terminal.reset();
    }
    const size = chunk.replayed?.size ?? chunk.resized;
    if (size) this.takeSize(size, start);
    const bytes = chunk.data.byteLength;
    this._unparsedBytes += bytes;
    this.terminal.write(chunk.data, () => {
      if (start !== this._starts) return;
      this._unparsedBytes -= bytes;
      this._acks.parsed(chunk.seq);
    });
    // A hidden window parses slowly: what it buffers it acknowledges at once,
    // so it does not fall behind for that alone.
    if (this._isWindowHidden() && this._unparsedBytes <= HIDDEN_UNPARSED_BUDGET_BYTES) {
      this._acks.parsed(chunk.seq);
    }
  }

  /** The other Cogno's size, once everything before it is parsed. */
  private takeSize({ cols, rows }: TerminalSizeContract, start: number): void {
    this.terminal.write(NO_OUTPUT, () => {
      if (start !== this._starts || this._disposed) return;
      if (this.terminal.cols !== cols || this.terminal.rows !== rows) {
        this.terminal.resize(cols, rows);
      }
    });
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._acks.stop();
    this._ended.dispose();
    this._stopped.dispose();
    this._pty.stopReadingAlong();
    this._renderer.dispose();
  }
}
