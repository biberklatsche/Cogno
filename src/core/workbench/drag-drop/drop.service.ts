import { Injectable } from "@angular/core";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import type { TerminalId } from "@cogno/shared/domain";
import type { Dragged, DropTarget } from "./drop-target";

/**
 * What a drop does: the one place where a dragged pane or tab, released on a
 * target, changes the grids and the tab bar. The components that start a drag
 * and show its target change nothing themselves - by the release the one the
 * drag started on may be gone.
 */
@Injectable({ providedIn: "root" })
export class DropService {
  constructor(
    private readonly grids: GridListService,
    private readonly tabs: TabListService,
  ) {}

  drop(dragged: Dragged, target: DropTarget): void {
    if (dragged.kind === "pane") this.dropPane(dragged.terminalId, target);
    else if (dragged.kind === "tab") this.dropTab(dragged.tabId, target);
    // A stack is placed on the way (the tab bar reorders as it moves); it lands nowhere else.
  }

  private dropPane(terminalId: TerminalId, target: DropTarget): void {
    switch (target.kind) {
      case "pane":
        if (target.side === "swap") this.grids.swapPanes(terminalId, target.terminalId);
        else this.grids.movePane(terminalId, { terminalId: target.terminalId, side: target.side });
        return;
      case "slot": {
        const tabId = this.tabs.currentTabOfSlot(target.id);
        if (!tabId) return;
        this.grids.movePane(terminalId, { tabId });
        this.tabs.selectTab(tabId);
        return;
      }
      case "gap": {
        const tabId = this.grids.movePaneToNewTab(terminalId);
        const place = target.place;
        if (!tabId || !place) return;
        if (place.kind === "slot") this.tabs.placeSlot(tabId, place.id, place.side);
        else this.tabs.placeTabInStack(tabId, place.stackId, place.id, place.side);
      }
    }
  }

  private dropTab(tabId: string, target: DropTarget): void {
    if (target.kind === "slot") this.tabs.joinSlot(tabId, target.id);
    else if (target.kind === "pane" && target.side !== "swap") {
      this.grids.moveTab(tabId, { terminalId: target.terminalId, side: target.side });
    }
  }
}
