import { ChangeDetectionStrategy, Component } from "@angular/core";
import {
  ActionComponent,
  ActionIconComponent,
  IconComponent,
  SettingsEntriesComponent,
  SettingsEntryComponent,
  TooltipDirective,
} from "@cogno/shared/ui";
import { AgentMcpEntry, AgentMcpSetupService } from "./agent-mcp-setup.service";

/**
 * In the settings, below the Coding Agents settings: which installed agents
 * have Cogno as their MCP server (`cogno mcp`), and the way to add or remove
 * it. Shown only when an agent is installed.
 */
@Component({
  selector: "app-agent-mcp-settings",
  standalone: true,
  imports: [
    ActionComponent,
    ActionIconComponent,
    IconComponent,
    SettingsEntriesComponent,
    SettingsEntryComponent,
    TooltipDirective,
  ],
  providers: [AgentMcpSetupService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (setup.entries().length > 0) {
      <app-settings-entries
        title="Let agents work Cogno"
        hint="An agent can then open tabs, switch workspaces and change settings."
      >
        @for (entry of setup.entries(); track entry.name) {
          <app-settings-entry
            [name]="entry.name"
            [on]="entry.added === true"
            [failure]="entry.failure"
          >
            @if (entry.added === undefined) {
              <button
                type="button"
                class="button icon-button"
                [appTooltip]="'Ask ' + entry.name + ' again'"
                (click)="setup.refresh()"
              >
                <app-icon name="mdiRefresh"></app-icon>
              </button>
            } @else if (entry.added && !entry.busy) {
              <!-- Removing asks once more, in place. -->
              <app-action #remove="appAction" ask="Remove?">
                <button type="button" class="button icon-button" [appTooltip]="'Remove Cogno from ' + entry.name"
                        (click)="$event.stopPropagation(); remove.run(remover(entry))">
                  <app-action-icon [action]="remove" name="mdiTrashCanOutline"></app-action-icon>
                </button>
              </app-action>
            } @else {
              <button
                type="button"
                class="button icon-button"
                [disabled]="entry.busy"
                [appTooltip]="'Add Cogno to ' + entry.name"
                (click)="setup.change(entry, true)"
              >
                <app-icon [name]="entry.added ? 'mdiTrashCanOutline' : 'mdiPlus'"></app-icon>
              </button>
            }
          </app-settings-entry>
        }
      </app-settings-entries>
    }
  `,
})
export class AgentMcpSettingsComponent {
  constructor(readonly setup: AgentMcpSetupService) {
    // Once per opening of the settings: the block lives as long as that.
    void setup.refresh();
  }

  /** What the Remove button runs once it is confirmed. */
  remover(entry: AgentMcpEntry): () => Promise<void> {
    return () => this.setup.change(entry, false);
  }
}
