import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { SeenSessionContract } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { BehaviorSubject, Observable, Subject } from "rxjs";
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
  /** The shells of each machine, as it last said. */
  private readonly lastSaid = new Map<string, ReadonlySet<TerminalId>>();
  private readonly ended = new Subject<{ host: string; terminalId: TerminalId }>();

  /** By the machine's id; the current state first. */
  readonly sessions$: Observable<ReadonlyMap<string, KnownSessions>> = this.sessions.asObservable();
  /**
   * A shell that was known ended on its machine, or its machine is connected
   * no more. A machine that could not say ends none: nothing is known to
   * have ended. Told after `sessions$`.
   */
  readonly ended$: Observable<{ host: string; terminalId: TerminalId }> = this.ended.asObservable();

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

  /** What is known of the shells on `host`; nothing when it is not connected. */
  known(host: string): KnownSessions | undefined {
    return this.sessions.value.get(host);
  }

  /** What `host` said of the shell. */
  sessionOf(host: string, terminalId: TerminalId): SeenSessionContract | undefined {
    const known = this.sessions.value.get(host);
    if (known?.status !== "loaded") return undefined;
    return known.sessions.find((session) => session.terminalId === terminalId);
  }

  private follow(connected: readonly string[]): void {
    const next = new Map(this.sessions.value);
    let changed = false;
    for (const [host, reading] of this.readings) {
      if (connected.includes(host)) continue;
      reading.stop();
      this.readings.delete(host);
      next.delete(host);
      changed = true;
    }
    for (const host of connected) {
      if (this.readings.has(host)) continue;
      const reading = new SessionsReading(
        () => this.hosts.sessions(host),
        (read) => this.set(host, read),
      );
      this.readings.set(host, reading);
      next.set(host, { status: "loading" });
      changed = true;
    }
    // Told once: who follows sees every machine that came at the same time.
    if (changed) this.say(next);
    // Also those that were known: one may have been connected anew meanwhile,
    // and its host knows nothing of what was read before.
    for (const reading of this.readings.values()) reading.changed();
  }

  private set(host: string, sessions: KnownSessions): void {
    this.say(new Map(this.sessions.value).set(host, sessions));
  }

  private say(known: ReadonlyMap<string, KnownSessions>): void {
    const ended = this.endedSince(known);
    this.sessions.next(known);
    for (const end of ended) this.ended.next(end);
  }

  /** The shells that were known and are not any more. */
  private endedSince(
    known: ReadonlyMap<string, KnownSessions>,
  ): { host: string; terminalId: TerminalId }[] {
    const ended: { host: string; terminalId: TerminalId }[] = [];
    for (const host of new Set([...this.lastSaid.keys(), ...known.keys()])) {
      const now = known.get(host);
      // It could not say, or has not yet: nothing is known to have ended.
      if (now && now.status !== "loaded") continue;
      const ids = new Set(now?.sessions.map(({ terminalId }) => terminalId));
      for (const terminalId of this.lastSaid.get(host) ?? []) {
        if (!ids.has(terminalId)) ended.push({ host, terminalId });
      }
      if (now) this.lastSaid.set(host, ids);
      else this.lastSaid.delete(host);
    }
    return ended;
  }
}
