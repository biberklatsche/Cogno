import { Injectable, Signal, signal } from "@angular/core";
import { Config } from "@cogno/core/infrastructure/config/models/config";
import { Theme, themeSettings } from "@cogno/core/infrastructure/config/themes";
import { StyleService } from "@cogno/core/infrastructure/theme/style.service";
import { ShellConfigurator } from "@cogno/core/session/shells/shell-configurator";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import { ActionNameRegistry } from "@cogno/core/workbench/actions/action-name-registry";
import { coreActionCatalog } from "@cogno/core/workbench/actions/catalog";
import { OsPlatform } from "@cogno/platform/os";
import { Shell } from "@cogno/platform/shells";
import { ActionCatalogEntryContract } from "@cogno/shared/domain";
import { ShortcutChoice, terminalShortcutLines, terminalShortcuts } from "./terminal-shortcuts";

/** What the user chose. */
export interface WelcomeAnswers {
  readonly theme: Theme;
  /** The shells that become profiles; the first one is the default. */
  readonly shells: ReadonlyArray<Shell>;
  /** Cogno on Ctrl+Shift, so the shell keeps the Ctrl keys. */
  readonly terminalShortcuts: boolean;
  readonly updateCheck: boolean;
}

/** What the welcome screen shows while it is open, and how it answers. */
export interface WelcomeRequest {
  readonly shells: ReadonlyArray<Shell>;
  /** Not on macOS: Command leaves the Ctrl keys to the shell anyway. */
  readonly asksShortcuts: boolean;
  /** Shows the whole window in a theme, before anything is written. */
  readonly tryTheme: (theme: Theme) => void;
  readonly finish: (answers: WelcomeAnswers) => void;
}

/**
 * The first start: before a config file exists, the user chooses a theme, the
 * shells, how shortcuts work and whether Cogno looks for updates. The answers
 * go into the config that is written afterwards; until then nothing is written
 * and no terminal starts (ARCHITECTURE.md 2.1, `welcome/`).
 */
@Injectable({ providedIn: "root" })
export class WelcomeService {
  private readonly requestSignal = signal<WelcomeRequest | undefined>(undefined);
  /** Set while the welcome screen is open. */
  readonly request: Signal<WelcomeRequest | undefined> = this.requestSignal.asReadonly();

  constructor(
    private readonly shellConfigurator: ShellConfigurator,
    private readonly style: StyleService,
    private readonly os: OsPlatform,
    private readonly featureActions: ActionNameRegistry,
  ) {}

  /** The shortcuts the screen compares: every action that moves when working like a terminal. */
  terminalShortcuts(): ReadonlyArray<ShortcutChoice> {
    return terminalShortcuts(this.actions());
  }

  /** Every action, core's and the features'. */
  private actions(): ReadonlyArray<ActionCatalogEntryContract> {
    return [...coreActionCatalog, ...this.featureActions.getActions()];
  }

  /** Opens the welcome screen and writes the answers into `config` once the user is through. */
  async ask(
    config: Config,
    shellSupportDefinitions: ReadonlyArray<ShellSupportDefinitionContract>,
  ): Promise<void> {
    const shells = await this.shellConfigurator.detect(shellSupportDefinitions);
    const answers = await new Promise<WelcomeAnswers>((finish) =>
      this.requestSignal.set({
        shells,
        asksShortcuts: this.os.platform() !== "macos",
        tryTheme: (theme) => void this.style.apply(withTheme(config, theme)),
        finish,
      }),
    );
    this.requestSignal.set(undefined);

    config.color = { ...config.color, theme: answers.theme.id };
    await this.shellConfigurator.apply(config, shellSupportDefinitions, answers.shells);
    if (answers.terminalShortcuts) {
      config.keybind = [...(config.keybind ?? []), ...terminalShortcutLines(this.actions())];
    }
    config.general = { ...config.general, update_check: answers.updateCheck };
  }
}

/** The config as the theme would make it: its colours, which are all the look is made from. */
function withTheme(config: Config, theme: Theme): Config {
  const colors = Object.entries(themeSettings(theme))
    .filter(([key]) => key.startsWith("color."))
    .map(([key, value]) => [key.slice("color.".length), value]);
  return { ...config, color: { ...config.color, ...Object.fromEntries(colors) } };
}
