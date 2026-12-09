import {
  ApplicationConfig,
  ErrorHandler,
  Injector,
  inject,
  ProviderToken,
  provideEnvironmentInitializer,
  provideZonelessChangeDetection,
} from "@angular/core";
import { ActionCatalog, ActionDispatcher } from "@cogno/core/api/action-catalog-port";
import { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import { CommandRunner } from "@cogno/core/api/command-runner-port";
import { HookSharingPort } from "@cogno/core/api/hook-sharing-port";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { OpenedHerePort } from "@cogno/core/api/opened-here-port";
import { PairingPort } from "@cogno/core/api/pairing-port";
import { RemoteShellsPort } from "@cogno/core/api/remote-shells-port";
import { SessionApi } from "@cogno/core/api/session-api";
import { TerminalAnimationPort } from "@cogno/core/api/terminal-animation-port";
import { TerminalIpcPort } from "@cogno/core/api/terminal-ipc-port";
import { TerminalMonitorPort } from "@cogno/core/api/terminal-monitor-port";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { TerminalPlacementPort } from "@cogno/core/api/terminal-placement-port";
import { TerminalProcessesPort } from "@cogno/core/api/terminal-processes-port";
import { TerminalSearchApi } from "@cogno/core/api/terminal-search-api";
import { TerminalStatusPort } from "@cogno/core/api/terminal-status-port";
import { ApplicationConfigurationPortAdapterService } from "@cogno/core/infrastructure/config/application-configuration-port.adapter.service";
import { ConfigService, RealConfigService } from "@cogno/core/infrastructure/config/config.service";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { GlobalErrorHandler } from "@cogno/core/infrastructure/error/global-error.handler";
import { ActionKeybindingPort } from "@cogno/core/infrastructure/keybindings/action-keybinding-port";
import { StyleService } from "@cogno/core/infrastructure/theme/style.service";
import { CommandRunnerHostService } from "@cogno/core/session/exec/command-runner-host.service";
import { Filesystem } from "@cogno/core/session/exec/filesystem";
import { FilesystemHostService } from "@cogno/core/session/exec/filesystem-host.service";
import { ActionCatalogAdapterService } from "@cogno/core/workbench/actions/action-catalog.adapter.service";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { ConfigActionsHandler } from "@cogno/core/workbench/actions/config-actions.handler";
import { HookSharingAdapterService } from "@cogno/core/workbench/api-adapters/hook-sharing.adapter.service";
import { NotificationCenterPortAdapterService } from "@cogno/core/workbench/api-adapters/notification-center-port.adapter.service";
import { OpenedHereAdapterService } from "@cogno/core/workbench/api-adapters/opened-here.adapter.service";
import { RemoteShellsAdapterService } from "@cogno/core/workbench/api-adapters/remote-shells.adapter.service";
import { TerminalAnimationAdapterService } from "@cogno/core/workbench/api-adapters/terminal-animation.adapter.service";
import { TerminalGatewayService } from "@cogno/core/workbench/api-adapters/terminal-gateway.service";
import { TerminalIpcAdapterService } from "@cogno/core/workbench/api-adapters/terminal-ipc.adapter.service";
import { TerminalMonitorAdapterService } from "@cogno/core/workbench/api-adapters/terminal-monitor.adapter.service";
import { TerminalNavigatorAdapterService } from "@cogno/core/workbench/api-adapters/terminal-navigator.adapter.service";
import { TerminalPlacementAdapterService } from "@cogno/core/workbench/api-adapters/terminal-placement.adapter.service";
import { TerminalProcessesAdapterService } from "@cogno/core/workbench/api-adapters/terminal-processes.adapter.service";
import { TerminalSearchApiService } from "@cogno/core/workbench/api-adapters/terminal-search-api.service";
import { TerminalStatusAdapterService } from "@cogno/core/workbench/api-adapters/terminal-status.adapter.service";
import { ConfigBootstrapAdapter } from "@cogno/core/workbench/config-bootstrap/config-bootstrap.adapter";
import { ErrorReportingRuntimeService } from "@cogno/core/workbench/error/error-reporting-runtime.service";
import { CliActionService } from "@cogno/core/workbench/external/cli-action.service";
import { CognoMessageAdapterService } from "@cogno/core/workbench/external/cogno-message-adapter.service";
import { RunnableActionsPublisher } from "@cogno/core/workbench/external/runnable-actions-publisher.service";
import { FEATURE_DEFINITIONS } from "@cogno/core/workbench/feature-host/feature-definitions.token";
import { FeatureHost } from "@cogno/core/workbench/feature-host/feature-host";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { PaneLayoutLookup } from "@cogno/core/workbench/grid-list/+state/pane-layout-lookup";
import { PairingService } from "@cogno/core/workbench/hosts/pairing.service";
import { ProfileOffer } from "@cogno/core/workbench/hosts/profile-offer.service";
import { SessionPlacementPublisher } from "@cogno/core/workbench/hosts/session-placement.publisher";
import { ActionKeybindingPortAdapterService } from "@cogno/core/workbench/keybindings/action-keybinding-port.adapter.service";
import { KeybindService } from "@cogno/core/workbench/keybindings/keybind.service";
import { NativeMenuService } from "@cogno/core/workbench/native-menu/native-menu.service";
import { NotificationDispatchService } from "@cogno/core/workbench/notification/+state/notification-dispatch.service";
import { NotificationTargetRuntimeService } from "@cogno/core/workbench/notification/+state/notification-target-runtime.service";
import { SettingsPanelService } from "@cogno/core/workbench/settings/settings-panel.service";
import { SideMenuStatePersistenceService } from "@cogno/core/workbench/side-menu/side-menu-state-persistence.service";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { AutocompleteIssueNotifier } from "@cogno/core/workbench/terminal/+state/autocomplete-issue-notifier";
import { TerminalActionHandlers } from "@cogno/core/workbench/terminal/+state/keybind/terminal-action-handlers";
import { SessionActionHandlers } from "@cogno/core/workbench/terminal/+state/session-action-handlers";
import { TerminalInputDispatcher } from "@cogno/core/workbench/terminal/+state/terminal-input.dispatcher";
import { UpdaterPanelService } from "@cogno/core/workbench/updater/updater-panel.service";
import { WindowService } from "@cogno/core/workbench/window/window.service";
import { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import { WorkspaceShortcutActionService } from "@cogno/core/workbench/workspace/workspace-shortcut-action.service";

import { Logger } from "@cogno/platform/logger";
import { features } from "./features";

export const appConfig: ApplicationConfig = {
  providers: [
    { provide: ErrorHandler, useClass: GlobalErrorHandler },
    { provide: ConfigService, useClass: RealConfigService },
    { provide: CommandRunner, useExisting: CommandRunnerHostService },
    { provide: ActionKeybindingPort, useExisting: ActionKeybindingPortAdapterService },
    { provide: Filesystem, useExisting: FilesystemHostService },
    { provide: ActionCatalog, useExisting: ActionCatalogAdapterService },
    { provide: ActionDispatcher, useExisting: ActionCatalogAdapterService },
    {
      provide: ApplicationConfigurationPort,
      useExisting: ApplicationConfigurationPortAdapterService,
    },
    { provide: FEATURE_DEFINITIONS, useValue: features },
    { provide: NotificationCenterPort, useExisting: NotificationCenterPortAdapterService },
    { provide: SessionApi, useExisting: TerminalGatewayService },
    { provide: TerminalSearchApi, useExisting: TerminalSearchApiService },
    { provide: PaneLayoutLookup, useExisting: GridListService },
    { provide: TerminalMonitorPort, useExisting: TerminalMonitorAdapterService },
    { provide: TerminalAnimationPort, useExisting: TerminalAnimationAdapterService },
    { provide: TerminalStatusPort, useExisting: TerminalStatusAdapterService },
    { provide: TerminalNavigator, useExisting: TerminalNavigatorAdapterService },
    { provide: TerminalPlacementPort, useExisting: TerminalPlacementAdapterService },
    { provide: TerminalProcessesPort, useExisting: TerminalProcessesAdapterService },
    { provide: TerminalIpcPort, useExisting: TerminalIpcAdapterService },
    { provide: RemoteShellsPort, useExisting: RemoteShellsAdapterService },
    { provide: OpenedHerePort, useExisting: OpenedHereAdapterService },
    { provide: HookSharingPort, useExisting: HookSharingAdapterService },
    { provide: PairingPort, useExisting: PairingService },
    provideZonelessChangeDetection(),
    provideEnvironmentInitializer(() => {
      void Logger.initialize();
      inject(StyleService);
      // The feature-host's declaration phase: whole-set validation, then the
      // migrations and path adapters that must exist before the config is read.
      inject(FeatureHost);
      // The config-load orchestrator: applies shell defaults, writes the shell
      // integration and turns diagnostics into notifications. Must exist before
      // WindowService publishes InitConfigCommand.
      inject(ConfigBootstrapAdapter);
      // Instantiate the config actions handler so it listens.
      inject(ConfigActionsHandler);
      // The central terminal-action handlers: construct so they
      // register on ActionHandlers and the ActionFired subscription is live.
      inject(TerminalActionHandlers);
      // The session-scoped keybinding actions (autocomplete/history/cycle),
      // dispatched to the focused session.
      inject(SessionActionHandlers);
      // Routes bus messages addressed to a session onto its host.
      inject(TerminalInputDispatcher);
      // Autocomplete failures become notifications from the first session on.
      inject(AutocompleteIssueNotifier);
      inject(ErrorReportingRuntimeService).initialize();

      const injector = inject(Injector);
      setTimeout(() => {
        // Each service on its own: one that fails to construct must not take
        // the rest with it (the WindowService below is what loads the config
        // and opens the first terminal).
        const eager = (service: ProviderToken<unknown>) => {
          try {
            injector.get(service);
          } catch (error) {
            ErrorReporter.reportException({
              error,
              handled: true,
              notify: true,
              source: "app.config",
              context: { operation: "eager-service", service: String(service) },
            });
          }
        };
        eager(NotificationDispatchService);
        eager(NotificationTargetRuntimeService);
        eager(WorkspaceHostApplicationService);
        eager(KeybindService);
        eager(CliActionService);
        eager(CognoMessageAdapterService);
        eager(RunnableActionsPublisher);
        eager(NativeMenuService);
        eager(SettingsPanelService);
        eager(UpdaterPanelService);
        eager(WindowService);
        eager(SideMenuStatePersistenceService);
        eager(TerminalSearchApiService);
        eager(WorkspaceShortcutActionService);
        eager(SessionPlacementPublisher);
        eager(ProfileOffer);

        // Construct the tab-list so its actions register, then verify every core
        // action has a handler (a catalog action nothing handles is a bug).
        eager(TabListService);
        const unhandledActions = injector.get(ActionHandlers).unhandledCoreActions();
        if (unhandledActions.length > 0) {
          ErrorReporter.reportException({
            error: new Error(`Core actions without a handler: ${unhandledActions.join(", ")}`),
            handled: true,
            source: "app.config",
            context: { operation: "action-handler-coverage" },
          });
        }
      }, 0);
    }),
  ],
};
