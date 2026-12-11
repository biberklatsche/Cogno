import { Injectable, Signal, signal } from "@angular/core";
import { Config } from "@cogno/core/infrastructure/config/models/config";
import { Theme, themeSettings } from "@cogno/core/infrastructure/config/themes";
import { StyleService } from "@cogno/core/infrastructure/theme/style.service";
import { ShellConfigurator } from "@cogno/core/session/shells/shell-configurator";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import { FeatureHost } from "@cogno/core/workbench/feature-host/feature-host";
import { OsPlatform } from "@cogno/platform/os";
import { Shell } from "@cogno/platform/shells";
import { terminalShortcutLines } from "./terminal-shortcuts";

/** A feature the user can turn off, as the side menu names it. */
interface WelcomeFeature {
  readonly title: string;
  readonly description: string;
  readonly configPath: string;
}

/** What the user chose. */
export interface WelcomeAnswers {
  readonly theme: Theme;
  /** The shells that become profiles; the first one is the default. */
  readonly shells: ReadonlyArray<Shell>;
  /** The `configPath` of each feature turned off. */
  readonly featuresOff: ReadonlyArray<string>;
  /** Cogno on Ctrl+Shift, so the shell keeps the Ctrl keys. */
  readonly terminalShortcuts: boolean;
  readonly updateCheck: boolean;
}

/** What the welcome screen shows while it is open, and how it answers. */
export interface WelcomeRequest {
  readonly shells: ReadonlyArray<Shell>;
  readonly features: ReadonlyArray<WelcomeFeature>;
  /** Not on macOS: Command leaves the Ctrl keys to the shell anyway. */
  readonly asksShortcuts: boolean;
  /** Shows the whole window in a theme, before anything is written. */
  readonly tryTheme: (theme: Theme) => void;
  readonly finish: (answers: WelcomeAnswers) => void;
}

/**
 * The first start: before a config file exists, the user chooses a theme, the
 * shells, the features, how shortcuts work and whether Cogno looks for updates. The answers go
 * into the config that is written afterwards; until then nothing is written
 * and no terminal starts (ARCHITECTURE.md 2.1, `welcome/`).
 */
@Injectable({ providedIn: "root" })
export class WelcomeService {
  private readonly requestSignal = signal<WelcomeRequest | undefined>(undefined);
  /** Set while the welcome screen is open. */
  readonly request: Signal<WelcomeRequest | undefined> = this.requestSignal.asReadonly();

  constructor(
    private readonly shellConfigurator: ShellConfigurator,
    private readonly featureHost: FeatureHost,
    private readonly style: StyleService,
    private readonly os: OsPlatform,
  ) {}

  /** Opens the welcome screen and writes the answers into `config` once the user is through. */
  async ask(
    config: Config,
    shellSupportDefinitions: ReadonlyArray<ShellSupportDefinitionContract>,
  ): Promise<void> {
    const shells = await this.shellConfigurator.detect(shellSupportDefinitions);
    const answers = await new Promise<WelcomeAnswers>((finish) =>
      this.requestSignal.set({
        shells,
        features: this.features(config),
        asksShortcuts: this.os.platform() !== "macos",
        tryTheme: (theme) => void this.style.apply(withTheme(config, theme)),
        finish,
      }),
    );
    this.requestSignal.set(undefined);

    config.color = { ...config.color, theme: answers.theme.id };
    await this.shellConfigurator.apply(config, shellSupportDefinitions, answers.shells);
    for (const configPath of answers.featuresOff) {
      setValue(config, `${configPath}.mode`, "off");
    }
    if (answers.terminalShortcuts) {
      config.keybind = [...(config.keybind ?? []), ...terminalShortcutLines()];
    }
    config.general = { ...config.general, update_check: answers.updateCheck };
  }

  private features(config: Config): WelcomeFeature[] {
    const configuration = config as Record<string, unknown>;
    return this.featureHost
      .getSideMenuFeatureDefinitions()
      .filter((definition) => definition.isAvailable?.(configuration) ?? true)
      .map(({ title, description, configPath }) => ({ title, description, configPath }));
  }
}

/** The config as the theme would make it: its colours, which are all the look is made from. */
function withTheme(config: Config, theme: Theme): Config {
  const colors = Object.entries(themeSettings(theme))
    .filter(([key]) => key.startsWith("color."))
    .map(([key, value]) => [key.slice("color.".length), value]);
  return { ...config, color: { ...config.color, ...Object.fromEntries(colors) } };
}

/** `feature.git.mode` → `config.feature.git.mode`. */
function setValue(config: Config, key: string, value: string): void {
  const segments = key.split(".");
  const last = segments.pop() as string;
  let node = config as Record<string, unknown>;
  for (const segment of segments) {
    node[segment] ??= {};
    node = node[segment] as Record<string, unknown>;
  }
  node[last] = value;
}
