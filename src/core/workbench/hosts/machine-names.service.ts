import { Injectable } from "@angular/core";
import { TabId } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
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
    return merge(this.gridList.grids$, this.sessions.runtimes$, this.sessions.changes$).pipe(
      map(() => this.shownElsewhere(this.gridList.findTerminalIdsByTabId(tabId))),
      distinctUntilChanged((a, b) => a?.by === b?.by && a?.all === b?.all),
    );
  }

  private shownElsewhere(terminalIds: readonly TerminalId[]): ShownElsewhere | undefined {
    const taken = terminalIds
      .map((terminalId) => this.sessions.get(terminalId)?.host.runtime)
      .filter((runtime) => runtime?.status === "takenOver");
    if (taken.length === 0) return undefined;
    const names = new Set(taken.flatMap((runtime) => runtime?.takenBy || []));
    const unnamed = taken.some((runtime) => !runtime?.takenBy);
    const by = [...names, ...(unnamed && names.size > 0 ? ["another Cogno"] : [])].join(", ");
    return { by, all: taken.length === terminalIds.length };
  }

  forTab$(tabId: TabId): Observable<string> {
    return this.names$(() => this.gridList.findHostsByTabId(tabId));
  }

  forTerminal$(terminalId: TerminalId): Observable<string> {
    return this.names$(() => [this.gridList.findHostByTerminalId(terminalId)]);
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
