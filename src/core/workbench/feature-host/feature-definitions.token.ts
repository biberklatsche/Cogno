import { InjectionToken } from "@angular/core";
import { FeatureCodeContract } from "@cogno/core/api/contributions";

/**
 * The application's features, each with its manifest and its code, handed to
 * the feature-host at startup. `bootstrap/` loads them from its list of
 * manifests; the host reads them and never learns where they came from.
 */
export const FEATURES = new InjectionToken<ReadonlyArray<FeatureCodeContract>>("FEATURES");
