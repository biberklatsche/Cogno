import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { SeenSessionContract, toHostError } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { BehaviorSubject, Observable } from "rxjs";
import { RemoteHostsService } from "./remote-hosts.service";

/** What is known of the shells of a connected machine. */
export type RemoteSessions =
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly sessions: readonly SeenSessionContract[] }
  | { readonly status: "failed"; readonly reason: string };

/** The least time between two readings: a title can change many times a second. */
const READ_GAP_MS = 500;
/** When a machine that could not say is asked again. */
const RETRY_MS = 5000;

/** The reading of one connected machine. */
type Reading = {
  timer?: ReturnType<typeof setTimeout>;
  asking: boolean;
  /** They changed while the machine was asked. */
  again: boolean;
  lastRead: number;
};

/**
 * The shells that run on the connected machines: read once a machine is
 * connected and whenever it says that they changed, forgotten when the
 * connection is gone. What Core knows of terminals of other machines that
 * are not open here, it knows from here.
 */
@Injectable({ providedIn: "root" })
export class RemoteTerminals {
  private readonly sessions = new BehaviorSubject<ReadonlyMap<string, RemoteSessions>>(new Map());
  private readonly readings = new Map<string, Reading>();

  /** By the machine's id; the current state first. */
  readonly sessions$: Observable<ReadonlyMap<string, RemoteSessions>> =
    this.sessions.asObservable();

  constructor(
    private readonly hosts: Hosts,
    remoteHosts: RemoteHostsService,
    destroyRef: DestroyRef,
  ) {
    void hosts
      .onSessionsChanged((host) => this.changed(host))
      .then((unlisten) => destroyRef.onDestroy(unlisten));
    remoteHosts.connections$.pipe(takeUntilDestroyed(destroyRef)).subscribe((connections) => {
      this.follow(
        [...connections].filter(([, { status }]) => status === "connected").map(([id]) => id),
      );
    });
    destroyRef.onDestroy(() => this.follow([]));
  }

  /** The connected machine the shell runs on, as far as it said. */
  hostOf(terminalId: TerminalId): string | undefined {
    return [...this.sessions.value.keys()].find((host) => this.sessionOf(host, terminalId));
  }

  /** What `host` said of the shell. */
  sessionOf(host: string, terminalId: TerminalId): SeenSessionContract | undefined {
    const known = this.sessions.value.get(host);
    if (known?.status !== "loaded") return undefined;
    return known.sessions.find((session) => session.terminalId === terminalId);
  }

  private follow(connected: readonly string[]): void {
    for (const [host, reading] of this.readings) {
      if (connected.includes(host)) continue;
      clearTimeout(reading.timer);
      this.readings.delete(host);
      this.set(host, undefined);
    }
    for (const host of connected) {
      if (!this.readings.has(host)) {
        this.readings.set(host, { asking: false, again: false, lastRead: 0 });
        this.set(host, { status: "loading" });
      }
      // Also one that was known: it may have been connected anew meanwhile,
      // and its host knows nothing of what was read before.
      this.changed(host);
    }
  }

  private changed(host: string): void {
    const reading = this.readings.get(host);
    if (!reading) return;
    if (reading.asking) {
      reading.again = true;
      return;
    }
    this.readIn(host, reading, Math.max(0, reading.lastRead + READ_GAP_MS - Date.now()));
  }

  private readIn(host: string, reading: Reading, delay: number): void {
    clearTimeout(reading.timer);
    reading.timer = setTimeout(() => void this.read(host, reading), delay);
  }

  private async read(host: string, reading: Reading): Promise<void> {
    reading.asking = true;
    reading.again = false;
    reading.lastRead = Date.now();
    let read: RemoteSessions;
    try {
      read = { status: "loaded", sessions: await this.hosts.sessions(host) };
    } catch (error) {
      read = { status: "failed", reason: toHostError(error).message };
    }
    reading.asking = false;
    // Gone, or connected anew, meanwhile: nobody waits for it.
    if (this.readings.get(host) !== reading) return;
    this.set(host, read);
    if (reading.again) this.changed(host);
    else if (read.status === "failed") this.readIn(host, reading, RETRY_MS);
  }

  private set(host: string, sessions: RemoteSessions | undefined): void {
    const next = new Map(this.sessions.value);
    if (sessions) next.set(host, sessions);
    else next.delete(host);
    this.sessions.next(next);
  }
}
