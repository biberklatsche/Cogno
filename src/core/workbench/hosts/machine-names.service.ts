import { Injectable } from "@angular/core";
import { TabId } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { OtherCognoContract } from "@cogno/platform";
import { TerminalId } from "@cogno/shared/domain";
import { combineLatest, distinctUntilChanged, map, merge, Observable } from "rxjs";
import { PairingService } from "./pairing.service";

/** The shells of a tab that another Cogno shows right now. */
export type ShownElsewhere = {
  /**
   * What the machines that show them are called; one that did not say stands
   * as "another Cogno" beside those that did. Empty when none said.
   */
  readonly by: string;
  /** Whether that is every shell of the tab: nothing of it is to be seen here. */
  readonly all: boolean;
};

/**
 * On which other machines the shells of a tab or pane run, as the user calls
 * those machines - none for shells of this one - and on which ones the shells
 * of a tab are shown instead of here.
 */
@Injectable({ providedIn: "root" })
export class MachineNames {
  constructor(
    private readonly gridList: GridListService,
    private readonly pairing: PairingService,
    private readonly sessions: TerminalSessionRegistry,
  ) {}

  /** Undefined while every shell of the tab is shown here. */
  shownElsewhereForTab$(tabId: TabId): Observable<ShownElsewhere | undefined> {
    return merge(
      this.gridList.grids$,
      this.sessions.runtimes$,
      this.sessions.changes$,
      this.pairing.machines$,
    ).pipe(
      map(() => this.shownElsewhere(this.gridList.findTerminalIdsByTabId(tabId))),
      distinctUntilChanged((a, b) => a?.by === b?.by && a?.all === b?.all),
    );
  }

  private shownElsewhere(terminalIds: readonly TerminalId[]): ShownElsewhere | undefined {
    const taken = terminalIds.flatMap((terminalId) => {
      const runtime = this.sessions.get(terminalId)?.host.runtime;
      if (runtime?.status !== "takenOver") return [];
      return [{ name: this.nameOf(runtime.takenBy, terminalId) }];
    });
    if (taken.length === 0) return undefined;
    const names = new Set(taken.flatMap(({ name }) => name ?? []));
    const unnamed = taken.some(({ name }) => name === undefined);
    const by = [...names, ...(unnamed && names.size > 0 ? ["another Cogno"] : [])].join(", ");
    return { by, all: taken.length === terminalIds.length };
  }

  forTab$(tabId: TabId): Observable<string> {
    return this.names$(() => this.gridList.findHostsByTabId(tabId));
  }

  forTerminal$(terminalId: TerminalId): Observable<string> {
    return this.names$(() => [this.gridList.findHostByTerminalId(terminalId)]);
  }

  /** What the machines of `cognos`, other ones at the terminal's shell, are called; none where that is not known. */
  ofCognos$(
    terminalId: TerminalId,
    cognos: readonly (OtherCognoContract | undefined)[],
  ): Observable<readonly (string | undefined)[]> {
    return this.pairing.machines$.pipe(
      map(() => cognos.map((cogno) => this.nameOf(cogno, terminalId))),
    );
  }

  private nameOf(
    cogno: OtherCognoContract | undefined,
    terminalId: TerminalId,
  ): string | undefined {
    return cogno && this.pairing.nameOfCogno(cogno, this.gridList.findHostByTerminalId(terminalId));
  }

  private names$(hosts: () => readonly (string | undefined)[]): Observable<string> {
    return combineLatest([this.gridList.grids$, this.pairing.machines$]).pipe(
      map(() =>
        [...new Set(hosts())]
          .filter((host) => host !== undefined)
          .map((host) => this.pairing.labelOf(host))
          .join(", "),
      ),
      distinctUntilChanged(),
    );
  }
}
