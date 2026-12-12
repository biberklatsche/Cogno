import { Injectable } from "@angular/core";
import { SERIALIZE_TO_IPC_FN, transformCallback } from "@tauri-apps/api/core";
import { invokeHost } from "./host-error";
import {
  PtyShellProfileContract,
  SessionInfoContract,
  SessionPlacementContract,
  TerminalSizeContract,
} from "./session-contracts";
import { listenInThisWindow } from "./window-events";

type PtySpawnOptionsContract = {
  terminalId: string;
  size: TerminalSizeContract;
  profile: PtyShellProfileContract;
  /** The version of the shell integration the shell sources. */
  integrationVersion: string;
};

/** What a start did. */
type PtySpawnedContract = { shellProcessId: number | null };

/** The events of one terminal, as `<name>:<terminal id>` (`hosts/webview.rs`). */
const PTY_EXIT_EVENT = "pty-exit";
const PTY_SESSION_STATE_EVENT = "pty-session-state";
const PTY_WATCH_ENDED_EVENT = "pty-watch-ended";

function terminalEvent(name: string, terminalId: string): string {
  return `${name}:${terminalId}`;
}

/**
 * Opens the channel a shell's output comes through, then the shell (`open`
 * starts or attaches it). The channel exists before the host sends, so no
 * output is lost between the call and the listener.
 */
function openOutput<T>(
  output: PtyOutputListenerContract,
  open: (onData: PtyDataChannel) => Promise<T>,
): PtyOpenHandleContract<T> {
  const channel = new PtyDataChannel();
  channel.onmessage = (chunk) => output.onChunk(chunk);
  channel.onGap = (fromSeq, toSeq) => output.onChunksLost(fromSeq, toSeq);
  return { ready: open(channel), channel: channel.id, closeOutput: () => channel.close() };
}

/** A shell that already runs, and where. */
type PtyAttachOptionsContract = {
  terminalId: string;
  host?: string;
};

/** One chunk of raw PTY output. `seq` numbers the chunks of a spawn from 0 up. */
export type PtyChunkContract = {
  seq: number;
  data: Uint8Array;
  /** Set for output of earlier that is played back to a shell shown anew. */
  replayed?: PtyReplayedContract;
  /**
   * Set, without output, where a shell that is read along got this size:
   * what comes behind it is for that size.
   */
  resized?: TerminalSizeContract;
};

/** What a chunk that is played back says of itself. */
export type PtyReplayedContract = {
  /** The size the terminal had when it was written. */
  size: TerminalSizeContract;
  /** What comes behind it is written now. */
  last: boolean;
};

/** Why a terminal ended. */
export type TerminalExitContract =
  | { kind: "exited"; code: number }
  /** Another Cogno ended it. */
  | { kind: "killedByAnotherClient" }
  /** Reading or writing the PTY failed. */
  | { kind: "ptyFailed" }
  /** The connection to its host broke; the shell may run on there. */
  | { kind: "connectionLost" }
  /** The user hung up on its host; the shell runs on there. */
  | { kind: "hungUp" };

export type PtyExitEventContract = { reason: TerminalExitContract };

/** Who shows a shell, as one window sees it. */
type SessionShownContract =
  /** This window. */
  | { kind: "you" }
  /**
   * Another Cogno, or another window: `by` is what its machine is called,
   * when it said; `owner` whether the shell belongs to that side.
   */
  | { kind: "other"; by: string | null; owner: boolean }
  /** Nobody; `yours`: it was taken from this window, which may show it again. */
  | { kind: "nobody"; yours: boolean };

/**
 * How a shell stands for this window, whole. The host says it after every
 * change; a higher `version` is a later state, also across a host's restarts.
 */
export type SessionStateContract = {
  version: number;
  shown: SessionShownContract;
  /** Who reads along, by what their machines are called; only while shown here. */
  readers: (string | null)[];
  /** Whoever shows it stopped this window from reading along. */
  stopped: boolean;
  /** Set once the shell ended. */
  ended: TerminalExitContract | null;
};

export interface PtyOutputListenerContract {
  /** Chunks arrive strictly in sequence order. */
  onChunk(chunk: PtyChunkContract): void;
  /** Chunks `fromSeq` up to (excluding) `toSeq` were lost in transit and skipped. */
  onChunksLost(fromSeq: number, toSeq: number): void;
}

export interface PtyOpenHandleContract<T> {
  /**
   * Resolves once the shell runs (or, for an attach, once it is shown here),
   * rejects with a `HostError` when it could not be spawned or is not there
   * to attach to.
   */
  readonly ready: Promise<T>;
  /**
   * The channel the output comes through. An ack names it: one of an earlier
   * open of the same terminal counts for nothing.
   */
  readonly channel: number;
  /**
   * Stops output delivery for good. Safe to call before `ready` settles;
   * the backend session (if it comes into existence) still has to be killed.
   */
  closeOutput(): void;
}

/** The state a process is in (`ProcessStatus` in `cogno-host`). */
export type ProcessStatusContract =
  | "Running"
  | "Sleeping"
  | "Idle"
  | "Stopped"
  | "Zombie"
  | "Dead"
  | "Other";

/** What the process-info panel shows about one process. */
export type ProcessDetails = {
  processId: number;
  parentProcessId: number | null;
  name: string;
  currentWorkingDirectory: string | null;
  status: ProcessStatusContract;
  runTimeSeconds: number;
  memoryBytes: number;
};

export type ProcessTreeSnapshot = {
  rootProcessId: number;
  rootProcess: ProcessDetails;
  descendants: ProcessDetails[];
};

/**
 * How long a missing sequence number may hold back later chunks. Tauri
 * delivers chunks below 1 KiB by direct eval and larger ones through an
 * async fetch, so short reorderings are normal; a chunk still missing after
 * this long was lost in transit and is skipped, so the terminal loses that
 * chunk instead of freezing for good.
 */
export const PTY_CHUNK_GAP_TIMEOUT_MS = 3000;

/**
 * In front of every chunk (`hosts/webview.rs`): its sequence number (u32
 * little endian) and what it is (one byte). One that is played back goes on
 * with its size: columns and rows (u16 little endian).
 */
const CHUNK_HEADER_LEN = 5;
const REPLAYED_HEADER_LEN = 9;
const CHUNK_LIVE = 0;
const CHUNK_REPLAYED_LAST = 2;
const CHUNK_RESIZED = 3;

/** The chunk in `buffer`; none when it is cut short. */
function readChunk(buffer: ArrayBuffer): PtyChunkContract | undefined {
  if (buffer.byteLength < CHUNK_HEADER_LEN) return undefined;
  const header = new DataView(buffer);
  const seq = header.getUint32(0, true);
  const kind = header.getUint8(4);
  if (kind === CHUNK_LIVE) return { seq, data: new Uint8Array(buffer, CHUNK_HEADER_LEN) };
  if (buffer.byteLength < REPLAYED_HEADER_LEN) return undefined;
  const size = { cols: header.getUint16(5, true), rows: header.getUint16(7, true) };
  if (kind === CHUNK_RESIZED) return { seq, data: new Uint8Array(0), resized: size };
  return {
    seq,
    data: new Uint8Array(buffer, REPLAYED_HEADER_LEN),
    replayed: {
      size,
      last: kind === CHUNK_REPLAYED_LAST,
    },
  };
}

type ChannelMessage = { message: ArrayBuffer; index: number } | { end: true; index: number };

/**
 * Forward distance from `nextSeq` to `seq` in u32 sequence-number space,
 * wrapping at 2^32 the same way the Rust reader's `seq.wrapping_add(1)`
 * does. A distance at or past half the range means `seq` is actually behind
 * `nextSeq` (already consumed or skipped), not merely far in the future -
 * the standard trick for comparing wrapping counters (e.g. RFC 1982).
 * Plain numeric comparison breaks the instant `nextSeq` wraps past
 * `0xffffffff` while a fresh chunk's `seq` starts back at 0.
 */
function seqDistance(seq: number, nextSeq: number): number {
  return (seq - nextSeq) >>> 0;
}

const U32_HALF_RANGE = 0x8000_0000;

type TauriInternals = { unregisterCallback(id: number): void } | undefined;

/**
 * Receiving end of the `pty_spawn` data channel (`tauri::ipc::Channel` on
 * the Rust side). Serializes like `Channel` from `@tauri-apps/api/core`, but
 * restores order from the sequence number the reader thread prefixes to each
 * chunk and tolerates lost chunks (see `PTY_CHUNK_GAP_TIMEOUT_MS`), which the
 * stock class does not: one lost message would stall it forever.
 */
export class PtyDataChannel {
  readonly id: number;
  private _nextSeq = 0;
  private _pending = new Map<number, PtyChunkContract>();
  private _gapTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  private _closed = false;

  onmessage: (chunk: PtyChunkContract) => void = () => {};
  /** Chunks `fromSeq` up to (excluding) `toSeq` were given up as lost. */
  onGap: (fromSeq: number, toSeq: number) => void = () => {};

  constructor() {
    this.id = transformCallback((message: ChannelMessage) => this.receive(message));
  }

  /** Stops delivering and releases the callback registration. */
  close(): void {
    if (this._closed) return;
    this._closed = true;
    this.clearGapTimer();
    this._pending.clear();
    (
      window as unknown as { __TAURI_INTERNALS__: TauriInternals }
    ).__TAURI_INTERNALS__?.unregisterCallback(this.id);
  }

  private receive(message: ChannelMessage): void {
    if (this._closed) return;
    if ("end" in message) {
      // The Rust side dropped the channel; nothing more will arrive.
      this.close();
      return;
    }
    const chunk = readChunk(message.message);
    if (!chunk) return;
    const { seq } = chunk;
    // Late arrival of a chunk already given up. Wraparound-aware: near
    // 0xffffffff -> 0, `seq` can be numerically *smaller* than `_nextSeq`
    // while still being the next one due, so this can't be a plain `<`.
    if (seqDistance(seq, this._nextSeq) >= U32_HALF_RANGE) return;
    this._pending.set(seq, chunk);
    this.drain();
  }

  private drain(): void {
    while (!this._closed) {
      const chunk = this._pending.get(this._nextSeq);
      if (!chunk) break;
      this._pending.delete(this._nextSeq);
      this._nextSeq = (this._nextSeq + 1) >>> 0; // wraps, matching the backend
      this.onmessage(chunk);
    }
    if (this._pending.size === 0) {
      this.clearGapTimer();
    } else if (!this._gapTimer) {
      this._gapTimer = setTimeout(() => {
        this._gapTimer = undefined;
        this.skipGap();
      }, PTY_CHUNK_GAP_TIMEOUT_MS);
    }
  }

  private skipGap(): void {
    if (this._closed || this._pending.size === 0) return;
    // The pending entry closest ahead of `_nextSeq` in wraparound order, not
    // necessarily the numerically smallest key once seq numbers have wrapped.
    let oldestPending: number | undefined;
    let oldestDistance = Infinity;
    for (const seq of this._pending.keys()) {
      const distance = seqDistance(seq, this._nextSeq);
      if (distance < oldestDistance) {
        oldestDistance = distance;
        oldestPending = seq;
      }
    }
    if (oldestPending === undefined) return; // unreachable: the size check above guarantees a key
    const fromSeq = this._nextSeq;
    this._nextSeq = oldestPending;
    this.onGap(fromSeq, oldestPending);
    this.drain();
  }

  private clearGapTimer(): void {
    if (this._gapTimer === undefined) return;
    clearTimeout(this._gapTimer);
    this._gapTimer = undefined;
  }

  [SERIALIZE_TO_IPC_FN](): string {
    return `__CHANNEL__:${this.id}`;
  }

  toJSON(): string {
    return this[SERIALIZE_TO_IPC_FN]();
  }
}

/**
 * Transport to the hosts' shells over Tauri commands: `pty_spawn` and
 * `pty_attach` with a `PtyDataChannel` for output, `pty_ack` for flow
 * control, plus the usual write/resize/kill. Output is pushed through the
 * listener handed to `spawn` or `attach` (wired before the shell starts, so
 * no byte is lost) and subject to flow control: the host stops reading once
 * too much output is unacknowledged, so the consumer must `ack` chunks as it
 * processes them. Every failure is a `HostError`.
 */
@Injectable({ providedIn: "root" })
export class PtyTransport {
  /** Rejects with `shellAlreadyRuns` when a shell runs under the id already. */
  spawn(
    options: PtySpawnOptionsContract,
    output: PtyOutputListenerContract,
  ): PtyOpenHandleContract<PtySpawnedContract> {
    return openOutput(output, (onData) =>
      invokeHost<PtySpawnedContract>("pty_spawn", {
        options: {
          terminal_id: options.terminalId,
          size: options.size,
          profile: options.profile,
          integration_version: options.integrationVersion,
        },
        onData,
      }),
    );
  }

  /**
   * Shows a shell that already runs. What its host kept of the output comes
   * first, then what the shell writes; whoever showed it before is told that
   * it was taken over. Rejects with `sessionNotFound` when it does not run.
   */
  attach(
    options: PtyAttachOptionsContract,
    output: PtyOutputListenerContract,
  ): PtyOpenHandleContract<SessionInfoContract> {
    return openOutput(output, (onData) =>
      invokeHost<SessionInfoContract>("pty_attach", {
        terminalId: options.terminalId,
        host: options.host ?? null,
        onData,
      }),
    );
  }

  /**
   * Reads along a shell that another Cogno shows: what its host kept of the
   * output comes first, then what the shell writes, and its size whenever
   * that changes. Nothing is typed or sized through it.
   */
  watch(
    options: PtyAttachOptionsContract,
    output: PtyOutputListenerContract,
  ): PtyOpenHandleContract<SessionInfoContract> {
    return openOutput(output, (onData) =>
      invokeHost<SessionInfoContract>("pty_watch", {
        terminalId: options.terminalId,
        host: options.host ?? null,
        onData,
      }),
    );
  }

  /**
   * This window reads the shell along no more: it fell behind, or whoever
   * shows the shell stopped that (the session state says which). When the
   * connection ends, it hears the exit instead.
   */
  onWatchEnded(terminalId: string, listener: () => void): Promise<() => void> {
    return listenInThisWindow<void>(terminalEvent(PTY_WATCH_ENDED_EVENT, terminalId), () =>
      listener(),
    );
  }

  /**
   * This window reads the shell along no more; the host is told, also when
   * nothing is read along now, as after falling behind. Asked for only once
   * the watch before was answered.
   */
  unwatch(options: PtyAttachOptionsContract): Promise<void> {
    return invokeHost("pty_unwatch", {
      terminalId: options.terminalId,
      host: options.host ?? null,
    });
  }

  /** Ends everybody reading along the shell this window shows. */
  stopReadAlong(terminalId: string): Promise<void> {
    return invokeHost("pty_stop_read_along", { terminalId });
  }

  /**
   * How the shell stands for this window, each time that changes, while the
   * window follows it: from spawning, attaching or watching it on, or from
   * `follow`. The states come in order; one may overtake the answer of the
   * request that changed it.
   */
  onSessionState(
    terminalId: string,
    listener: (state: SessionStateContract) => void,
  ): Promise<() => void> {
    return listenInThisWindow<SessionStateContract>(
      terminalEvent(PTY_SESSION_STATE_EVENT, terminalId),
      listener,
    );
  }

  /**
   * This window follows the shell on `host` (this machine when none is
   * named) without showing it: how it stands now, and from now on on
   * `onSessionState`. Rejects with `sessionNotFound` once it ended.
   */
  follow(options: PtyAttachOptionsContract): Promise<SessionStateContract> {
    return invokeHost<SessionStateContract>("pty_follow", {
      terminalId: options.terminalId,
      host: options.host ?? null,
    });
  }

  /**
   * Says where a shell on `host` (this machine when none is named) sits in
   * this Cogno, which it belongs to, for another Cogno to find it by.
   */
  place(terminalId: string, placement: SessionPlacementContract, host?: string): Promise<void> {
    return invokeHost("pty_place", { host: host ?? null, terminalId, placement });
  }

  /** The chunks up to `seq` of the output through `channel` are taken in. */
  ack(terminalId: string, channel: number, seq: number): Promise<void> {
    return invokeHost("pty_ack", { terminalId, channel, seq });
  }

  /**
   * What was played back is taken in, and the pane has `size` (none while
   * it is not shown): the host sizes the shell, asks the program in front to
   * draw again, and sends what the agent's hooks said meanwhile.
   */
  replayed(terminalId: string, size?: TerminalSizeContract): Promise<void> {
    return invokeHost("pty_replayed", { terminalId, size: size ?? null });
  }

  /**
   * The pane of a shell on `host` (this machine when none is named) is gone
   * for good. What becomes of the shell that host decides: it ends where it
   * belongs to this window or machine, and is let go where it was borrowed.
   */
  paneClosed(terminalId: string, host?: string): Promise<void> {
    return invokeHost("pty_pane_closed", { host: host ?? null, terminalId });
  }

  resize(terminalId: string, size: TerminalSizeContract): Promise<void> {
    return invokeHost("pty_resize", { terminalId, size });
  }

  onExit(terminalId: string, listener: (event: PtyExitEventContract) => void): Promise<() => void> {
    return listenInThisWindow<PtyExitEventContract>(
      terminalEvent(PTY_EXIT_EVENT, terminalId),
      listener,
    );
  }

  write(terminalId: string, data: string): Promise<void> {
    return invokeHost("pty_write", { terminalId, data });
  }

  /** Rejects with `lineEditorUnavailable` for a shell that takes no actions. */
  executeLineEditorAction(terminalId: string, action: string, payload?: object): Promise<void> {
    return invokeHost("pty_execute_line_editor_action", {
      terminalId,
      action,
      payloadJson: payload ? JSON.stringify(payload) : null,
    });
  }
}

/** Process inspection of PTY sessions (not part of the transport port). */
export const TauriPty = {
  getProcessTreeByTerminalId(terminalId: string) {
    return invokeHost<ProcessTreeSnapshot>("pty_get_process_tree_by_terminal_id", {
      terminalId,
    });
  },
  /**
   * Ends a process under the terminal's shell and everything it started;
   * rejects with `notInTerminalTree` for the shell itself and for a process
   * outside that tree.
   */
  terminateProcess(terminalId: string, processId: number) {
    return invokeHost<void>("pty_terminate_process", { terminalId, processId });
  },
  /**
   * Ends what runs in the foreground of the terminal; the shell and its
   * background jobs stay. On Windows everything under the shell ends.
   */
  terminateForegroundJob(terminalId: string) {
    return invokeHost<void>("pty_terminate_foreground_job", { terminalId });
  },
};
