import { Injectable } from "@angular/core";
import { TabId } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TerminalId } from "@cogno/shared/domain";
import { combineLatest, distinctUntilChanged, map, Observable } from "rxjs";
import { PairingService } from "./pairing.service";

/**
 * On which other machines the shells of a tab or pane run, as the user calls
 * those machines. None for shells of this one.
 */
@Injectable({ providedIn: "root" })
export class MachineNames {
  constructor(
    private readonly gridList: GridListService,
    private readonly pairing: PairingService,
  ) {}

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
