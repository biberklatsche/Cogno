import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NotificationSourceContract } from "@cogno/core/api/contributions";
import { FeatureManifestContract } from "@cogno/core/api/contributions/feature-manifest";
import { CliConfigOverrides } from "@cogno/platform/cli-config-overrides";
import { DefaultConfig } from "@cogno/platform/default-config";
import { Fs } from "@cogno/platform/fs";
import { Logger } from "@cogno/platform/logger";
import { OsPlatform } from "@cogno/platform/os";
import { Paths } from "@cogno/platform/path";
import { BehaviorSubject, filter, Observable, Subscription } from "rxjs";
import { z } from "zod";
import { Environment } from "../environment/environment";
import { ErrorReporter } from "../error/error-reporter";
import { ConfigDiagnostic, ConfigMapper } from "./config.mapper";
import { ConfigLineEditor } from "./config-line-editor";
import { createConfigSchema } from "./config-schema";
import { composeDefaultSettings, DefaultTree } from "./default-settings";
import { InitialConfigOverridesWriter } from "./initial-config-overrides.writer";
import { Config } from "./models/config";
import { PromptSegment } from "./models/prompt-config";
import { ShellProfile } from "./models/shell-config";
import { defaultTheme, themeById, themeSettings } from "./themes";

export interface ShellProfileEntry {
  readonly name: string;
  readonly profile: ShellProfile;
  readonly isDefault: boolean;
}

/**
 * What the configuration needs from layers it must not know about.
 *
 * The reader knows the file, the schema and the watch; it knows nothing about
 * shells, actions or notifications. Whoever composes the application fills
 * these in (ARCHITECTURE.md 2.1: infrastructure knows neither a session nor
 * the layout).
 */
export interface ConfigLoadOptions {
  /** The features' manifests; `feature` is built from them, schema and defaults. */
  readonly features: ReadonlyArray<FeatureManifestContract>;
  /** The notification sources, core's and the features'; `notification.source` is built from them. */
  readonly notificationSources: ReadonlyArray<NotificationSourceContract>;
  /**
   * Runs when there is no config file yet, on a copy of the defaults, before
   * the file is written: the user's first-start answers go into it. Until it
   * resolves, nothing is written.
   */
  readonly firstStart?: (config: Config) => Promise<void>;
  /**
   * Fills in values that have to exist before the file is written - today the
   * shell profiles, when there are none. Returns true when it changed the
   * config; then the file is written and read again.
   */
  readonly completeDefaults?: (config: Config) => Promise<boolean>;
  /** Runs after the config was read and before the file watch starts. */
  readonly beforeWatch?: (config: Config) => Promise<void>;
}

export abstract class ConfigService {
  abstract get config(): Config;
  abstract get config$(): Observable<Config>;

  /** Diagnostics of the last load; empty when the file is clean. */
  abstract get diagnostics$(): Observable<ReadonlyArray<ConfigDiagnostic>>;

  /** Reads the file, validates it and starts watching when enabled. */
  abstract load(options: ConfigLoadOptions): Promise<void>;
  /** Reads again with the options of the last `load`. */
  abstract reload(): Promise<void>;
  /**
   * Sets entries in the user's file, keyed by dotted path, and reads it again.
   * Every entry must exist in the schema and fit its type, or nothing is
   * written; the file's other lines stay as they are. `undefined` removes the
   * key from the file, so its default applies again.
   */
  abstract update(entries: Readonly<Record<string, unknown>>): Promise<void>;
  /** The schema the config is read with: core, features and notification sources composed. */
  abstract get schema(): z.ZodObject<z.ZodRawShape>;
  /** The keys the user's file sets itself - what differs from the defaults by the user's hand. */
  abstract get userKeys$(): Observable<ReadonlySet<string>>;
  /** Every default, composed from core's own and the declared notification sources. */
  abstract get defaultSettings(): DefaultTree;

  /**
   * Returns the shell config for a given profile name.
   * If name is missing or invalid, default is used.
   */
  abstract getShellProfileOrDefault(name?: string): ShellProfile;
  abstract getOrderedShellProfiles(limit?: number): ShellProfileEntry[];
  abstract getShellProfileByShortcutIndex(index: number): ShellProfileEntry | undefined;

  abstract getPromptSegments(): PromptSegment[];
  /** The active prompt profile's `default_separator`, drawn between its segments. */
  abstract getPromptSeparator(): string | undefined;
}

/** Line breaks, tabs and the other control characters: none belongs in a value. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is searched for.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

@Injectable()
export class RealConfigService extends ConfigService {
  private _config = new BehaviorSubject<Config | undefined>(undefined);
  private _diagnostics = new BehaviorSubject<ReadonlyArray<ConfigDiagnostic>>([]);
  private _unwatch: Subscription | undefined;
  private _options: ConfigLoadOptions | undefined;
  private _schema: z.ZodObject<z.ZodRawShape> | undefined;
  private _defaultSettings: DefaultTree | undefined;
  private _firstStart: Promise<void> | undefined;
  private readonly _userKeys = new BehaviorSubject<ReadonlySet<string>>(new Set());
  /** The last write to the file: the next one waits for it. */
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly defaultConfig: DefaultConfig,
    private readonly cliOverrides: CliConfigOverrides,
    private destroy: DestroyRef,
    private readonly os: OsPlatform,
    private readonly paths: Paths,
    private readonly environment: Environment,
    private readonly fs: Fs,
  ) {
    super();
  }

  get config(): Config {
    if (!this._config.value) {
      throw new Error("Config is not loaded!");
    }
    return this._config.value;
  }

  get config$(): Observable<Config> {
    return this._config.pipe(filter(Boolean));
  }

  get diagnostics$(): Observable<ReadonlyArray<ConfigDiagnostic>> {
    return this._diagnostics.asObservable();
  }

  get schema(): z.ZodObject<z.ZodRawShape> {
    if (!this._schema) {
      throw new Error("Config is not loaded!");
    }
    return this._schema;
  }

  get userKeys$(): Observable<ReadonlySet<string>> {
    return this._userKeys.asObservable();
  }

  get defaultSettings(): DefaultTree {
    if (!this._defaultSettings) {
      throw new Error("Config is not loaded!");
    }
    return this._defaultSettings;
  }

  /**
   * New API: resolve shell config by profile name
   */
  getShellProfileOrDefault(name?: string): ShellProfile {
    const config = this._config.value;
    if (!config) throw new Error("Config is not loaded!");

    const shell = config.shell;
    if (!shell?.profiles) {
      throw new Error("No shell configuration defined!");
    }

    const profiles = shell.profiles;
    const profileNames = Object.keys(profiles);

    if (profileNames.length === 0) {
      throw new Error("No shell profiles defined!");
    }

    // 1) Explicit name
    if (name && profiles[name]) {
      return { ...profiles[name] };
    }

    // 2) Default
    if (shell.default && profiles[shell.default]) {
      return { ...profiles[shell.default] };
    }

    // 3) Fallback: first profile
    return { ...profiles[profileNames[0]] };
  }

  getOrderedShellProfiles(limit?: number): ShellProfileEntry[] {
    const config = this._config.value;
    if (!config) throw new Error("Config is not loaded!");

    const shell = config.shell;
    if (!shell?.profiles) {
      return [];
    }

    const orderedNames: string[] = [];
    const profileNames = Object.keys(shell.profiles);
    const appendIfValid = (profileName: string | undefined) => {
      if (!profileName || !shell.profiles[profileName] || orderedNames.includes(profileName)) {
        return;
      }
      orderedNames.push(profileName);
    };

    appendIfValid(shell.default);
    for (const profileName of shell.order ?? []) {
      appendIfValid(profileName);
    }
    for (const profileName of profileNames) {
      appendIfValid(profileName);
    }

    const profiles = orderedNames.map((profileName) => ({
      name: profileName,
      profile: { ...shell.profiles[profileName] },
      isDefault: profileName === shell.default,
    }));

    return limit === undefined ? profiles : profiles.slice(0, limit);
  }

  getShellProfileByShortcutIndex(index: number): ShellProfileEntry | undefined {
    if (index < 1 || index > 9) {
      return undefined;
    }
    return this.getOrderedShellProfiles(9)[index - 1];
  }

  getPromptSegments(): PromptSegment[] {
    const config = this._config.value;
    if (!config) throw new Error("Config is not loaded!");

    const prompt = config.prompt;
    if (!prompt?.profile) {
      throw new Error("No prompt configuration defined!");
    }

    const profile = prompt.profile;
    const activeProfileName = prompt.active;
    const order = profile[activeProfileName].order;
    const segments: PromptSegment[] = [];
    for (const segmentName of order) {
      segments.push(prompt.segment[segmentName]);
    }
    return segments;
  }

  getPromptSeparator(): string | undefined {
    const prompt = this._config.value?.prompt;
    return prompt?.profile?.[prompt.active]?.default_separator;
  }

  async load(options: ConfigLoadOptions): Promise<void> {
    this._options = options;
    // Built once: the features and sources are fixed for the life of the app.
    this._schema = createConfigSchema(options.features, options.notificationSources);
    this._defaultSettings = composeDefaultSettings(options.notificationSources, options.features);
    await this.read();
  }

  async reload(): Promise<void> {
    if (!this._options) {
      throw new Error("Config was never loaded!");
    }
    await this.read();
  }

  /**
   * Writes the entries into the file, one change after the other: two at the
   * same time (the panel and an agent, two agents) would each read the file
   * before the other wrote it, and one change would be lost.
   */
  update(entries: Readonly<Record<string, unknown>>): Promise<void> {
    const written = this.writing.then(() => this.write(entries));
    this.writing = written.catch(() => undefined);
    return written;
  }

  private async write(entries: Readonly<Record<string, unknown>>): Promise<void> {
    const schema = this.schema;
    const rendered: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(entries)) {
      const valueSchema = ConfigMapper.getSchemaAtDotPath(schema, key);
      if (!valueSchema) {
        throw new Error(`Unknown config key: ${key}`);
      }
      if (value === undefined) {
        rendered[key] = null;
        continue;
      }
      const parsed = valueSchema.safeParse(value);
      if (!parsed.success) {
        throw new Error(
          `Invalid value for ${key}: ${parsed.error.issues[0]?.message ?? "rejected"}`,
        );
      }
      const line = InitialConfigOverridesWriter.renderDotValue(value);
      // One key is one line: a line break in a value would write another key.
      if (CONTROL_CHARACTER.test(line)) {
        throw new Error(`Invalid value for ${key}: no line breaks or control characters`);
      }
      rendered[key] = line;
    }

    const path = this.environment.configFilePath();
    const current = (await this.fs.exists(path)) ? await this.fs.readTextFile(path) : "";
    await this.fs.writeTextFile(path, ConfigLineEditor.set(current, rendered));
    await this.read();
  }

  private async watch() {
    Logger.info("Load and watch config...");
    const path = this.environment.configFilePath();

    this._unwatch = this.fs
      .watchChanges$(path, { delayMs: 1000 })
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => {
        // A reload that fails is reported; the watcher stays, so the next
        // save of the file is picked up.
        this.read().catch((error: unknown) =>
          ErrorReporter.reportException({
            error,
            handled: true,
            source: "ConfigService",
            context: { operation: "reload" },
          }),
        );
      });
  }

  private async read() {
    const options = this._options;
    if (!options) {
      throw new Error("Config was never loaded!");
    }
    const schema = this.schema;

    const configDir = this.environment.configDir();
    if (!(await this.fs.exists(configDir))) {
      await this.fs.mkdir(configDir);
    }

    const path = this.environment.configFilePath();
    const configFileDirectoryPath = await this.paths.dirname(path);
    if (!(await this.fs.exists(configFileDirectoryPath))) {
      await this.fs.mkdir(configFileDirectoryPath, { recursive: true });
    }

    const defaultConfigString = await this.defaultConfig.read();
    const defaultConfig = ConfigMapper.fromStringToConfig(
      this.os.platform(),
      defaultConfigString,
      "",
      schema,
    ).config;
    const parse = (defaults: string, user: string) =>
      ConfigMapper.fromStringToConfig(this.os.platform(), defaults, user, schema);
    const writeConfig = (config: Config, defaults: Config) =>
      this.fs.writeTextFile(path, InitialConfigOverridesWriter.toDotString(config, defaults));
    // The theme the file names (`color.theme`) lays its colours over the
    // defaults, so they are read first with the plain ones to learn it.
    const readConfig = async () => {
      let userConfigString = await this.fs.readTextFile(path);
      this.publishUserKeys(ConfigLineEditor.keys(userConfigString));
      userConfigString = await this.applyCliSetOverrides(userConfigString);
      const plain = parse(defaultConfigString, userConfigString);
      const theme = themeById(plain.config.color?.theme);
      if (theme === defaultTheme) {
        return { ...plain, defaults: defaultConfig };
      }
      const themedDefaults = [
        defaultConfigString,
        ...Object.entries(themeSettings(theme)).map(([key, value]) => `${key} = ${value}`),
      ].join("\n");
      return {
        ...parse(themedDefaults, userConfigString),
        defaults: parse(themedDefaults, "").config,
      };
    };

    if (!(await this.fs.exists(path))) {
      // A copy: `firstStart` and `completeDefaults` fill it in place, and the
      // write compares it against the untouched defaults.
      // Once at a time: a read that comes in while the first start is being
      // answered waits for it instead of asking again.
      this._firstStart ??= (async () => {
        const userConfig: Config = structuredClone(defaultConfig);
        await options.firstStart?.(userConfig);
        // Another window may have answered in the meantime: its file stands.
        if (await this.fs.exists(path)) return;
        await options.completeDefaults?.(userConfig);
        await writeConfig(userConfig, defaultConfig);
      })().finally(() => {
        this._firstStart = undefined;
      });
      await this._firstStart;
    }

    let { config, diagnostics, defaults } = await readConfig();
    if (await options.completeDefaults?.(config)) {
      await writeConfig(config, defaults);
      ({ config, diagnostics, defaults } = await readConfig());
    }

    await options.beforeWatch?.(config);

    // Only a read that got this far replaces the watcher; a failing one keeps it.
    this._unwatch?.unsubscribe();
    this._unwatch = undefined;
    if (config.general?.enable_watch_config) {
      await this.watch();
    }

    this._config.next(config);
    Logger.info("Config loaded...");
    this._diagnostics.next(diagnostics);
  }

  /** Emits only when the set of keys changed, so a reload of the same file costs the panel nothing. */
  private publishUserKeys(keys: ReadonlySet<string>): void {
    const current = this._userKeys.value;
    if (keys.size === current.size && [...keys].every((key) => current.has(key))) return;
    this._userKeys.next(keys);
  }

  private async applyCliSetOverrides(userConfigString: string): Promise<string> {
    const serializedCliOverrides = await this.cliOverrides.getSerializedOverrides();
    if (!serializedCliOverrides || serializedCliOverrides.trim().length === 0) {
      return userConfigString;
    }

    const normalizedUserConfig = userConfigString.trimEnd();
    const normalizedOverrides = serializedCliOverrides.trim();
    if (normalizedUserConfig.length === 0) {
      return normalizedOverrides;
    }

    return `${normalizedUserConfig}\n${normalizedOverrides}`;
  }
}
