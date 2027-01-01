import { Component, computed, input } from "@angular/core";
import { toObservable, toSignal } from "@angular/core/rxjs-interop";
import { ActionKeybindingPipe } from "@cogno/core/infrastructure/keybindings/pipe/action-keybinding.pipe";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { BusyIndicatorComponent } from "@cogno/core/workbench/busy-indicator/busy-indicator.component";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { MachineNames } from "@cogno/core/workbench/hosts/machine-names.service";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import {
  IconComponent,
  MachineBadgeComponent,
  StartEllipsisDirective,
  TooltipDirective,
} from "@cogno/shared/ui";
import { combineLatest, distinctUntilChanged, map, of, startWith, switchMap } from "rxjs";
import { GridListService } from "../+state/grid-list.service";
import { startPaneDrag } from "./pane-drag";
import { PaneTag, readingTag, typingTag } from "./pane-tag";
import { PaneTagComponent } from "./pane-tag.component";

/**
 * Every pane has its header, also a terminal alone and one a full-screen
 * program runs in: a header that comes and goes would resize the program.
 */
@Component({
  selector: "app-pane-header",
  standalone: true,
  imports: [
    IconComponent,
    MachineBadgeComponent,
    PaneTagComponent,
    BusyIndicatorComponent,
    StartEllipsisDirective,
    TooltipDirective,
    ActionKeybindingPipe,
  ],
  template: `
    <div class="pane-header" (mousedown)="startPaneDrag($event)">
      @if (hasBusyRegistrations()) {
        <span class="busy-indicator">
          <app-busy-indicator targetKind="terminal" [targetId]="terminalId()"></app-busy-indicator>
        </span>
      }
      <span class="title" [appStartEllipsis]="title()"></span>
      @if (machine(); as machine) {
        <app-machine-badge [name]="machine"></app-machine-badge>
      }
      @if (machines()?.missing; as missing) {
        <app-machine-badge [name]="missing" kind="missing" [appTooltip]="machines()?.why ?? ''"></app-machine-badge>
      }
      @if (tag(); as tag) {
        <app-pane-tag [tag]="tag" (act)="actOnTag(tag.kind)"></app-pane-tag>
      }
      <div class="buttons">
        <button class="button icon-button" type="button" [class.maximized]="isMaximized()" [disabled]="!canToggleMaximize()"
                (mousedown)="$event.stopPropagation()" (click)="$event.stopPropagation(); toggleMaximize()"
                [appTooltip]="isMaximized() ? 'Restore pane' : 'Maximize pane'"
                [appTooltipSecondary]="(isMaximized() ? 'minimize_pane' : 'maximize_pane') | actionkeybinding">
          <app-icon [name]="isMaximized() ? 'mdiArrowCollapse' : 'mdiArrowExpand'"></app-icon>
        </button>
        <button class="button icon-button" type="button" (mousedown)="$event.stopPropagation()" (click)="$event.stopPropagation(); closePane()">
          <app-icon name="mdiClose"></app-icon>
        </button>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }

    .pane-header {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      /* Room for the absolutely positioned busy indicator and buttons, the
         same on both sides so the title stays centred. */
      padding: 2px 48px;
      background: transparent;
      height: 24px;
    }

    .title {
      font-family: var(--font-family);
      font-size: calc(var(--font-size) * 0.9);
      color: var(--foreground-color);
      opacity: 0.7;
      text-align: center;
      /* Programs set the title via OSC; a long one must not wrap over the terminal. */
      min-width: 0;
      flex-shrink: 100;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    app-machine-badge {
      max-width: 40%;
      margin-left: 8px;
    }

    app-pane-tag {
      margin-left: 8px;
    }

    .busy-indicator {
      position: absolute;
      left: 8px;
      top: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 12px;
      pointer-events: none;
      color: color-mix(in srgb, var(--foreground-color) 60%, transparent);
      transform: translateY(-50%);
    }

    .buttons {
      position: absolute;
      right: 2px;
      display: flex;
      gap: 2px;
    }

    /* The side panels' header buttons have the same size and, both being the
       theme's icon button, the same colours (side-menu.component). */
    .button.icon-button {
      width: 20px;
      height: 20px;
      padding: 2px;
      cursor: default;

      /* The way back from a maximized pane stays in sight. */
      &.maximized {
        color: var(--foreground-color);
      }
    }
  `,
})
export class PaneHeaderComponent {
  title = input.required<string>();
  terminalId = input.required<string>();

  private readonly maximizedTerminalId = toSignal(this.gridListService.maximizedTerminalId$, {
    initialValue: undefined,
  });
  readonly isMaximized = computed(() => this.maximizedTerminalId() === this.terminalId());
  private readonly gridIsSplit = toSignal(this.gridListService.activeGridIsSplit$, {
    initialValue: false,
  });
  /** A pane with nothing beside it fills the window already; a maximized one can always go back. */
  readonly canToggleMaximize = computed(
    () => this.isMaximized() || this.gridIsSplit() || this.sideMenuService.hasOpenPinnedPanel(),
  );

  private readonly busyRegistrations = toSignal(
    toObservable(this.terminalId).pipe(
      switchMap((id) => this.busyIndicatorService.forTerminal$(id)),
    ),
    { initialValue: [] },
  );
  /** The pane's session; another one after the shell was taken over. */
  private readonly session$ = toObservable(this.terminalId).pipe(
    switchMap((id) =>
      this.sessions.changes$.pipe(
        startWith(undefined),
        map(() => this.sessions.get(id)?.host),
      ),
    ),
    distinctUntilChanged(),
  );
  /** What other Cognos do at the pane's shell. */
  readonly tag = toSignal(
    this.session$.pipe(
      switchMap((session) =>
        session
          ? combineLatest([session.runtime$, session.readsAlong$, session.readers$]).pipe(
              switchMap(([runtime, readsAlong, readers]) =>
                this.machineNames
                  .ofCognos$(this.terminalId(), readsAlong ? [runtime.takenBy] : readers)
                  .pipe(map((names) => (readsAlong ? typingTag(names[0]) : readingTag(names)))),
              ),
            )
          : of(undefined),
      ),
    ),
  );
  readonly machines = toSignal(
    toObservable(this.terminalId).pipe(switchMap((id) => this.machineNames.forTerminal$(id))),
  );
  /** The other machine the shell runs on, unless the tag names it already. */
  readonly machine = computed(() => {
    const name = this.machines()?.running;
    return name && !this.tag()?.machines.includes(name) ? name : undefined;
  });
  readonly hasBusyRegistrations = computed(() => this.busyRegistrations().length > 0);

  constructor(
    private gridListService: GridListService,
    private readonly dragDrop: DragDropService,
    private readonly busyIndicatorService: BusyIndicatorService,
    private readonly machineNames: MachineNames,
    private readonly sideMenuService: SideMenuService,
    private readonly sessions: TerminalSessionRegistry,
    private readonly bus: AppBus,
  ) {}

  /** A press on the header drags the pane. */
  startPaneDrag(event: MouseEvent): void {
    startPaneDrag(
      event,
      { terminalId: this.terminalId(), title: this.title() },
      this.dragDrop,
      this.gridListService,
    );
  }

  /** Takes over a shell another Cogno types in, or ends reading along this one. */
  actOnTag(kind: PaneTag["kind"]): void {
    if (kind === "typing") {
      this.bus.publish({ type: "ReattachTerminal", payload: this.terminalId() });
    } else {
      this.sessions.get(this.terminalId())?.host.stopReadAlong();
    }
  }

  toggleMaximize(): void {
    this.gridListService.togglePaneMaximize(this.terminalId());
  }

  closePane() {
    this.gridListService.removePane(this.terminalId());
  }
}
