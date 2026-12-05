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
      /* Every pane has its frame, a single one too; what it shows ends at the
         rounded corners. */
      box-sizing: border-box;
      border: 1px solid var(--pane-border-color);
      border-radius: var(--pane-border-radius);
      overflow: hidden;
  }

  /* A maximized pane looks like an expanded side panel (side-menu.component):
     an opaque surface over the other panes of the tab, filling the place
     they have, but not over the pinned panels beside them. */
  :host.is-maximized {
      position: absolute;
      inset: 0;
      width: auto;
      height: auto;
      z-index: 20;
      padding: 6px;
      background-color: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-1)), var(--background-color));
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
      const host = this.hostRef?.nativeElement;
      if (!id || !host) return;
      if (this._attachedTerminalId !== id) {
        while (host.firstChild) host.removeChild(host.firstChild);
        this._terminalComponents.attach(pane, host);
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
