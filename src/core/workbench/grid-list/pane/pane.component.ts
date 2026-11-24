import {
  AfterViewInit,
  Component,
  computed,
  ElementRef,
  effect,
  input,
  signal,
  ViewChild,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { SessionHostFactory } from "@cogno/core/workbench/grid-list/+state/session-host-factory";
import { TerminalId } from "@cogno/shared/domain";
import { Pane } from "../+model/model";
import { GridListService } from "../+state/grid-list.service";
import { PaneHeaderComponent } from "./pane-header.component";

@Component({
  selector: "app-pane",
  imports: [PaneHeaderComponent],
  host: {
    class: "pane-frame",
    "(mouseenter)": "updatePaneSwapTarget()",
    "[class.is-maximized]": "isMaximizedPane()",
    "[class.is-hidden-during-maximize]": "isHiddenDuringMaximize()",
  },
  template: `
      @if (pane().terminalId) {
          <app-pane-header [title]="title()" [terminalId]="pane().terminalId!"></app-pane-header>
      }
      <div #dock class="dock"></div>
  `,
  styles: [
    `:host{
      display: flex;
      flex-direction: column;
      height: 100%;
      width: 100%;
      /* Every pane has its frame (.pane-frame), a single one too; what it
         shows ends at the rounded corners. */
      box-sizing: border-box;
      overflow: hidden;
  }

  /* A maximized pane fills the place the panes of the tab have (the tab's
     grid in grid-list.component); the others are hidden meanwhile. It does
     not lie over the pinned panels beside them. */
  :host.is-maximized {
      position: absolute;
      inset: 0;
      z-index: 20;
  }

  :host.is-hidden-during-maximize {
      visibility: hidden;
      pointer-events: none;
  }

  .dock {
      flex: 1;
      min-height: 0;
      min-width: 0;
  }
  `,
  ],
})
export class PaneComponent implements AfterViewInit {
  pane = input.required<Pane>();
  @ViewChild("dock", { static: true }) hostRef!: ElementRef<HTMLDivElement>;

  private _attachedTerminalId?: TerminalId;
  private _viewReady = signal(false);
  private maximizedTerminalId = toSignal(this.gridListService.maximizedTerminalId$, {
    initialValue: undefined,
  });

  title = computed(() => this.pane().title ?? this.pane().workingDir ?? "");
  isMaximizedPane = computed(() => this.maximizedTerminalId() === this.pane().terminalId);
  isHiddenDuringMaximize = computed(() => {
    const maximizedTerminalId = this.maximizedTerminalId();
    return !!maximizedTerminalId && maximizedTerminalId !== this.pane().terminalId;
  });

  constructor(
    private _terminalComponents: SessionHostFactory,
    private gridListService: GridListService,
  ) {
    // Create the effect within an injection context (constructor)
    effect(() => {
      if (!this._viewReady()) return;
      const pane = this.pane();
      const id = pane.terminalId;
      const mountPoint = this.hostRef?.nativeElement;
      if (!id || !mountPoint) return;
      if (this._attachedTerminalId !== id) {
        while (mountPoint.firstChild) mountPoint.removeChild(mountPoint.firstChild);
        this._terminalComponents.mount(pane, mountPoint);
        this._attachedTerminalId = id;
      }
    });
  }

  ngAfterViewInit() {
    this._viewReady.set(true);
  }

  updatePaneSwapTarget(): void {
    if (!this.gridListService.isPaneSwapDragActive()) return;
    const terminalId = this.pane().terminalId;
    if (!terminalId) return;
    this.gridListService.updatePaneSwapTarget(terminalId);
  }
}
