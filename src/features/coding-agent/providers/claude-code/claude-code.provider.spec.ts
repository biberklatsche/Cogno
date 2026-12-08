import type { TerminalIpcPort } from "@cogno/core/api/terminal-ipc-port";
import { EMPTY, firstValueFrom, Subject, toArray } from "rxjs";
import { beforeEach, describe, expect, it } from "vitest";
import type { ConfigFileService } from "../_shared/config-file.service";
import { CODING_AGENT_HOOK_COMMAND, isCognoHookCommand } from "../_shared/hook-command";
import type { HookScriptPathsService } from "../_shared/hook-script-paths.service";
import { CLAUDE_CODE_CONFIG, type ClaudeSettings } from "./claude-code.config";
import { ClaudeCodeProvider } from "./claude-code.provider";

/** A ConfigFileService over an in-memory tree of JSON files. */
function inMemoryConfigFiles(initial: Record<string, unknown> = {}) {
  const files = new Map<string, unknown>(Object.entries(initial));
  const dirs = new Set<string>(["/home/.claude"]);
  const service = {
    readJson: async <T>(path: string, fallback: T) => (files.get(path) as T) ?? fallback,
    writeJson: async (path: string, data: unknown) => {
      files.set(path, JSON.parse(JSON.stringify(data)));
    },
    exists: async (path: string) => files.has(path) || dirs.has(path),
    ensureDir: async (path: string) => {
      dirs.add(path);
    },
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

const SETTINGS = "/home/.claude/settings.json";
const foreignHook = { type: "command" as const, command: "echo foreign" };
const cognoHooksIn = (settings: ClaudeSettings) =>
  Object.values(settings.hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks)
    .filter((hook) => isCognoHookCommand(hook.command));

describe("ClaudeCodeProvider", () => {
  let files: Map<string, unknown>;
  let provider: ClaudeCodeProvider;

  beforeEach(() => {
    const memory = inMemoryConfigFiles({
      [SETTINGS]: {
        theme: "dark",
        hooks: { UserPromptSubmit: [{ hooks: [foreignHook] }] },
      },
    });
    files = memory.files;
    provider = new ClaudeCodeProvider(memory.service, scripts, ipc);
  });

  it("installs one Cogno hook per event next to the hooks that were there", async () => {
    await provider.installHook();

    const settings = files.get(SETTINGS) as ClaudeSettings;
    expect(settings["theme"]).toBe("dark");
    expect(cognoHooksIn(settings)).toHaveLength(CLAUDE_CODE_CONFIG.hookEvents.length);
    expect(settings.hooks?.["UserPromptSubmit"]?.[0]?.hooks).toEqual([foreignHook]);
    expect(await provider.hookState()).toBe("current");
  });

  it("installs idempotently: a second install does not double the hooks", async () => {
    await provider.installHook();
    await provider.installHook();

    expect(cognoHooksIn(files.get(SETTINGS) as ClaudeSettings)).toHaveLength(
      CLAUDE_CODE_CONFIG.hookEvents.length,
    );
  });

  it("removes only the Cogno hooks and drops events that are empty afterwards", async () => {
    await provider.installHook();

    await provider.removeHook();

    const settings = files.get(SETTINGS) as ClaudeSettings;
    expect(settings["theme"]).toBe("dark");
    expect(cognoHooksIn(settings)).toEqual([]);
    expect(settings.hooks).toEqual({ UserPromptSubmit: [{ hooks: [foreignHook] }] });
    expect(await provider.hookState()).toBe("missing");
  });

  it("reads a Cogno hook in an older form as outdated, and installing brings it up to date", async () => {
    await provider.installHook();
    const settings = files.get(SETTINGS) as ClaudeSettings;
    const postCompact = settings.hooks?.["PostCompact"]?.[0]?.hooks[0];
    if (postCompact)
      postCompact.command = postCompact.command.replace("cogno-agent-hook", "cogno-agent-hook-old");

    expect(await provider.hookState()).toBe("outdated");

    await provider.installHook();
    expect(await provider.hookState()).toBe("current");
    expect(cognoHooksIn(files.get(SETTINGS) as ClaudeSettings)).toHaveLength(
      CLAUDE_CODE_CONFIG.hookEvents.length,
    );
  });

  it("clears a Cogno hook left on an event this version no longer hooks, on install and remove", async () => {
    const stale = { type: "command" as const, command: "curl $COGNO_PORT coding_agent_status old" };
    const settings = files.get(SETTINGS) as ClaudeSettings;
    settings.hooks = { ...settings.hooks, OldEvent: [{ hooks: [stale, foreignHook] }] };

    await provider.installHook();
    const installed = files.get(SETTINGS) as ClaudeSettings;
    expect(installed.hooks?.["OldEvent"]).toEqual([{ hooks: [foreignHook] }]);
    expect(await provider.hookState()).toBe("current");

    installed.hooks = { ...installed.hooks, Gone: [{ hooks: [stale] }] };
    await provider.removeHook();
    const removed = files.get(SETTINGS) as ClaudeSettings;
    expect(cognoHooksIn(removed)).toEqual([]);
    expect(removed.hooks?.["Gone"]).toBeUndefined();
  });

  it("leaves a settings file without hooks alone on remove", async () => {
    files.set(SETTINGS, { theme: "dark" });

    await provider.removeHook();

    expect(files.get(SETTINGS)).toEqual({ theme: "dark" });
  });

  it("leaves the hooks Grok Build runs from Claude Code's settings to Grok", async () => {
    const messages = new Subject<unknown>();
    const claude = new ClaudeCodeProvider(inMemoryConfigFiles().service, scripts, {
      messages$: messages,
    } as unknown as TerminalIpcPort);
    const events = firstValueFrom(claude.events$.pipe(toArray()));
    const prompt = (payload: Record<string, unknown>) =>
      messages.next({
        command: CODING_AGENT_HOOK_COMMAND,
        args: ["claude-code", "1", "UserPromptSubmit"],
        payload: { session_id: "s1", prompt: "Fix the build", ...payload },
      });

    prompt({ hookEventName: "user_prompt_submit" });
    prompt({});
    messages.complete();

    expect((await events).map((e) => e.sessionId)).toEqual(["s1"]);
  });
});
