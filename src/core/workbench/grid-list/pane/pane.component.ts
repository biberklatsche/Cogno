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
import { toObservable, toSignal } from "@angular/core/rxjs-interop";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { paneLanding, paneZone } from "@cogno/core/workbench/drag-drop/drop-target";
import { PaneSessionManager } from "@cogno/core/workbench/grid-list/+state/pane-session-manager";
import { TerminalId } from "@cogno/shared/domain";
import { of, switchMap } from "rxjs";
import { Pane } from "../+model/model";
import { GridListService } from "../+state/grid-list.service";
import { startPaneDrag } from "./pane-drag";
import { PaneHeaderComponent } from "./pane-header.component";

/** One stay of the pointer on a pane during a drag. */
type Visit = {
  readonly rectangle: DOMRect;
  readonly landing: { canSwap: boolean } | undefined;
};

@Component({
  selector: "app-pane",
  imports: [PaneHeaderComponent],
  host: {
    class: "pane-frame",
    "[class.is-maximized]": "isMaximizedPane()",
    "[class.is-hidden-during-maximize]": "isHiddenDuringMaximize()",
  },
  template: `
      @if (pane().terminalId) {
          <app-pane-header [title]="title()" [terminalId]="pane().terminalId!"></app-pane-header>
      }
      <div #dock class="dock" (mousedown)="dragFromHandle($event)"></div>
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

  /* A maximized pane spans the window up to the rail, as an expanded side
     panel does: from the left edge of the tab's grid (grid-list.component) over
     the pinned panels beside it. They and the other panes are hidden meanwhile. */
  :host.is-maximized {
      position: absolute;
      inset: 0 auto 0 0;
      width: calc(100vw - var(--pane-edge) - var(--rail-width));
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

  private readonly programTitle = toSignal(
    toObservable(computed(() => this.pane().terminalId)).pipe(
      switchMap((id) => (id ? this.gridListService.programTitle$(id) : of(undefined))),
    ),
  );
  title = computed(() => this.programTitle() ?? this.pane().workingDir ?? "");
  isMaximizedPane = computed(() => this.maximizedTerminalId() === this.pane().terminalId);
  isHiddenDuringMaximize = computed(() => {
    const maximizedTerminalId = this.maximizedTerminalId();
    return !!maximizedTerminalId && maximizedTerminalId !== this.pane().terminalId;
  });

  /** This pane's box and what may land on it, read once per drag and visit. */
  private visit: Visit | undefined;

  constructor(
    private paneSessionManager: PaneSessionManager,
    private gridListService: GridListService,
    private readonly dragDrop: DragDropService,
    host: ElementRef<HTMLElement>,
  ) {
    // Listened to only while something is dragged: a listener of the template
    // would run change detection on every move over the terminal. A side panel
    // lands on no pane; only the side menu aims while one is dragged.
    effect((onCleanup) => {
      const dragged = this.dragDrop.dragged();
      if (!dragged || dragged.kind === "panel") return;
      const element = host.nativeElement;
      const aim = (event: MouseEvent) => this.aimAt(event);
      const leave = () => this.leave();
      element.addEventListener("mousemove", aim);
      element.addEventListener("mouseleave", leave);
      onCleanup(() => {
        element.removeEventListener("mousemove", aim);
        element.removeEventListener("mouseleave", leave);
        this.visit = undefined;
      });
    });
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

  /**
   * What the pane shows may offer a handle of its own (`data-drags-pane`),
   * as a terminal that is read along does in place of its header: a press
   * on it drags the pane, as one on the pane's header does.
   */
  dragFromHandle(event: MouseEvent): void {
    const terminalId = this.pane().terminalId;
    const target = event.target instanceof Element ? event.target : null;
    if (!terminalId || !target?.closest("[data-drags-pane]") || target.closest("button")) return;
    startPaneDrag(event, { terminalId, title: this.title() }, this.dragDrop, this.gridListService);
  }

  ngAfterViewInit() {
    this._viewReady.set(true);
  }

  /**
   * The pointer moves over this pane during a drag: what may land here
   * (`paneLanding`) lands on the zone under the pointer (`paneZone`).
   */
  aimAt(event: MouseEvent): void {
    const terminalId = this.pane().terminalId;
    const visit = this.visitDuring(event);
    if (!terminalId || !visit?.landing) {
      this.dragDrop.aim(undefined);
      return;
    }
    const side = paneZone(visit.rectangle, event.clientX, event.clientY, visit.landing.canSwap);
    this.dragDrop.aim({ kind: "pane", terminalId, side });
  }

  /** This visit of the current drag, read when the pointer came in; none without a drag. */
  private visitDuring(event: MouseEvent): Visit | undefined {
    const dragged = this.dragDrop.dragged();
    const terminalId = this.pane().terminalId;
    if (!dragged || !terminalId) return undefined;
    this.visit ??= {
      rectangle: (event.currentTarget as HTMLElement).getBoundingClientRect(),
      landing: paneLanding(dragged, terminalId, (id) =>
        this.gridListService.findTabIdByTerminalId(id),
      ),
    };
    return this.visit;
  }

  leave(): void {
    this.visit = undefined;
    const target = this.dragDrop.target();
    if (target?.kind === "pane" && target.terminalId === this.pane().terminalId) {
      this.dragDrop.aim(undefined);
    }
  }
}
