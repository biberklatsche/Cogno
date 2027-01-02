import type { Injector, Type } from "@angular/core";
import type { ActionContextContract } from "@cogno/shared/domain";
import type { FeatureManifestContract } from "./feature-manifest";
import type { SideMenuFeatureHandleContract } from "./side-menu-feature-handle";
import type { SideMenuFeatureLifecycleContract } from "./side-menu-feature-lifecycle";

/** What an action of a feature does. `false` says it did nothing, so a `performable` key goes on. */
type FeatureActionHandlerContract = (
  context: ActionContextContract,
  // biome-ignore lint/suspicious/noConfusingVoidType: A handler's void result means the action was performed.
) => boolean | void;

/** Builds the handler of an action when the feature is switched on. */
type FeatureActionHandlerFactory = (injector: Injector) => FeatureActionHandlerContract;

/** The panel of a feature: its component, loaded when it is first shown, and its lifecycle. */
interface FeaturePanelCodeContract {
  readonly component: Type<unknown> | (() => Promise<Type<unknown>>);
  readonly createLifecycle?: (
    injector: Injector,
    sideMenuFeatureHandle: SideMenuFeatureHandleContract,
  ) => SideMenuFeatureLifecycleContract;
}

/** What a feature does, with the manifest it belongs to. */
export interface FeatureCodeContract {
  readonly manifest: FeatureManifestContract;
  readonly panel?: FeaturePanelCodeContract;
  readonly actions?: Readonly<Record<string, FeatureActionHandlerFactory>>;
  /**
   * Components for what the feature changes elsewhere, which the settings
   * panel cannot render from the schema. The panel shows them below the
   * feature's settings while the feature is active. A block lives for one
   * opening of the settings.
   */
  readonly settingsBlocks?: ReadonlyArray<Type<unknown>>;
}

type ActionNamesOf<TManifest> = TManifest extends {
  readonly actions: ReadonlyArray<{ readonly name: infer TName extends string }>;
}
  ? TName
  : never;

/** What the code of a manifest has to bring: a panel for a panel, a handler for every action. */
type FeatureImplementationOf<TManifest extends FeatureManifestContract> = Pick<
  FeatureCodeContract,
  "settingsBlocks"
> &
  (TManifest extends { readonly panel: object }
    ? { readonly panel: FeaturePanelCodeContract }
    : { readonly panel?: never }) &
  ([ActionNamesOf<TManifest>] extends [never]
    ? { readonly actions?: never }
    : {
        readonly actions: Readonly<Record<ActionNamesOf<TManifest>, FeatureActionHandlerFactory>>;
      });

/**
 * One feature in the application's list: its manifest, and how its code is
 * loaded. The app loads the code once, at its start; the generators read the
 * manifest and never load it.
 */
export interface FeatureEntryContract {
  readonly manifest: FeatureManifestContract;
  readonly code: () => Promise<FeatureCodeContract>;
}

/** Gives a manifest its code. A missing handler or panel does not compile. */
export function implementFeature<TManifest extends FeatureManifestContract>(
  manifest: TManifest,
  implementation: FeatureImplementationOf<TManifest>,
): FeatureCodeContract {
  return { manifest, ...implementation };
}
