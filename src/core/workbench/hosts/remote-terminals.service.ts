import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { SeenSessionContract } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { BehaviorSubject, Observable } from "rxjs";
import { RemoteHostsService } from "./remote-hosts.service";
import { KnownSessions, SessionsReading } from "./sessions-reading";

/**
 * The shells that run on the connected machines: read once a machine is
 * connected and whenever it says that they changed, forgotten when the
 * connection is gone. What Core knows of terminals of other machines that
 * are not open here, it knows from here.
 */
@Injectable({ providedIn: "root" })
export class RemoteTerminals {
  private readonly sessions = new BehaviorSubject<ReadonlyMap<string, KnownSessions>>(new Map());
  private readonly readings = new Map<string, SessionsReading>();

  /** By the machine's id; the current state first. */
  readonly sessions$: Observable<ReadonlyMap<string, KnownSessions>> = this.sessions.asObservable();

  constructor(
    private readonly hosts: Hosts,
    remoteHosts: RemoteHostsService,
    destroyRef: DestroyRef,
  ) {
    void hosts
      .onSessionsChanged((host) => host !== undefined && this.readings.get(host)?.changed())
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

  /** Whether the shells of `host` are known; `undefined` when it is not connected. */
  knows(host: string): boolean | undefined {
    const known = this.sessions.value.get(host);
    return known && known.status === "loaded";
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
      reading.stop();
      this.readings.delete(host);
      this.set(host, undefined);
    }
    for (const host of connected) {
      if (!this.readings.has(host)) {
        this.readings.set(
          host,
          new SessionsReading(
            () => this.hosts.sessions(host),
            (read) => this.set(host, read),
          ),
        );
        this.set(host, { status: "loading" });
      }
      // Also one that was known: it may have been connected anew meanwhile,
      // and its host knows nothing of what was read before.
      this.readings.get(host)?.changed();
    }
  }

  private set(host: string, sessions: KnownSessions | undefined): void {
    const next = new Map(this.sessions.value);
    if (sessions) next.set(host, sessions);
    else next.delete(host);
    this.sessions.next(next);
  }
}
