import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  TerminalActivityEvent,
  TerminalCwdChangeEvent,
  TerminalMonitorPort,
  TerminalTitleChangeEvent,
} from "@cogno/core/api/terminal-monitor-port";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { TerminalId } from "@cogno/shared/domain";
import { filter, map, Observable, Subject } from "rxjs";

@Injectable({ providedIn: "root" })
export class TerminalMonitorAdapterService extends TerminalMonitorPort {
  private readonly _activity$ = new Subject<TerminalActivityEvent>();
  private readonly _terminated$ = new Subject<TerminalId>();

  readonly activity$: Observable<TerminalActivityEvent> = this._activity$.asObservable();
  readonly terminated$: Observable<TerminalId> = this._terminated$.asObservable();
  readonly cwdChanges$: Observable<TerminalCwdChangeEvent>;
  readonly titleChanges$: Observable<TerminalTitleChangeEvent>;

  constructor(
    bus: AppBus,
    destroyRef: DestroyRef,
    private readonly sessionRegistry: TerminalSessionRegistry,
    private readonly remoteTerminals: RemoteTerminals,
    private readonly gridList: GridListService,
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
    this.remoteTerminals.ended$.pipe(takeUntilDestroyed(destroyRef)).subscribe(({ terminalId }) => {
      // One with a pane here ends with its pane: out of reach, it only waits.
      if (!this.hasPane(terminalId)) this._terminated$.next(terminalId);
    });

    this.cwdChanges$ = this.sessionRegistry.facts$.pipe(
      map(({ terminalId, fact }) =>
        fact.type === "cwdReported" ? { terminalId, cwd: fact.cwd } : undefined,
      ),
      filter((change): change is TerminalCwdChangeEvent => change !== undefined),
    );

    this.titleChanges$ = this.sessionRegistry.facts$.pipe(
      map(({ terminalId, fact }) =>
        fact.type === "titleChanged" ? { terminalId, title: fact.title } : undefined,
      ),
      filter((change): change is TerminalTitleChangeEvent => change !== undefined),
    );
  }

  /** Whether a pane in this window has the terminal. */
  private hasPane(terminalId: TerminalId): boolean {
    return this.gridList.findTabIdByTerminalId(terminalId) !== undefined;
  }

  getCwd(terminalId: TerminalId): string | undefined {
    const here = this.sessionRegistry.get(terminalId);
    if (here) return here.host.state.cwd || undefined;
    const host = this.remoteTerminals.hostOf(terminalId);
    if (host === undefined) return undefined;
    return this.remoteTerminals.sessionOf(host, terminalId)?.placement.directory ?? undefined;
  }

  getTitle(terminalId: TerminalId): string | undefined {
    const here = this.sessionRegistry.get(terminalId)?.host.state.title;
    if (here) return here;
    const host = this.remoteTerminals.hostOf(terminalId);
    if (host === undefined) return undefined;
    return this.remoteTerminals.sessionOf(host, terminalId)?.placement.title ?? undefined;
  }
}
