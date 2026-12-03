import type { AppBus } from "@cogno/core/workbench/bus/app-bus";
import type { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import type { TerminalOpener } from "@cogno/core/workbench/hosts/terminal-opener.service";
import { describe, expect, it, vi } from "vitest";
import { TerminalNavigatorAdapterService } from "./terminal-navigator.adapter.service";

describe("TerminalNavigatorAdapterService", () => {
  function navigatorTo() {
    const gridListService = {
      findShellNameByTerminalId: vi.fn(() => "Git Bash"),
      findHostByTerminalId: vi.fn((): string | undefined => undefined),
    };
    const opener = {
      show: vi.fn().mockResolvedValue(undefined),
      showWorkspaceOf: vi.fn().mockResolvedValue(undefined),
    };
    const bus = { publish: vi.fn() };
    const navigator = new TerminalNavigatorAdapterService(
      gridListService as unknown as GridListService,
      opener as unknown as TerminalOpener,
      bus as unknown as AppBus,
    );
    return { navigator, gridListService, opener, bus };
  }

  it("shows a terminal wherever it runs", async () => {
    const { navigator, opener } = navigatorTo();

    await navigator.navigateToTerminal("terminal-7");

    expect(opener.show).toHaveBeenCalledWith("terminal-7");
  });

  it("opens a tab in the folder with the terminal's shell, in the terminal's workspace", async () => {
    const { navigator, opener, bus } = navigatorTo();

    await navigator.openTabAt("C:/repo-feature", "terminal-7");

    expect(opener.showWorkspaceOf).toHaveBeenCalledWith("terminal-7");
    expect(bus.publish).toHaveBeenCalledWith({
      type: "CreateTab",
      payload: expect.objectContaining({
        shellName: "Git Bash",
        workingDir: "C:/repo-feature",
        isActive: true,
      }),
    });
  });

  it("opens the tab on the machine the terminal runs on", async () => {
    const { navigator, gridListService, bus } = navigatorTo();
    gridListService.findHostByTerminalId.mockReturnValue("build-server");

    await navigator.openTabAt("/srv/repo-feature", "terminal-7");

    expect(bus.publish).toHaveBeenCalledWith({
      type: "CreateTab",
      payload: expect.objectContaining({ host: "build-server", workingDir: "/srv/repo-feature" }),
    });
  });
});
