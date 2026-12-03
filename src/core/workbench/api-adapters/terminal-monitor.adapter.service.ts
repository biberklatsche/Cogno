import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  TerminalActivityEvent,
  TerminalCwdChangeEvent,
  TerminalMonitorPort,
} from "@cogno/core/api/terminal-monitor-port";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { RemoteHostsService } from "@cogno/core/workbench/hosts/remote-hosts.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { filter, map, Observable, Subject } from "rxjs";

@Injectable({ providedIn: "root" })
export class TerminalMonitorAdapterService extends TerminalMonitorPort {
  private readonly _activity$ = new Subject<TerminalActivityEvent>();
  private readonly _terminated$ = new Subject<TerminalId>();
  /** The terminals of other machines, by machine, as last said. */
  private readonly remoteTerminalIds = new Map<string, ReadonlySet<TerminalId>>();

  readonly activity$: Observable<TerminalActivityEvent> = this._activity$.asObservable();
  readonly terminated$: Observable<TerminalId> = this._terminated$.asObservable();
  readonly cwdChanges$: Observable<TerminalCwdChangeEvent>;

  constructor(
    bus: AppBus,
    destroyRef: DestroyRef,
    private readonly sessionRegistry: TerminalSessionRegistry,
    private readonly remoteTerminals: RemoteTerminals,
    private readonly gridList: GridListService,
    remoteHosts: RemoteHostsService,
    hosts: Hosts,
  ) {
    super();
    this.sessionRegistry.facts$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(({ terminalId, fact }) => {
        if (fact.type !== "busyChanged") return;
        this._activity$.next({ terminalId, isBusy: fact.isBusy });
      });

    bus
      .on$("TerminalRemoved")
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((event) => {
        if (event.payload) this._terminated$.next(event.payload);
      });

    // Of the shells on other machines that are not open here, their machines
    // are asked: what ended there or is out of reach is gone.
    this.remoteTerminals.sessions$.pipe(takeUntilDestroyed(destroyRef)).subscribe((known) => {
      for (const terminalId of this.goneSince(known)) this._terminated$.next(terminalId);
    });
    void hosts
      .onAgentGone((terminalId, host) => {
        if (this.runsOn(terminalId, host)) this._activity$.next({ terminalId, isBusy: false });
      })
      .then((unlisten) => destroyRef.onDestroy(unlisten));
    // A machine that shares its agents no more says nothing of them.
    remoteHosts.connections$.pipe(takeUntilDestroyed(destroyRef)).subscribe((connections) => {
      for (const [host, connection] of connections) {
        if (connection.status === "connected" && connection.agentsShared === false) {
          this.forgetAgentsOf(host);
        }
      }
    });

    this.cwdChanges$ = this.sessionRegistry.facts$.pipe(
      map(({ terminalId, fact }) =>
        fact.type === "cwdReported" ? { terminalId, cwd: fact.cwd } : undefined,
      ),
      filter((change): change is TerminalCwdChangeEvent => change !== undefined),
    );
  }

  isTerminalActive(terminalId: TerminalId): boolean {
    return (
      this.sessionRegistry.has(terminalId) || this.remoteTerminals.hostOf(terminalId) !== undefined
    );
  }

  getCwd(terminalId: TerminalId): string | undefined {
    const here = this.sessionRegistry.get(terminalId);
    if (here) return here.host.state.cwd || undefined;
    const host = this.remoteTerminals.hostOf(terminalId);
    if (host === undefined) return undefined;
    return this.remoteTerminals.sessionOf(host, terminalId)?.placement.directory ?? undefined;
  }

  /** The machine a terminal runs on is the only one that speaks of it. */
  private runsOn(terminalId: TerminalId, host: string | undefined): boolean {
    if (this.sessionRegistry.has(terminalId)) {
      return this.gridList.findHostByTerminalId(terminalId) === host;
    }
    return host !== undefined && this.remoteTerminals.sessionOf(host, terminalId) !== undefined;
  }

  private forgetAgentsOf(host: string): void {
    for (const terminalId of this.remoteTerminalIds.get(host) ?? []) {
      if (this.sessionRegistry.has(terminalId)) continue;
      this._activity$.next({ terminalId, isBusy: false });
    }
  }

  /** The terminals of other machines that were known and are not any more. */
  private goneSince(known: ReadonlyMap<string, KnownSessions>): TerminalId[] {
    const gone: TerminalId[] = [];
    for (const host of new Set([...this.remoteTerminalIds.keys(), ...known.keys()])) {
      const now = known.get(host);
      // It could not say: nothing is known to have ended.
      if (now?.status === "failed") continue;
      const sessions = now?.status === "loaded" ? now.sessions : [];
      const ids = new Set(sessions.map(({ terminalId }) => terminalId));
      for (const id of this.remoteTerminalIds.get(host) ?? []) {
        if (!ids.has(id)) gone.push(id);
      }
      this.remoteTerminalIds.set(host, ids);
    }
    return gone;
  }
}
