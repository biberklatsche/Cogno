import { Injectable } from "@angular/core";
import { Config, ShellType } from "@cogno/core/infrastructure/config/models/config";
import { ShellProfile } from "@cogno/core/infrastructure/config/models/shell-config";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import { OsPlatform, OsType } from "@cogno/platform/os";
import { Shell, Shells } from "@cogno/platform/shells";

@Injectable({ providedIn: "root" })
export class ShellConfigurator {
  constructor(
    private readonly shells: Shells,
    private readonly os: OsPlatform,
  ) {}

  /** The installed shells Cogno supports, the one that suits this OS best first. */
  async detect(
    shellSupportDefinitions: ReadonlyArray<ShellSupportDefinitionContract>,
  ): Promise<Shell[]> {
    const installedShells = await this.shells.load();
    const platform = this.os.platform();
    const definitionsByShellType = this.createDefinitionsByShellType(shellSupportDefinitions);
    return installedShells
      .filter((shell) => definitionsByShellType.has(shell.shell_type))
      .sort((leftShell, rightShell) => {
        const leftWeight =
          definitionsByShellType.get(leftShell.shell_type)?.sortWeightByOs[platform] ?? 99;
        const rightWeight =
          definitionsByShellType.get(rightShell.shell_type)?.sortWeightByOs[platform] ?? 99;
        return leftWeight - rightWeight;
      });
  }

  /**
   * Writes a profile for each shell into config.shell.profiles, in the given
   * order, and makes the first one the default - unless the config already
   * has profiles. Without shells it takes every detected one.
   */
  async apply(
    config: Config,
    shellSupportDefinitions: ReadonlyArray<ShellSupportDefinitionContract>,
    shells?: ReadonlyArray<Shell>,
  ): Promise<void> {
    const sortedShells = shells ?? (await this.detect(shellSupportDefinitions));
    const platform = this.os.platform();
    const definitionsByShellType = this.createDefinitionsByShellType(shellSupportDefinitions);

    // Ensure new structure exists
    if (!config.shell) {
      config.shell = {
        default: "",
        order: [],
        profiles: {},
      };
    } else {
      config.shell.profiles ??= {};
      config.shell.order ??= [];
      // Leave default as it is (see below)
    }

    // Optional: only populate initially if no profiles exist yet
    // (to avoid overwriting user configuration)
    if (Object.keys(config.shell.profiles).length > 0) {
      return;
    }

    const order: string[] = [];

    for (const sh of sortedShells) {
      const shellDefinition = definitionsByShellType.get(sh.shell_type);
      if (!shellDefinition) continue;
      const profileName = this.makeUniqueProfileName(
        config.shell.profiles,
        shellDefinition.profileName,
      );
      config.shell.profiles[profileName] = this.createShellConfig(sh, shellDefinition, platform);
      order.push(profileName);
    }

    // Set default: if empty or invalid → first profile
    const hasDefault = !!config.shell.default && !!config.shell.profiles[config.shell.default];
    if (!hasDefault) {
      config.shell.default = order[0] ?? "";
    }

    // set order (only if you need UI order)
    config.shell.order = order;
  }

  private makeUniqueProfileName(
    profiles: Record<string, ShellProfile>,
    profileNameBase: string,
  ): string {
    if (!profiles[profileNameBase]) return profileNameBase;

    // Kollisionsfrei: zsh2, zsh3, ...
    let i = 2;
    while (profiles[`${profileNameBase}${i}`]) i++;
    return `${profileNameBase}${i}`;
  }

  private createShellConfig(
    shell: Shell,
    shellSupportDefinition: ShellSupportDefinitionContract,
    platform: OsType,
  ): ShellProfile {
    const defaultArguments = shellSupportDefinition.defaultArgumentsByOs[platform] ?? [];
    const argumentsCopy = [...defaultArguments];

    const base: ShellProfile = {
      shell_type: shell.shell_type,
      path: shell.path,
      args: argumentsCopy,
      env: {},
      working_dir: "~",
      load_user_rc: true,
      enable_shell_integration: true,
      inject_cogno_cli: true,
    };

    // TERM is set globally in environment_builder.rs for all shells.

    return base;
  }

  private createDefinitionsByShellType(
    shellSupportDefinitions: ReadonlyArray<ShellSupportDefinitionContract>,
  ): Map<ShellType, ShellSupportDefinitionContract> {
    const definitionsByShellType = new Map<ShellType, ShellSupportDefinitionContract>();
    for (const definition of shellSupportDefinitions) {
      definitionsByShellType.set(definition.shellType, definition);
    }
    return definitionsByShellType;
  }
}
