import { Injectable } from "@angular/core";
import { TabId } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { WaitingPanes } from "@cogno/core/workbench/grid-list/+state/waiting-panes";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { OtherCognoContract } from "@cogno/platform";
import { TerminalId } from "@cogno/shared/domain";
import { distinctUntilChanged, map, merge, Observable } from "rxjs";
import { PairingService } from "./pairing.service";
import { WaitingPaneState, waitingTitle } from "./waiting-pane.component";

/** The other machines the shells of a tab or pane run on, as the user calls them. */
export type MachinesOfShells = {
  /** Those a shell is shown of. Empty for shells of this machine. */
  readonly running: string;
  /** Those none is shown of: not connected, or the shell is gone. */
  readonly missing: string;
  /** Why not, in words for the user; empty while none is missing. */
  readonly why: string;
};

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
    private readonly waitingPanes: WaitingPanes,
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

  forTab$(tabId: TabId): Observable<MachinesOfShells> {
    return this.machines$(() => this.gridList.findTerminalIdsByTabId(tabId));
  }

  forTerminal$(terminalId: TerminalId): Observable<MachinesOfShells> {
    return this.machines$(() => [terminalId]);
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

  private machines$(terminalIds: () => readonly TerminalId[]): Observable<MachinesOfShells> {
    return merge(this.gridList.grids$, this.pairing.machines$, this.waitingPanes.changes$).pipe(
      map(() => this.machinesOf(terminalIds())),
      distinctUntilChanged(
        (a, b) => a.running === b.running && a.missing === b.missing && a.why === b.why,
      ),
    );
  }

  private machinesOf(terminalIds: readonly TerminalId[]): MachinesOfShells {
    // By id: two machines may be called the same.
    const running = new Set<string>();
    const missing = new Map<string, WaitingPaneState>();
    for (const terminalId of terminalIds) {
      const host = this.gridList.findHostByTerminalId(terminalId);
      if (host === undefined) continue;
      const waiting = this.waitingPanes.stateOf(terminalId);
      if (waiting) missing.set(host, waiting);
      else running.add(host);
    }
    // One shell of a machine that is shown: that machine is there.
    for (const host of running) missing.delete(host);
    const label = (host: string) => this.pairing.labelOf(host);
    return {
      running: listed([...running].map(label)),
      missing: listed([...missing.keys()].map(label)),
      why: listed([...missing].map(([host, state]) => waitingTitle(state, label(host)))),
    };
  }
}

/** Each once, in a line. */
function listed(words: readonly string[]): string {
  return [...new Set(words)].join(", ");
}
