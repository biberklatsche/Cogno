import { Component } from "@angular/core";
import { commandLogMigrations } from "@cogno/core/command-log/schema/migrations";
import { DatabaseMigrationService } from "@cogno/core/infrastructure/database/database-migration.service";
import { Environment } from "@cogno/core/infrastructure/environment/environment";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { AppButtonsComponent } from "@cogno/core/workbench/app-buttons/app-buttons.component";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { GridListComponent } from "@cogno/core/workbench/grid-list/grid-list.component";
import { SelectedWorkspaceHeaderComponent } from "@cogno/core/workbench/header/selected-workspace-header.component";
import { AppNotificationToastComponent } from "@cogno/core/workbench/notification/app-notification-toast.component";
import { sideMenuUiStateMigrations } from "@cogno/core/workbench/side-menu/ui-state/ui-state.migrations";
import { TabListComponent } from "@cogno/core/workbench/tab-list/tab-list.component";
import { TerminalBusyIndicatorAdapterService } from "@cogno/core/workbench/terminal/terminal-busy-indicator-adapter.service";
import { WelcomeComponent } from "@cogno/core/workbench/welcome/welcome.component";
import { WelcomeService } from "@cogno/core/workbench/welcome/welcome.service";
import { workspaceDatabaseMigrations } from "@cogno/core/workbench/workspace/workspace.migrations";
import { DatabaseOpenReport, DatabaseRecoveryReport } from "@cogno/platform/database";
import { OsPlatform, OsType } from "@cogno/platform/os";

@Component({
  selector: "app-root",
  imports: [
    GridListComponent,
    AppButtonsComponent,
    TabListComponent,
    AppNotificationToastComponent,
    SelectedWorkspaceHeaderComponent,
    WelcomeComponent,
  ],
  template: `
    <!-- The welcome of the first start fills the window below the title bar.
         Tabs and panes are hidden, not removed: they live from the start. -->
    @let welcomeRequest = welcome.request();
    <header [class.space-left-window-buttons]="os === 'macos'">
        @if (welcomeRequest) {
            <div class="drag-region" data-tauri-drag-region></div>
        }
        <app-tab-list [class.hidden]="welcomeRequest"></app-tab-list>
        <app-selected-workspace-header [class.hidden]="welcomeRequest"></app-selected-workspace-header>
        <app-window-buttons></app-window-buttons>
    </header>
    <main>
        @if (welcomeRequest) {
            <app-welcome [request]="welcomeRequest"></app-welcome>
        }
        <app-grid-list [class.hidden]="welcomeRequest"></app-grid-list>
    </main>
    <app-notification-toast></app-notification-toast>
  `,
  styles: [
    `
            :host {
                /* Read by header, main, the tab list and the window buttons.
                   Without it every calc() using it is invalid, and main
                   collapses to its content height. */
                --header-height: 34px;
                display: block;
                height: 100vh;
                width: 100vw;
                overflow: hidden;
            }

            header {
                display: flex;
                align-items: center;
                height: var(--header-height);
            }

            header.space-left-window-buttons {
                padding-left: 70px;
                /* No window buttons on the right here, so the workspace
                   select would sit flush against the window edge. */
                padding-right: 6px;
            }

            .drag-region {
                flex: 1;
                height: 100%;
            }

            .hidden {
                display: none !important;
            }

            main {
                width: 100vw;
                height: calc(100vh - var(--header-height));
                display: flex;
                flex-direction: column;
            }
        `,
  ],
  standalone: true,
})
export class AppComponent {
  os: OsType;
  constructor(
    os: OsPlatform,
    private readonly environment: Environment,
    bus: AppBus,
    private readonly databaseMigrationService: DatabaseMigrationService,
    _busyIndicatorService: BusyIndicatorService,
    _terminalBusyIndicatorAdapter: TerminalBusyIndicatorAdapterService,
    protected readonly welcome: WelcomeService,
  ) {
    this.os = os.platform();
    window.addEventListener("contextmenu", (event) => {
      event.preventDefault();
    });
    bus.once$("ConfigLoaded").subscribe(async (_e) => {
      await this.openApplicationDatabase(bus);
      bus.publish({ type: "DBInitialized" });
    });
  }

  /**
   * Opens the application database. A file that failed its integrity check
   * is rebuilt on the Rust side; the user gets told what was recovered (or
   * what an import could not bring over) rather than finding data missing.
   */
  private async openApplicationDatabase(bus: AppBus): Promise<void> {
    try {
      const report = await this.databaseMigrationService.openDatabase(
        [...commandLogMigrations, ...workspaceDatabaseMigrations, ...sideMenuUiStateMigrations],
        this.environment.isDevMode(),
        this.environment.legacyDatabaseFilePath(),
      );
      if (report.recovery) {
        publishDatabaseWarning(bus, "Database recovered", describeRecovery(report.recovery));
      }
      if (report.legacyErrors.length > 0) {
        publishDatabaseWarning(bus, "Import incomplete", describeLegacyErrors(report));
      }
    } catch (error) {
      ErrorReporter.reportException({
        error,
        handled: true,
        notify: true,
        source: "Database",
        context: { operation: "open" },
      });
    }
  }
}

function publishDatabaseWarning(bus: AppBus, header: string, body: string): void {
  bus.publish({
    type: "Notification",
    payload: {
      body,
      header,
      source: "Database",
      timestamp: new Date(),
      type: "warning",
    },
  });
}

function describeRecovery(recovery: DatabaseRecoveryReport): string {
  const restored = recovery.tables.reduce((sum, table) => sum + table.rowsRestored, 0);
  const failed = recovery.tables.filter((table) => table.error !== null).map((table) => table.name);
  const lines = [
    `The database was damaged (${recovery.reasons[0] ?? "unknown"}).`,
    `${restored} rows recovered. The damaged file was kept at ${recovery.quarantinedPath}.`,
  ];
  if (failed.length > 0) {
    lines.push(`Not readable: ${failed.join(", ")}.`);
  }
  return lines.join("\n");
}

function describeLegacyErrors(report: DatabaseOpenReport): string {
  const lines = report.legacyErrors.map((entry) => `${entry.id}: ${entry.error}`);
  return ["Some data from the previous database could not be imported:", ...lines].join("\n");
}
