import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import {
  describeSettings,
  SettingDescriptor,
} from "@cogno/core/infrastructure/config/config-schema-walker";
import { platformSettingOverrides } from "@cogno/core/infrastructure/config/models/default-config-values";

/** The setting the themes are chosen with. */
export const THEME_KEY = "color.theme";

/**
 * The descriptors per schema: the panel is created on every open, the schema
 * once per app, so walking it again would find the same settings.
 */
const descriptorsBySchema = new WeakMap<object, ReadonlyArray<SettingDescriptor>>();

/** Every setting of the config's schema, as the settings panel and `cogno mcp` show it. */
export function settingDescriptors(config: ConfigService): ReadonlyArray<SettingDescriptor> {
  let descriptors = descriptorsBySchema.get(config.schema);
  if (!descriptors) {
    descriptors = describeSettings(config.schema.shape, {
      defaults: config.defaultSettings,
      platformOverrides: platformSettingOverrides,
    });
    descriptorsBySchema.set(config.schema, descriptors);
  }
  return descriptors;
}
