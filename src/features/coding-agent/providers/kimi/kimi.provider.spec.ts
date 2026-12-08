import type { TerminalIpcPort } from "@cogno/core/api/terminal-ipc-port";
import { EMPTY } from "rxjs";
import { beforeEach, describe, expect, it } from "vitest";
import type { ConfigFileService } from "../_shared/config-file.service";
import { isCognoHookCommand } from "../_shared/hook-command";
import type { HookScriptPathsService } from "../_shared/hook-script-paths.service";
import { KIMI_CONFIG, type KimiConfig } from "./kimi.config";
import { KimiProvider } from "./kimi.provider";

/** A ConfigFileService over an in-memory tree of TOML files. */
function inMemoryConfigFiles(initial: Record<string, unknown> = {}) {
  const files = new Map<string, unknown>(Object.entries(initial));
  const service = {
    readToml: async <T>(path: string, fallback: T) => (files.get(path) as T) ?? fallback,
    writeToml: async (path: string, data: unknown) => {
      files.set(path, JSON.parse(JSON.stringify(data)));
    },
    exists: async (path: string) => files.has(path),
    ensureDir: async () => {},
    configDir: async (subDir: string) => `/home/${subDir}`,
    configPath: async (subDir: string, fileName: string) => `/home/${subDir}/${fileName}`,
  } as unknown as ConfigFileService;
  return { service, files };
}

const scripts = {
  shell: () => "sh",
  get: async () => ({
    bash: "/cogno/hooks/cogno-agent-hook.sh",
    powershell: "C:cognohookscogno-agent-hook.ps1",
  }),
} as unknown as HookScriptPathsService;
const ipc = { messages$: EMPTY } as unknown as TerminalIpcPort;

const CONFIG_FILE = "/home/.kimi-code/config.toml";
const foreignHook = { event: "PreToolUse", matcher: "Bash", command: "./guard.sh" };

describe("KimiProvider", () => {
  let files: Map<string, unknown>;
  let provider: KimiProvider;

  beforeEach(() => {
    const memory = inMemoryConfigFiles({
      [CONFIG_FILE]: { default_model: "kimi-k3", hooks: [foreignHook] },
    });
    files = memory.files;
    provider = new KimiProvider(memory.service, scripts, ipc);
  });

  const config = () => files.get(CONFIG_FILE) as KimiConfig;
  const cognoHooks = () => (config().hooks ?? []).filter((h) => isCognoHookCommand(h.command));

  it("writes Kimi Code's config, not the old Kimi CLI's", async () => {
    await provider.installHook();

    expect(files.has(CONFIG_FILE)).toBe(true);
    expect(files.has("/home/.kimi/config.toml")).toBe(false);
  });

  it("adds one hook per event with only the keys Kimi Code accepts, next to the others", async () => {
    await provider.installHook();

    expect(cognoHooks().map((hook) => hook.event)).toEqual(
      KIMI_CONFIG.hookEvents.map((entry) => entry.eventName),
    );
    for (const hook of cognoHooks()) expect(Object.keys(hook).sort()).toEqual(["command", "event"]);
    expect(config().hooks).toContainEqual(foreignHook);
    expect(config()["default_model"]).toBe("kimi-k3");
    expect(await provider.hookState()).toBe("current");
  });

  it("removes only its own hooks", async () => {
    await provider.installHook();
    await provider.removeHook();

    expect(config().hooks).toEqual([foreignHook]);
    expect(await provider.hookState()).toBe("missing");
  });
});
