import type { Config } from "@cogno/core/infrastructure/config/models/config";
import { themes } from "@cogno/core/infrastructure/config/themes";
import type { StyleService } from "@cogno/core/infrastructure/theme/style.service";
import type { ShellConfigurator } from "@cogno/core/session/shells/shell-configurator";
import type { FeatureHost } from "@cogno/core/workbench/feature-host/feature-host";
import type { OsPlatform, OsType } from "@cogno/platform/os";
import type { Shell } from "@cogno/platform/shells";
import { describe, expect, it, vi } from "vitest";
import { WelcomeService } from "./welcome.service";

const zsh: Shell = { name: "zsh", path: "/bin/zsh", shell_type: "ZSH" };
const bash: Shell = { name: "bash", path: "/bin/bash", shell_type: "Bash" };

function setup(platform: OsType = "linux") {
  const shellConfigurator = {
    detect: vi.fn(async () => [zsh, bash]),
    apply: vi.fn(async () => {}),
  };
  const featureHost = {
    getSideMenuFeatureDefinitions: () => [
      { title: "Git", description: "Your changes.", configPath: "feature.git" },
      {
        title: "Remote Machines",
        description: "Other computers.",
        configPath: "feature.remote",
        isAvailable: () => false,
      },
    ],
  };
  const style = { apply: vi.fn(async () => {}) };
  const service = new WelcomeService(
    shellConfigurator as unknown as ShellConfigurator,
    featureHost as unknown as FeatureHost,
    style as unknown as StyleService,
    { platform: () => platform } as unknown as OsPlatform,
  );
  return { service, shellConfigurator, style };
}

describe("WelcomeService", () => {
  it("writes the answers into the config once the user is through", async () => {
    const { service, shellConfigurator } = setup();
    const config = { general: { update_install: "ask" } } as Config;

    const asked = service.ask(config, []);
    await vi.waitFor(() => expect(service.request()).toBeDefined());
    const paper = themes.find((theme) => theme.name === "Paper");
    service.request()?.finish({
      theme: paper ?? themes[0],
      shells: [bash],
      featuresOff: ["feature.git"],
      terminalShortcuts: false,
      updateCheck: true,
    });
    await asked;

    expect(service.request()).toBeUndefined();
    expect(config.color).toEqual({ theme: "paper" });
    expect(shellConfigurator.apply).toHaveBeenCalledWith(config, [], [bash]);
    expect((config as { feature?: { git?: { mode?: string } } }).feature?.git?.mode).toBe("off");
    expect(config.general).toEqual({ update_install: "ask", update_check: true });
    expect(config.keybind).toBeUndefined();
  });

  it("adds the terminal keys after the default keys", async () => {
    const { service } = setup();
    const config = { keybind: ["always:Ctrl+T=new_tab"] } as Config;

    const asked = service.ask(config, []);
    await vi.waitFor(() => expect(service.request()).toBeDefined());
    service.request()?.finish({
      theme: themes[0],
      shells: [zsh],
      featuresOff: [],
      terminalShortcuts: true,
      updateCheck: false,
    });
    await asked;

    expect(config.keybind?.[0]).toBe("always:Ctrl+T=new_tab");
    expect(config.keybind).toContain("always:Ctrl+Shift+T=new_tab");
  });

  it("asks about shortcuts on Linux and Windows, not on macOS", async () => {
    for (const [platform, asks] of [
      ["linux", true],
      ["windows", true],
      ["macos", false],
    ] as const) {
      const { service } = setup(platform);
      void service.ask({} as Config, []);
      await vi.waitFor(() => expect(service.request()).toBeDefined());
      expect(service.request()?.asksShortcuts).toBe(asks);
    }
  });

  it("offers the shells it found and only the features available here", async () => {
    const { service } = setup();

    void service.ask({} as Config, []);
    await vi.waitFor(() => expect(service.request()).toBeDefined());

    expect(service.request()?.shells).toEqual([zsh, bash]);
    expect(service.request()?.features.map((feature) => feature.title)).toEqual(["Git"]);
  });

  it("shows a theme without touching the config it fills", async () => {
    const { service, style } = setup();
    const config = {} as Config;

    void service.ask(config, []);
    await vi.waitFor(() => expect(service.request()).toBeDefined());
    service.request()?.tryTheme(themes[1]);

    expect(style.apply).toHaveBeenCalledWith(
      expect.objectContaining({ color: expect.objectContaining({ background: "16171a" }) }),
    );
    expect(config.color).toBeUndefined();
  });
});
