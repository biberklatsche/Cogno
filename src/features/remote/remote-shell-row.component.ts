import { ChangeDetectionStrategy, Component, Input } from "@angular/core";
import { RemoteShell } from "@cogno/core/api/remote-shells-port";
import {
  ActionComponent,
  ActionIconComponent,
  IconComponent,
  StartEllipsisDirective,
  StatusIndicator,
  StatusIndicatorComponent,
  TooltipDirective,
} from "@cogno/shared/ui";
import { RemotePanelService } from "./remote-panel.service";

/** What the action buttons of the line said. */

/** A tab of a remote in the panel's tree, or a shell of it: a click shows it in this window. */
@Component({
  selector: "app-remote-shell-row",
  standalone: true,
  imports: [
    ActionComponent,
    ActionIconComponent,
    IconComponent,
    StartEllipsisDirective,
    StatusIndicatorComponent,
    TooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="shell"
      [appTooltip]="tooltip()"
      [appTooltipSecondary]="takeoverHint()"
      (click)="show()"
    >
      @if (indicator(); as indicator) {
        <app-status-indicator class="status-icon" [indicator]="indicator"></app-status-indicator>
      } @else {
      <app-icon
        class="shell-icon"
        [name]="shells.length > 1 ? 'mdiViewSplitVertical' : 'mdiConsole'"
      ></app-icon>
      }
      <span class="name" [appStartEllipsis]="name"></span>
      <span class="detail">{{ detail() }}</span>
      @if (shownWhere(); as where) {
        <span class="shown" [class.elsewhere]="elsewhere()">{{ where }}</span>
      }
    </button>
    @if (canEnd()) {
      <!-- Ends the shell and what runs in it; asks once more. -->
      <app-action #end="appAction" class="row-action" ask="End?">
        <button type="button" class="button icon-button" appTooltip="End the shell"
                (click)="$event.stopPropagation(); end.run(endShell)">
          <app-action-icon [action]="end" name="mdiTrashCanOutline"></app-action-icon>
        </button>
      </app-action>
    }
    @if (canBring()) {
      <button
        type="button"
        class="button icon-button bring"
        [appTooltip]="bringTooltip()"
        (click)="show()"
      >
        <app-icon name="mdiArrowBottomLeft"></app-icon>
      </button>
    }
  `,
  styles: `
    /* The line fills what the tree leaves next to its arrow. */
    :host {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 26px;
    }

    button.shell {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      padding: 2px 4px;
    }

    .shell-icon {
      flex: none;
      width: 16px;
      height: 16px;
      opacity: 0.7;
    }

    .status-icon {
      flex: none;
      margin: 0 1px;
    }

    .name {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-align: left;
    }

    /* Keeps its words; the name gives way. */
    .detail {
      flex: 1 0 auto;
      white-space: nowrap;
      text-align: left;
      font-size: 0.8rem;
      opacity: 0.55;
    }

    .shown {
      flex: none;
      font-size: 0.75rem;
      padding: 0 6px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--foreground-color) 10%, transparent);
    }

    /* A click takes it from there. */
    .shown.elsewhere {
      color: var(--color-warning);
      background: color-mix(in srgb, var(--color-warning) 14%, transparent);
    }

    .row-action {
      flex: none;
      visibility: hidden;
    }

    /* Last in every line and never squeezed, so the arrows stand in one column. */
    .bring {
      flex: none;
    }

    :host(:hover) > .row-action,
    :host(:focus-within) > .row-action {
      visibility: visible;
    }
  `,
})
export class RemoteShellRowComponent {
  /** The id of the machine the shells run on; none for this one. */
  @Input({ required: true }) host!: string | undefined;
  /** One shell, or all of a tab. */
  @Input({ required: true }) shells!: readonly RemoteShell[];
  /** What the line is called in the tree. */
  @Input({ required: true }) name!: string;

  constructor(protected readonly panel: RemotePanelService) {}

  protected detail(): string {
    return this.shells.length > 1 ? `${this.shells.length} shells` : "";
  }

  /** What goes on in the shells; of several, what needs the user most. */
  protected indicator(): StatusIndicator | undefined {
    const statuses = this.panel.statuses();
    const shown = this.shells.flatMap(({ terminalId }) => statuses.get(terminalId) ?? []);
    return shown.sort((a, b) => b.priority - a.priority)[0]?.indicator;
  }

  protected elsewhere(): RemoteShell | undefined {
    // A shell opened here is shown by the machine it belongs to.
    const where = this.host === undefined ? ["itsCogno", "otherCogno"] : ["otherCogno"];
    return this.shells.find(({ shown }) => where.includes(shown));
  }

  /** The Cogno that shows them instead of this one, by its machine's name if it said it. */
  private shownBy(): string | undefined {
    const elsewhere = this.elsewhere();
    return elsewhere && (elsewhere.shownBy ?? "another Cogno");
  }

  /**
   * Where the shells are shown right now, in words, where that says
   * something: not for those this window shows, only their own Cogno, or
   * nothing.
   */
  protected shownWhere(): string | undefined {
    const shownBy = this.shownBy();
    if (shownBy) return `on ${shownBy}`;
    if (this.shells.some(({ shown }) => shown === "otherWindow")) return "other window";
    return undefined;
  }

  /** Where the shells are, each directory once; the name until that is known. */
  protected tooltip(): string {
    const directories = new Set(this.shells.flatMap(({ directory }) => directory || []));
    return [...directories].join("\n") || this.name;
  }

  protected takeoverHint(): string | undefined {
    const shownBy = this.shownBy();
    return shownBy && `A click takes it over from ${shownBy}`;
  }

  /** Whether there is something to bring here: not when this window shows all of it. */
  protected canBring(): boolean {
    return this.shells.some(({ shown }) => shown !== "thisWindow");
  }

  protected bringTooltip(): string {
    const shownBy = this.shownBy();
    return shownBy ? `Take it over from ${shownBy}` : "Show it here";
  }

  protected show(): void {
    if (this.host !== undefined) void this.panel.show(this.host, this.shells);
    else void this.panel.showOpenedHere(this.shells[0]);
  }

  /**
   * One nobody shows; of those a paired machine opened here any, since that
   * machine may be out of reach.
   */
  protected canEnd(): boolean {
    return (
      this.shells.length === 1 && (this.host === undefined || this.shells[0].shown === "nowhere")
    );
  }

  /** What the End button runs once it is confirmed. */
  readonly endShell = async (): Promise<void> => {
    if (this.host !== undefined) await this.panel.end(this.host, this.shells[0]);
    else await this.panel.endOpenedHere(this.shells[0]);
  };
}
