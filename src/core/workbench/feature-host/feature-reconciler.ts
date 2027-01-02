import { FeatureCodeContract } from "@cogno/core/api/contributions";
import { FeatureModeContract } from "@cogno/shared/domain";

/**
 * A feature's runtime status (ARCHITECTURE.md 6.1). `failed` means registering
 * its contributions threw; it stays failed until the app restarts.
 */
type FeatureRuntimeStatus = "inactive" | "active" | "failed";

/**
 * Where a feature's contributions are announced and withdrawn. The consumers
 * (the side menu, the action handlers) live behind this so the reconciler
 * stays pure. Registering can throw: it runs the feature's own code.
 */
export interface FeatureContributionRegistrar {
  register(feature: FeatureCodeContract): void;
  unregister(feature: FeatureCodeContract): void;
}

/**
 * Reconciles each feature's actual status against the mode the config wants,
 * following the transition rules of ARCHITECTURE.md 6.1: all-or-nothing
 * activation with rollback, deactivation that always ends in `inactive`,
 * `failed` as an end-state, and a status that is never persisted. A feature
 * stands alone: none waits for another. It runs synchronously: registering is
 * synchronous, so no change can come in between.
 */
export class FeatureReconciler {
  private readonly status = new Map<string, FeatureRuntimeStatus>();

  constructor(
    private readonly features: ReadonlyArray<FeatureCodeContract>,
    private readonly registrar: FeatureContributionRegistrar,
    private readonly desiredModeOf: (feature: FeatureCodeContract) => FeatureModeContract,
    private readonly reportError: (featureId: string, error: unknown) => void = () => {},
  ) {
    for (const feature of features) {
      this.status.set(feature.manifest.id, "inactive");
    }
  }

  statusOf(featureId: string): FeatureRuntimeStatus {
    return this.status.get(featureId) ?? "inactive";
  }

  /** Brings every feature in line with the wanted modes. */
  reconcile(): void {
    for (const feature of this.features) {
      const status = this.statusOf(feature.manifest.id);
      const wanted = this.desiredModeOf(feature);
      if (wanted === "on" && status === "inactive") {
        this.activate(feature);
      } else if (wanted === "off" && status === "active") {
        this.deactivate(feature);
      }
    }
  }

  /** Rule 1: register the contributions; on throw, roll back and fail. */
  private activate(feature: FeatureCodeContract): void {
    try {
      this.registrar.register(feature);
      this.status.set(feature.manifest.id, "active");
    } catch (error) {
      this.reportError(feature.manifest.id, error);
      // The way out runs the feature's code as well: it must not stop the others.
      try {
        this.registrar.unregister(feature);
      } catch (rollbackError) {
        this.reportError(feature.manifest.id, rollbackError);
      }
      this.status.set(feature.manifest.id, "failed");
    }
  }

  /**
   * Rule 2: unregister the contributions. Ends `inactive` even when the
   * feature's own code throws on the way out (its lifecycle is told `off`).
   */
  private deactivate(feature: FeatureCodeContract): void {
    try {
      this.registrar.unregister(feature);
    } catch (error) {
      this.reportError(feature.manifest.id, error);
    }
    this.status.set(feature.manifest.id, "inactive");
  }
}
