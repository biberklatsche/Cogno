import { Config } from "./models/config";

/**
 * Writes the initial user config as a compact overrides file: only what
 * differs from the defaults.
 */
export class InitialConfigOverridesWriter {
  public static toDotString(settings: Config, defaultSettings: Config): string {
    const lines = InitialConfigOverridesWriter.toDotProperties(
      InitialConfigOverridesWriter.extractOverrides(settings, defaultSettings),
    );
    return lines.join("\n") + (lines.length ? "\n" : "");
  }

  private static extractOverrides(
    settings: unknown,
    defaultSettings: unknown,
  ): Record<string, unknown> {
    const overrides = InitialConfigOverridesWriter.extractOverrideValue(settings, defaultSettings);
    return InitialConfigOverridesWriter.isPlainObject(overrides) ? overrides : {};
  }

  private static extractOverrideValue(settings: unknown, defaultSettings: unknown): unknown {
    if (Array.isArray(settings)) {
      return InitialConfigOverridesWriter.areArraysEqual(settings, defaultSettings)
        ? undefined
        : settings;
    }

    if (InitialConfigOverridesWriter.isPlainObject(settings)) {
      const defaultObject = InitialConfigOverridesWriter.isPlainObject(defaultSettings)
        ? defaultSettings
        : {};
      const overrideEntries = Object.entries(settings)
        .map(
          ([configKey, configValue]) =>
            [
              configKey,
              configKey === "keybind"
                ? InitialConfigOverridesWriter.addedKeybinds(configValue, defaultObject[configKey])
                : InitialConfigOverridesWriter.extractOverrideValue(
                    configValue,
                    defaultObject[configKey],
                  ),
            ] as const,
        )
        .filter(([, overrideValue]) => overrideValue !== undefined);

      return overrideEntries.length > 0 ? Object.fromEntries(overrideEntries) : undefined;
    }

    return Object.is(settings, defaultSettings) ? undefined : settings;
  }

  /**
   * Keybind lines add to the defaults when the file is read, so only the lines
   * after the defaults are the user's. A list that does not start with the
   * defaults is written whole.
   */
  private static addedKeybinds(settings: unknown, defaultSettings: unknown): unknown {
    if (!Array.isArray(settings)) return undefined;
    if (!Array.isArray(defaultSettings)) return settings;
    const startsWithDefaults = defaultSettings.every((line, index) => settings[index] === line);
    if (!startsWithDefaults) return settings;
    const added = settings.slice(defaultSettings.length);
    return added.length > 0 ? added : undefined;
  }

  private static areArraysEqual(
    settings: ReadonlyArray<unknown>,
    defaultSettings: unknown,
  ): boolean {
    if (!Array.isArray(defaultSettings) || settings.length !== defaultSettings.length) {
      return false;
    }

    return settings.every((entry, index) =>
      InitialConfigOverridesWriter.areValuesEqual(entry, defaultSettings[index]),
    );
  }

  private static areValuesEqual(leftValue: unknown, rightValue: unknown): boolean {
    if (Array.isArray(leftValue)) {
      return InitialConfigOverridesWriter.areArraysEqual(leftValue, rightValue);
    }

    if (InitialConfigOverridesWriter.isPlainObject(leftValue)) {
      if (!InitialConfigOverridesWriter.isPlainObject(rightValue)) {
        return false;
      }

      const leftEntries = Object.entries(leftValue);
      const rightEntries = Object.entries(rightValue);
      if (leftEntries.length !== rightEntries.length) {
        return false;
      }

      return leftEntries.every(([configKey, configValue]) =>
        InitialConfigOverridesWriter.areValuesEqual(configValue, rightValue[configKey]),
      );
    }

    return Object.is(leftValue, rightValue);
  }

  private static isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  private static renderValue(value: unknown): string {
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return JSON.stringify(value);
  }

  /** One value as it stands after `key = ` in the file; a list as `[a,b]`. */
  static renderDotValue(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map((item) => InitialConfigOverridesWriter.renderValue(item)).join(",")}]`;
    }
    return InitialConfigOverridesWriter.renderValue(value);
  }

  private static toDotProperties(obj: Record<string, unknown>, prefix: string = ""): string[] {
    const lines: string[] = [];

    for (const configKey of Object.keys(obj).sort()) {
      const configValue = obj[configKey];
      const key = prefix ? `${prefix}.${configKey}` : configKey;

      if (InitialConfigOverridesWriter.isPlainObject(configValue)) {
        lines.push(...InitialConfigOverridesWriter.toDotProperties(configValue, key));
      } else if (Array.isArray(configValue)) {
        if (key === "keybind") {
          // Keybinds are output on multiple lines
          for (const item of configValue) {
            lines.push(`${key} = ${InitialConfigOverridesWriter.renderValue(item)}`);
          }
        } else {
          // Other arrays as comma-separated list
          const items = configValue.map((item) => InitialConfigOverridesWriter.renderValue(item));
          lines.push(`${key} = [${items.join(",")}]`);
        }
      } else {
        lines.push(`${key} = ${InitialConfigOverridesWriter.renderValue(configValue)}`);
      }
    }
    return lines;
  }
}
