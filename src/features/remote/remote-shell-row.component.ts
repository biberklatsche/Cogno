import { ChangeDetectionStrategy, Component, Input } from "@angular/core";
import { RemoteShell } from "@cogno/core/api/remote-shells-port";
import { CopyEditDeleteComponent, IconComponent, TooltipDirective } from "@cogno/shared/ui";
import { RemotePanelService } from "./remote-panel.service";

/** What the action buttons of the line said. */
type RowAction = "copy" | "edit" | "delete";

/** A shell of a remote in the panel's tree: a click shows it in this window. */
@Component({
  selector: "app-remote-shell-row",
  standalone: true,
  imports: [CopyEditDeleteComponent, IconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="shell"
      [appTooltip]="shell.directory ?? ''"
      (click)="panel.show(host, shell)"
    >
      <app-icon class="shell-icon" name="mdiConsole"></app-icon>
      <span class="name">{{ name }}</span>
      @if (shownWhere(); as where) {
        <span class="shown" [class.this-window]="shell.shown === 'thisWindow'">{{ where }}</span>
      }
    </button>
    @if (shell.shown === "nowhere") {
      <!-- Ends the shell and what runs in it; asks once more. -->
      <app-copy-edit-delete
        class="row-action"
        [enableEdit]="false"
        deleteTooltip="End the shell"
        (onEvent)="onAction($event)"
      ></app-copy-edit-delete>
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
      cursor: pointer;
    }

    .shell-icon {
      flex: none;
      width: 16px;
      height: 16px;
      opacity: 0.7;
    }

    .name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      text-align: left;
    }

    .shown {
      flex: none;
      font-size: 0.75rem;
      padding: 0 6px;
      border-radius: 999px;
      color: var(--color-yellow);
      background: color-mix(in srgb, var(--color-yellow) 14%, transparent);
    }

    .shown.this-window {
      color: inherit;
      background: color-mix(in srgb, var(--foreground-color) 10%, transparent);
    }

    .row-action {
      flex: none;
      visibility: hidden;
    }

    :host(:hover) > .row-action,
    :host(:focus-within) > .row-action {
      visibility: visible;
    }
  `,
})
export class RemoteShellRowComponent {
  /** The id of the machine the shell runs on. */
  @Input({ required: true }) host!: string;
  @Input({ required: true }) shell!: RemoteShell;
  /** What the shell is called in the tree. */
  @Input({ required: true }) name!: string;

  constructor(protected readonly panel: RemotePanelService) {}

  /** Where the shell is shown right now, in words; none for one nothing shows. */
  protected shownWhere(): string | undefined {
    switch (this.shell.shown) {
      case "thisWindow":
        return "This window";
      case "otherWindow":
        return "Other window";
      case "otherCogno":
        return `On ${this.shell.shownBy ?? "another Cogno"}`;
      default:
        return undefined;
    }
  }

  protected onAction(action: RowAction): void {
    if (action === "delete") void this.panel.end(this.host, this.shell);
  }
}
