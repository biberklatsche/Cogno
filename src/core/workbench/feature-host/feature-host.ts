import { DestroyRef, Inject, Injectable, Type } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import {
  actionsOf,
  configPathOf,
  FeatureCodeContract,
  FeatureManifestContract,
  NotificationSourceContract,
  readFeatureConfig,
} from "@cogno/core/api/contributions";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { shellDefinitions } from "@cogno/core/session/shells/shell-definitions";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import { ActionNameRegistry } from "@cogno/core/workbench/actions/action-name-registry";
import {
  SideMenuFeatureDefinition,
  sideMenuDefinitionOf,
} from "@cogno/core/workbench/side-menu/+state/side-menu-feature-definitions";
import { FeatureModeContract } from "@cogno/shared/domain";
import { BehaviorSubject, Observable } from "rxjs";
import { ActionFeatureRegistrar } from "./action-feature-registrar";
import { FEATURES } from "./feature-definitions.token";
import { FeatureContributionRegistrar, FeatureReconciler } from "./feature-reconciler";
import { SideMenuFeatureRegistrar } from "./side-menu-feature-registrar";

/**
 * The one service that handles features (ARCHITECTURE.md 6.1). Its declaration
 * phase runs first: before the config that holds `mode` is read, it checks the
 * whole feature set for the errors a single manifest cannot catch - duplicate
 * ids, duplicate settings keys, duplicate action names - and only then
 * registers what must be known independent of mode (the actions). A conflict
 * is a programming error: the host registers nothing, the app starts with an
 * empty feature set, and the reasons are kept for the start-up message.
 *
 * Its activation phase then reconciles each feature's status against the mode
 * the config wants and re-reconciles on every config change (hot-reload). The
 * mode is read at `feature.<key>`, the key the manifest names for its settings.
 */
@Injectable({ providedIn: "root" })
export class FeatureHost {
  private readonly declarationConflicts: ReadonlyArray<string>;
  private reconciler?: FeatureReconciler;
  private readonly reconciled$$ = new BehaviorSubject<void>(undefined);

  constructor(
    @Inject(FEATURES)
    private readonly features: ReadonlyArray<FeatureCodeContract>,
    private readonly actionNameRegistry: ActionNameRegistry,
    private readonly sideMenuRegistrar: SideMenuFeatureRegistrar,
    private readonly actionRegistrar: ActionFeatureRegistrar,
    private readonly applicationConfigurationPort: ApplicationConfigurationPort,
    private readonly destroyRef: DestroyRef,
  ) {
    this.declarationConflicts = findDeclarationConflicts(this.getManifests(), (actionName) =>
      this.actionNameRegistry.has(actionName),
    );
    if (this.declarationConflicts.length > 0) {
      reportDeclarationConflicts(this.declarationConflicts);
      return;
    }
    this.actionNameRegistry.register(this.getManifests().flatMap(actionsOf));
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
    const registrars = [this.sideMenuRegistrar, this.actionRegistrar];
    return {
      register: (feature) => {
        for (const registrar of registrars) registrar.register(feature);
      },
      unregister: (feature) => {
        // Each takes its own part back, also when the one before it throws.
        try {
          this.actionRegistrar.unregister(feature);
        } finally {
          this.sideMenuRegistrar.unregister(feature);
        }
      },
    };
  }

  /**
   * The features' side-menu entries, ordered - for the native menu. None
   * when the feature set did not start: the menu must not offer its panels.
   */
  getSideMenuFeatureDefinitions(): ReadonlyArray<SideMenuFeatureDefinition> {
    if (this.declarationConflicts.length > 0) return [];
    return this.features.map(sideMenuDefinitionOf).sort((left, right) => left.order - right.order);
  }

  /** The features' manifests - for config bootstrap: the schema and defaults of `feature`. */
  getManifests(): ReadonlyArray<FeatureManifestContract> {
    return this.features.map((feature) => feature.manifest);
  }

  /** The settings blocks of the features that are active now - for the settings panel. */
  getActiveSettingsBlocks(): ReadonlyArray<PlacedSettingsBlock> {
    return this.features
      .filter((feature) => this.reconciler?.statusOf(feature.manifest.id) === "active")
      .flatMap((feature) =>
        (feature.settingsBlocks ?? []).map((component) => ({
          configPath: configPathOf(feature.manifest),
          component,
        })),
      );
  }

  /** The features' notification sources - for config bootstrap and the settings page. */
  getNotificationSources(): ReadonlyArray<NotificationSourceContract> {
    return this.getManifests().flatMap((manifest) => manifest.notificationSources ?? []);
  }

  /** The available shells' support descriptors - for config bootstrap. */
  getShellSupportDefinitions(): ReadonlyArray<ShellSupportDefinitionContract> {
    return shellDefinitions.map((shell) => shell.support);
  }

  /**
   * Emits after every reconciliation, and at once with the current state - for
   * whoever reports which feature actions have a handler now.
   */
  get reconciled$(): Observable<void> {
    return this.reconciled$$.asObservable();
  }

  private startActivation(): void {
    this.applicationConfigurationPort.configuration$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.reconciler?.reconcile();
        this.reconciled$$.next();
      });
  }

  /** The mode a feature is configured for, else the one its manifest starts with. */
  private desiredModeOf(feature: FeatureCodeContract): FeatureModeContract {
    const mode = readFeatureConfig(
      this.applicationConfigurationPort.getConfiguration(),
      feature.manifest.settings.key,
    )?.["mode"];
    return mode === "on" || mode === "off" ? mode : feature.manifest.mode;
  }
}

/** A feature's settings block, with the config path it stands under. */
export interface PlacedSettingsBlock {
  readonly configPath: string;
  readonly component: Type<unknown>;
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
 * "Cannot fail" holds for a single manifest, never for the set.
 */
function findDeclarationConflicts(
  manifests: ReadonlyArray<FeatureManifestContract>,
  isCoreAction: (actionName: string) => boolean,
): ReadonlyArray<string> {
  const actionNames = manifests.flatMap((manifest) =>
    actionsOf(manifest).map((action) => action.name),
  );
  return [
    ...findDuplicates(
      manifests.map((manifest) => manifest.id),
      (id) => `Feature declared twice: ${id}`,
    ),
    ...findDuplicates(
      manifests.map((manifest) => manifest.settings.key),
      (key) => `Settings key declared by two features: ${key}`,
    ),
    ...findDuplicates(
      actionNames,
      (actionName) => `Action declared by two features: ${actionName}`,
    ),
    ...actionNames
      .filter(isCoreAction)
      .map((actionName) => `Action of a feature is already one of Cogno's: ${actionName}`),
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
