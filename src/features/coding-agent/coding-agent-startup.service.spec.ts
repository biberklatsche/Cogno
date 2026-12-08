import type { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import type { Executables } from "@cogno/platform/executables";
import type { ConfirmDialogData, DialogConfig, DialogService } from "@cogno/shared/ui";
import { EMPTY } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingAgentProviderRegistry } from "./coding-agent-provider-registry.service";
import { CodingAgentStartupService } from "./coding-agent-startup.service";
import type { HookState } from "./ports";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function providerDouble(
  id: string,
  options: { config?: boolean; cli?: boolean; hook?: boolean | "outdated" } = {},
) {
  let hook: HookState =
    options.hook === "outdated" ? "outdated" : options.hook ? "current" : "missing";
  return {
    id,
    name: id.toUpperCase(),
    cli: { name: `${id}-cli`, installUrl: `https://${id}.example/install` },
    /** Whether the double's CLI is in the PATH the scan looks in. */
    onPath: options.cli ?? true,
    hasConfig: vi.fn(async () => options.config ?? true),
    hookState: vi.fn(async () => hook),
    installHook: vi.fn(async () => {
      hook = "current";
    }),
    removeHook: vi.fn(async () => {
      hook = "missing";
    }),
    processNames: [],
    events$: EMPTY,
  };
}

describe("CodingAgentStartupService", () => {
  /** The confirm dialog's answer; undefined when it was dismissed. */
  let answer: boolean | undefined;
  let open: ReturnType<typeof vi.fn>;
  let dispatch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.localStorage.clear();
    answer = undefined;
    open = vi.fn(() => ({ result: Promise.resolve(answer) }));
    dispatch = vi.fn();
  });

  const messageOf = (call: number) =>
    (open.mock.calls[call][1] as DialogConfig<ConfirmDialogData>).data?.message;

  /** The service as the feature turning on leaves it: constructed, first scan running. */
  function start(
    providers: ReadonlyArray<ReturnType<typeof providerDouble>>,
    find: Executables["find"] = async () =>
      Object.fromEntries(
        providers.filter((p) => p.onPath).map((p) => [p.cli.name, `/bin/${p.cli.name}`]),
      ),
  ) {
    const service = new CodingAgentStartupService(
      { providers } as unknown as CodingAgentProviderRegistry,
      { open } as unknown as DialogService,
      { dispatch } as unknown as NotificationCenterPort,
      { find } as unknown as Executables,
    );
    void service.rescan();
    return service;
  }

  const hookOf = (service: CodingAgentStartupService, id: string) =>
    service.installedProviders().find((entry) => entry.provider.id === id)?.hasHook;

  describe("scanning", () => {
    it("lists the installed agents with their hook status", async () => {
      const service = start([
        providerDouble("claude", { hook: true }),
        providerDouble("codex", { hook: false }),
        providerDouble("gemini", { config: false, cli: false }),
      ]);
      await settle();

      expect(service.installedProviders().map((entry) => entry.provider.id)).toEqual([
        "claude",
        "codex",
      ]);
      expect(hookOf(service, "claude")).toBe(true);
      expect(hookOf(service, "codex")).toBe(false);
    });

    it("tells an agent whose CLI is missing apart, and does not offer it the hook", async () => {
      answer = true;
      const codex = providerDouble("codex", { cli: false });
      const service = start([codex]);
      await settle();

      expect(service.installedProviders()).toEqual([
        expect.objectContaining({ hasCli: false, hasHook: false }),
      ]);
      expect(open).not.toHaveBeenCalled();
    });

    it("lists an agent whose CLI is there before it made its config folder", async () => {
      const service = start([providerDouble("kimi", { config: false })]);
      await settle();

      expect(service.installedProviders()).toEqual([expect.objectContaining({ hasCli: true })]);
    });

    it("when the lookup fails, nobody is told their CLI is missing", async () => {
      const service = start([providerDouble("claude", { hook: true })], async () => {
        throw new Error("no login shell");
      });
      await settle();

      expect(service.installedProviders()).toEqual([expect.objectContaining({ hasCli: true })]);
    });
  });

  describe("offering the hook after a scan", () => {
    it("asks once for every agent without a hook and installs on yes", async () => {
      answer = true;
      const claude = providerDouble("claude", { hook: false });
      const codex = providerDouble("codex", { hook: true });
      const service = start([claude, codex]);
      await settle();

      expect(open).toHaveBeenCalledTimes(1);
      expect(messageOf(0)).toContain("CLAUDE");
      expect(claude.installHook).toHaveBeenCalledOnce();
      expect(codex.installHook).not.toHaveBeenCalled();
      expect(hookOf(service, "claude")).toBe(true);
    });

    it("remembers a no and does not ask that agent again", async () => {
      answer = false;
      const claude = providerDouble("claude", { hook: false });
      const service = start([claude]);
      await settle();
      expect(open).toHaveBeenCalledTimes(1);

      await service.rescan();
      const restarted = start([providerDouble("claude", { hook: false })]);
      await settle();

      expect(open).toHaveBeenCalledTimes(1);
      expect(claude.installHook).not.toHaveBeenCalled();
      expect(hookOf(restarted, "claude")).toBe(false);
    });

    it("updates an older version's hook without asking, even after an earlier no", async () => {
      window.localStorage.setItem(
        "cogno.coding-agents.hook-decisions",
        JSON.stringify({ claude: "declined" }),
      );
      const claude = providerDouble("claude", { hook: "outdated" });
      const service = start([claude]);
      await settle();

      expect(open).not.toHaveBeenCalled();
      expect(claude.installHook).toHaveBeenCalledOnce();
      expect(hookOf(service, "claude")).toBe(true);
    });

    it("leaves an outdated hook alone once the user removed the hook", async () => {
      window.localStorage.setItem(
        "cogno.coding-agents.hook-decisions",
        JSON.stringify({ claude: "removed" }),
      );
      const claude = providerDouble("claude", { hook: "outdated" });
      start([claude]);
      await settle();

      expect(claude.installHook).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });

    it("lists an outdated hook it could not update as missing, without asking", async () => {
      const claude = providerDouble("claude", { hook: "outdated" });
      claude.installHook.mockRejectedValue(new Error("settings.json is read-only"));
      const service = start([claude]);
      await settle();

      expect(open).not.toHaveBeenCalled();
      expect(hookOf(service, "claude")).toBe(false);
    });

    it("says once that it could not update a hook, not on every scan", async () => {
      const claude = providerDouble("claude", { hook: "outdated" });
      claude.installHook.mockRejectedValue(new Error("settings.json is read-only"));
      const service = start([claude]);
      await settle();
      await service.rescan();

      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          header: "Could not update the CLAUDE hook",
          body: "settings.json is read-only",
        }),
      );
    });

    it("still asks for an agent that appears later", async () => {
      answer = false;
      const service = start([providerDouble("claude", { hook: false })]);
      await settle();

      (service as unknown as { registry: { providers: unknown[] } }).registry.providers.push(
        providerDouble("codex", { hook: false }),
      );
      await service.rescan();

      expect(open).toHaveBeenCalledTimes(2);
      expect(messageOf(1)).toContain("CODEX");
      expect(messageOf(1)).not.toContain("CLAUDE");
    });
  });

  it("says once why an agent whose configuration it cannot read is missing", async () => {
    const claude = providerDouble("claude");
    claude.hookState.mockRejectedValue(new Error("settings.json: unexpected token"));
    const service = start([claude]);
    await settle();
    await service.rescan();

    expect(service.installedProviders()).toEqual([]);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0][0]).toEqual(
      expect.objectContaining({ header: "Could not read the CLAUDE configuration" }),
    );
  });

  it("scans again when asked while a scan runs, so a hook installed meanwhile shows", async () => {
    let answerFirstScan!: () => void;
    // Without its CLI the scan asks for the config folder, and is held there.
    const claude = providerDouble("claude", { hook: true, cli: false });
    claude.hasConfig.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answerFirstScan = () => resolve(true);
        }),
    );
    const service = start([claude]);

    void service.rescan();
    await settle(); // past the PATH lookup, held at the config folder
    answerFirstScan();
    await settle();

    expect(claude.hasConfig).toHaveBeenCalledTimes(2);
  });

  it("looks for the CLIs again when asked to while a scan runs, so a CLI installed meanwhile shows", async () => {
    let releaseFirstLookup!: () => void;
    let installed = false;
    const claude = providerDouble("claude", { hook: true });
    const find = vi.fn<Executables["find"]>(async () => {
      const found = installed;
      if (find.mock.calls.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstLookup = resolve;
        });
      }
      return found ? { "claude-cli": "/bin/claude-cli" } : ({} as Record<string, string>);
    });
    const service = start([claude], find);

    installed = true;
    void service.rescan();
    releaseFirstLookup();
    await settle();

    expect(find).toHaveBeenCalledTimes(2);
    expect(service.installedProviders()).toEqual([expect.objectContaining({ hasCli: true })]);
  });

  describe("from the panel", () => {
    it("removeHook removes it, rescans and is not offered again", async () => {
      answer = false;
      const claude = providerDouble("claude", { hook: true });
      const service = start([claude]);
      await settle();

      await service.removeHook(claude);

      expect(claude.removeHook).toHaveBeenCalledTimes(1);
      expect(hookOf(service, "claude")).toBe(false);
      expect(open).not.toHaveBeenCalled();

      const restarted = start([providerDouble("claude", { hook: false })]);
      await settle();
      expect(open).not.toHaveBeenCalled();
      expect(hookOf(restarted, "claude")).toBe(false);
    });

    it("installHook installs it and forgets an earlier no", async () => {
      answer = false;
      const claude = providerDouble("claude", { hook: false });
      const service = start([claude]);
      await settle();
      expect(open).toHaveBeenCalledTimes(1);

      await service.installHook(claude);
      expect(claude.installHook).toHaveBeenCalledOnce();
      expect(hookOf(service, "claude")).toBe(true);

      // The hook vanishes outside Cogno (the user edits settings.json): ask again.
      claude.hookState.mockResolvedValue("missing");
      await service.rescan();
      expect(open).toHaveBeenCalledTimes(2);
    });

    it("reports a provider that fails and leaves the list intact", async () => {
      const claude = providerDouble("claude", { hook: true });
      claude.removeHook.mockRejectedValue(new Error("settings.json is read-only"));
      const service = start([claude]);
      await settle();

      await service.removeHook(claude);

      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          type: "error",
          body: expect.stringContaining("settings.json is read-only"),
        }),
      );
      expect(hookOf(service, "claude")).toBe(true);
    });
  });
});
