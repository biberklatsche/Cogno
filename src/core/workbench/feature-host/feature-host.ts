import { DestroyRef, Inject, Injectable, Type } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import {
  ApplicationSettingsExtensionContract,
  FeatureDefinition,
  NotificationSourceContract,
} from "@cogno/core/api/contributions";
import { DatabaseMigrationService } from "@cogno/core/infrastructure/database/database-migration.service";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { shellDefinitions } from "@cogno/core/session/shells/shell-definitions";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import { ActionNameRegistry } from "@cogno/core/workbench/actions/action-name-registry";
import { ActionName } from "@cogno/core/workbench/bus/action.models";
import { SideMenuFeatureDefinition } from "@cogno/core/workbench/side-menu/+state/side-menu-feature-definitions";
import { FeatureModeContract } from "@cogno/shared/domain";
import { BehaviorSubject, Observable } from "rxjs";
import { readFeatureConfig } from "./feature-config";
import { FEATURE_DEFINITIONS } from "./feature-definitions.token";
import { FeatureContributionRegistrar, FeatureReconciler } from "./feature-reconciler";
import { NotificationChannelFeatureRegistrar } from "./notification-channel-feature-registrar";
import { SideMenuFeatureRegistrar } from "./side-menu-feature-registrar";

/**
 * The one service that handles features (ARCHITECTURE.md 6.1). Its declaration
 * phase runs first: before the config that holds `mode` is read, it checks the
 * whole feature set for the errors a single declaration cannot catch -
 * duplicate ids, unknown or cyclic `requires`, colliding settings paths,
 * duplicate action names - and only then registers what must be known
 * independent of mode (schema migrations, shell path adapters). A conflict is a
 * programming error: the host registers nothing, the app starts with an empty
 * feature set, and the reasons are kept for the start-up message.
 *
 * Its activation phase then reconciles each feature's status against the mode
 * the config wants and re-reconciles on every config change (hot-reload). The
 * mode is read through the feature's existing `configPath`, whose key is not
 * always the feature id (coding-agents -> feature.coding_agents, and so on).
 */
@Injectable({ providedIn: "root" })
export class FeatureHost {
  private readonly declarationConflicts: ReadonlyArray<string>;
  private reconciler?: FeatureReconciler;
  private readonly reconciled$$ = new BehaviorSubject<void>(undefined);
  private featureActionOwners?: ReadonlyMap<ActionName, string>;

  constructor(
    @Inject(FEATURE_DEFINITIONS)
    private readonly features: ReadonlyArray<FeatureDefinition<ActionName>>,
    private readonly databaseMigrationService: DatabaseMigrationService,
    private readonly actionNameRegistry: ActionNameRegistry,
    private readonly sideMenuRegistrar: SideMenuFeatureRegistrar,
    private readonly notificationChannelRegistrar: NotificationChannelFeatureRegistrar,
    private readonly applicationConfigurationPort: ApplicationConfigurationPort,
    private readonly destroyRef: DestroyRef,
  ) {
    this.declarationConflicts = findDeclarationConflicts(this.features);
    if (this.declarationConflicts.length > 0) {
      reportDeclarationConflicts(this.declarationConflicts);
      return;
    }
    this.declare();
    this.reconciler = new FeatureReconciler(
      this.features,
      this.contributionRegistrar(),
      (feature) => this.desiredModeOf(feature),
      (featureId, error) => reportActivationError(featureId, error),
    );
    this.startActivation();
  }

  /** Fans a feature's activation out to every contribution consumer. */
  private contributionRegistrar(): FeatureContributionRegistrar {
    const registrars = [this.sideMenuRegistrar, this.notificationChannelRegistrar];
    return {
      register: (feature) => {
        for (const registrar of registrars) registrar.register(feature);
      },
      unregister: (feature) => {
        for (const registrar of [...registrars].reverse()) registrar.unregister(feature);
      },
    };
  }

  /**
   * The features' side-menu contributions, ordered - for the native menu. None
   * when the feature set did not start: the menu must not offer its panels.
   */
  getSideMenuFeatureDefinitions(): ReadonlyArray<SideMenuFeatureDefinition> {
    if (this.declarationConflicts.length > 0) return [];
    return this.features
      .flatMap((feature) => feature.sideMenu ?? [])
      .slice()
      .sort((left, right) => left.order - right.order);
  }

  /** The features' settings extensions - for config bootstrap. */
  getSettingsExtensions(): ReadonlyArray<ApplicationSettingsExtensionContract> {
    return this.features.flatMap((feature) => (feature.settings ? [feature.settings] : []));
  }

  /** The settings blocks of the features that are active now - for the settings panel. */
  getActiveSettingsBlocks(): ReadonlyArray<PlacedSettingsBlock> {
    return this.features
      .filter((feature) => this.reconciler?.statusOf(feature.id) === "active")
      .flatMap((feature) => {
        const configPath = configPathOf(feature);
        return configPath
          ? (feature.settingsBlocks ?? []).map((component) => ({ configPath, component }))
          : [];
      });
  }

  /** The features' notification sources - for config bootstrap and the settings page. */
  getNotificationSources(): ReadonlyArray<NotificationSourceContract> {
    return this.features.flatMap((feature) => feature.notificationSources ?? []);
  }

  /** The available shells' support descriptors - for config bootstrap. */
  getShellSupportDefinitions(): ReadonlyArray<ShellSupportDefinitionContract> {
    return shellDefinitions.map((shell) => shell.support);
  }

  /**
   * True when the feature that declared `actionName` is currently active - for
   * classifying a CLI/HTTP action as dispatched vs "not active". A
   * core action (not declared by any feature) is not covered here.
   */
  isActionActive(actionName: ActionName): boolean {
    const featureId = this.featureIdByActionName().get(actionName);
    if (!featureId) {
      return false;
    }
    return this.reconciler?.statusOf(featureId) === "active";
  }

  private featureIdByActionName(): ReadonlyMap<ActionName, string> {
    if (!this.featureActionOwners) {
      const owners = new Map<ActionName, string>();
      for (const feature of this.features) {
        for (const definition of feature.sideMenu ?? []) {
          owners.set(definition.actionName, feature.id);
        }
        for (const action of feature.actions ?? []) {
          owners.set(action.actionName, feature.id);
        }
      }
      this.featureActionOwners = owners;
    }
    return this.featureActionOwners;
  }

  /**
   * Emits after every reconciliation, and at once with the current state - for
   * whoever reports which feature actions are active.
   */
  get reconciled$(): Observable<void> {
    return this.reconciled$$.asObservable();
  }

  private declare(): void {
    this.databaseMigrationService.registerFeatureMigrations(
      this.features.flatMap((feature) => feature.migrations ?? []),
    );
    this.actionNameRegistry.register(
      this.features.flatMap((feature) => [
        ...(feature.sideMenu ?? []).map((definition) => definition.actionName),
        ...(feature.actions ?? []).map((action) => action.actionName),
      ]),
    );
  }

  private startActivation(): void {
    this.applicationConfigurationPort.configuration$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.reconciler?.reconcile();
        this.reconciled$$.next();
      });
  }

  /**
   * The mode a feature is configured for: for a side-menu feature, read from
   * its `configPath` (whose key differs from the id for several features);
   * otherwise the feature's declared default.
   */
  private desiredModeOf(feature: FeatureDefinition<ActionName>): FeatureModeContract {
    const configPath = configPathOf(feature);
    if (!configPath) {
      return feature.mode;
    }
    const mode = readFeatureConfig(
      this.applicationConfigurationPort.getConfiguration(),
      configPath,
    )?.["mode"];
    return mode === "on" || mode === "off" ? mode : feature.mode;
  }
}

/** A feature's settings block, with the config path it stands under. */
export interface PlacedSettingsBlock {
  readonly configPath: string;
  readonly component: Type<unknown>;
}

/** Where a feature's settings live: under its side menu's config path. */
function configPathOf(feature: FeatureDefinition<ActionName>): string | undefined {
  return feature.sideMenu?.[0]?.configPath;
}

/** A conflict is a programming error: Cogno starts without features and says why. */
function reportDeclarationConflicts(conflicts: ReadonlyArray<string>): void {
  ErrorReporter.reportWarning({
    message: ["The features could not be started; Cogno runs without them.", ...conflicts].join(
      "\n",
    ),
    notify: true,
    source: "FeatureHost",
  });
}

function reportActivationError(featureId: string, error: unknown): void {
  ErrorReporter.reportException({
    error,
    handled: true,
    source: "FeatureHost",
    context: { operation: "activate", featureId },
  });
}

/**
 * Every reason the feature set as a whole is invalid, each as its own message.
 * "Cannot fail" holds for a single declaration, never for the set.
 */
function findDeclarationConflicts(
  features: ReadonlyArray<FeatureDefinition<ActionName>>,
): ReadonlyArray<string> {
  return [
    ...findDuplicates(
      features.map((feature) => feature.id),
      (id) => `Feature declared twice: ${id}`,
    ),
    ...findUnknownRequires(features),
    ...findRequiresCycles(features),
    ...findDuplicates(
      features.flatMap((feature) => Object.keys(feature.settings?.schemaShape ?? {})),
      (path) => `Settings path declared by two features: ${path}`,
    ),
    ...findDuplicates(
      features.flatMap((feature) => (feature.actions ?? []).map((action) => action.actionName)),
      (actionName) => `Action declared by two features: ${actionName}`,
    ),
  ];
}

function findDuplicates(ids: ReadonlyArray<string>, message: (id: string) => string): string[] {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      duplicated.add(id);
    }
    seen.add(id);
  }
  return [...duplicated].map(message);
}

function findUnknownRequires(features: ReadonlyArray<FeatureDefinition<ActionName>>): string[] {
  const ids = new Set(features.map((feature) => feature.id));
  const conflicts: string[] = [];
  for (const feature of features) {
    for (const required of feature.requires ?? []) {
      if (!ids.has(required)) {
        conflicts.push(`Feature "${feature.id}" requires unknown feature: ${required}`);
      }
    }
  }
  return conflicts;
}

function findRequiresCycles(features: ReadonlyArray<FeatureDefinition<ActionName>>): string[] {
  const requiresById = new Map(
    features.map((feature) => [feature.id, feature.requires ?? []] as const),
  );
  const visiting = new Set<string>();
  const settled = new Set<string>();
  const cycles: string[] = [];

  const walk = (id: string, path: ReadonlyArray<string>): void => {
    if (settled.has(id)) {
      return;
    }
    if (visiting.has(id)) {
      const cycleStart = path.indexOf(id);
      cycles.push(`Cyclic requires: ${[...path.slice(cycleStart), id].join(" -> ")}`);
      return;
    }
    visiting.add(id);
    for (const required of requiresById.get(id) ?? []) {
      // Unknown requires are reported separately; ignore them here.
      if (requiresById.has(required)) {
        walk(required, [...path, id]);
      }
    }
    visiting.delete(id);
    settled.add(id);
  };

  for (const feature of features) {
    walk(feature.id, []);
  }
  // The same cycle can be found from several entry points; report each once.
  return [...new Set(cycles)];
}
