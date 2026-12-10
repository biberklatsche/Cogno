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
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import {
  Dragged,
  landingSide,
  paneLanding,
  paneZone,
} from "@cogno/core/workbench/drag-drop/drop-target";
import { PaneSessionManager } from "@cogno/core/workbench/grid-list/+state/pane-session-manager";
import { TerminalId } from "@cogno/shared/domain";
import { Pane } from "../+model/model";
import { GridListService } from "../+state/grid-list.service";
import { PaneHeaderComponent } from "./pane-header.component";

/** One stay of the pointer on a pane during a drag. */
type Visit = {
  readonly dragged: Dragged;
  readonly terminalId: TerminalId;
  readonly rectangle: DOMRect;
  readonly landing: { canSwap: boolean } | undefined;
};

@Component({
  selector: "app-pane",
  imports: [PaneHeaderComponent],
  host: {
    class: "pane-frame",
    "(mousemove)": "aimAt($event)",
    "(mouseleave)": "leave()",
    "[attr.data-drop]": "dropSide()",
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
      position: relative;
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

  /* Where a dragged pane or tab lands when released: the part of this pane it
     will take, laid over the pane. Only the overlay moves; the terminal keeps
     its size until the drop. */
  :host::after {
      content: "";
      position: absolute;
      inset: 0;
      z-index: 30;
      pointer-events: none;
      border-radius: inherit;
      background: color-mix(in srgb, var(--highlight-color) 22%, transparent);
      box-shadow: inset 0 0 0 1px var(--highlight-color);
      opacity: 0;
  }
  :host[data-drop]::after {
      opacity: 1;
  }
  :host[data-drop="left"]::after {
      right: 50%;
  }
  :host[data-drop="right"]::after {
      left: 50%;
  }
  :host[data-drop="top"]::after {
      bottom: 50%;
  }
  :host[data-drop="bottom"]::after {
      top: 50%;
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

  /** The side of this pane a drop lands on now, if it lands here. */
  readonly dropSide = computed(() => landingSide(this.dragDrop.target(), this.pane().terminalId));

  /** This pane's box and what may land on it, read once per drag and visit. */
  private visit: Visit | undefined;

  constructor(
    private paneSessionManager: PaneSessionManager,
    private gridListService: GridListService,
    private readonly dragDrop: DragDropService,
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
        this.paneSessionManager.mount(pane, mountPoint);
        this._attachedTerminalId = id;
      }
    });
  }

  ngAfterViewInit() {
    this._viewReady.set(true);
  }

  /**
   * The pointer moves over this pane during a drag: what may land here
   * (`paneLanding`) lands on the zone under the pointer (`paneZone`).
   */
  aimAt(event: MouseEvent): void {
    const visit = this.visitDuring(event);
    this.dragDrop.aim(
      visit?.landing && {
        kind: "pane",
        terminalId: visit.terminalId,
        side: paneZone(visit.rectangle, event.clientX, event.clientY, visit.landing.canSwap),
      },
    );
  }

  /** This visit of the current drag, read when the pointer came in; none without a drag. */
  private visitDuring(event: MouseEvent): Visit | undefined {
    const dragged = this.dragDrop.dragged();
    const terminalId = this.pane().terminalId;
    if (!dragged || !terminalId) return undefined;
    if (this.visit?.dragged === dragged) return this.visit;
    this.visit = {
      dragged,
      terminalId,
      rectangle: (event.currentTarget as HTMLElement).getBoundingClientRect(),
      landing: paneLanding(dragged, terminalId, (id) =>
        this.gridListService.findTabIdByTerminalId(id),
      ),
    };
    return this.visit;
  }

  leave(): void {
    this.visit = undefined;
    if (this.dropSide()) this.dragDrop.aim(undefined);
  }
}
