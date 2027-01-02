import { Type } from "@angular/core";
import { FeatureModeContract } from "@cogno/shared/domain";
import { ApplicationSettingsExtensionContract } from "./application-settings-extension";
import { NotificationSourceContract } from "./notification-source";
import { SideMenuFeatureDefinitionContract } from "./side-menu-feature-definition";

/**
 * An action a feature declares. The name is known from the declaration phase
 * on (so CLI, HTTP and the palette can offer it); the handler is registered
 * when the feature is activated.
 */
interface FeatureActionContract<TActionName = string> {
  readonly actionName: TActionName;
}

/**
 * Everything a feature contributes to the application. One optional field
 * per extension point; the app collects the definitions listed in
 * `app/features.ts` and wires each field to its consumer.
 */
export interface FeatureDefinition<TActionName = string> {
  readonly id: string;
  /**
   * The feature's default mode; the config's `feature.<id>.mode` overrides it.
   * Every feature has one - what has no mode lives in `core/` (ARCHITECTURE.md
   * decision 4).
   */
  readonly mode: FeatureModeContract;
  /** Action names the feature owns; known from declaration, handled on activation. */
  readonly actions?: ReadonlyArray<FeatureActionContract<TActionName>>;
  /** Side-menu entries with panel component and lifecycle. */
  readonly sideMenu?: ReadonlyArray<SideMenuFeatureDefinitionContract<TActionName>>;
  /** Zod schema extension and defaults for the configuration reader. */
  readonly settings?: ApplicationSettingsExtensionContract;
  /**
   * Components for what the feature changes elsewhere, which the settings
   * panel cannot render from the schema. The panel shows them below the
   * settings of the feature's side menu (its `configPath`), while the
   * feature is active. A block lives for one opening of the settings: it is
   * created when the settings open and ends when they close, also while its
   * settings are out of view (another section, a search).
   */
  readonly settingsBlocks?: ReadonlyArray<Type<unknown>>;
  /** What the feature notifies about; core composes `notification.source.<id>` from it. */
  readonly notificationSources?: ReadonlyArray<NotificationSourceContract>;
}
