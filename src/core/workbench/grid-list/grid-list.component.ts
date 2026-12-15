import { AsyncPipe } from "@angular/common";
import { Component, computed, ElementRef, effect, ViewChild } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { TabId } from "@cogno/core/workbench/grid-layout";
import { Grid } from "@cogno/core/workbench/grid-list/+model/model";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { DropPreviewComponent } from "@cogno/core/workbench/grid-list/drop-preview/drop-preview.component";
import { EmtpyComponent } from "@cogno/core/workbench/grid-list/emtpy/emtpy.component";
import { GridComponent } from "@cogno/core/workbench/grid-list/grid/grid.component";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { SideMenuComponent } from "@cogno/core/workbench/side-menu/side-menu.component";
import { Observable } from "rxjs";

@Component({
  selector: "app-grid-list",
  imports: [AsyncPipe, GridComponent, EmtpyComponent, SideMenuComponent, DropPreviewComponent],
  templateUrl: "./grid-list.component.html",
  styleUrl: "./grid-list.component.scss",
})
export class GridListComponent {
  @ViewChild("terminals") private terminals?: ElementRef<HTMLElement>;
  @ViewChild("terminalFloor") private terminalFloor?: ElementRef<HTMLElement>;

  gridList$: Observable<Grid[]>;
  activeTabId$: Observable<TabId | undefined>;
  private readonly maximizedTerminalId = toSignal(this.gridListService.maximizedTerminalId$);
  /** A maximized terminal lies over the pinned panels; never over one that has the keyboard. */
  readonly panelsCovered = computed(
    () => !!this.maximizedTerminalId() && !this.sideMenuService.keyboardInPinnedPanel(),
  );

  /** How much wider the side panels can get before the terminals reach their floor. */
  readonly roomBesideTerminals = (): number => {
    const terminals = this.terminals?.nativeElement;
    const floor = this.terminalFloor?.nativeElement;
    if (!terminals || !floor) return 0;
    return terminals.clientWidth - floor.offsetWidth;
  };

  constructor(
    private readonly gridListService: GridListService,
    private readonly sideMenuService: SideMenuService,
  ) {
    this.gridList$ = gridListService.grids$;
    this.activeTabId$ = gridListService.activeTabId$;
    // A maximized terminal lies over the pinned panels: the one that gets the
    // keyboard is there to be seen, as an expanded panel makes way for a terminal.
    effect(() => {
      if (this.sideMenuService.keyboardInPinnedPanel()) gridListService.minimizePane();
    });
  }
}
