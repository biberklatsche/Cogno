import type { TerminalIpcPort } from "@cogno/core/api/terminal-ipc-port";
import { firstValueFrom, Subject, toArray } from "rxjs";
import { beforeEach, describe, expect, it } from "vitest";
import type { ConfigFileService } from "../_shared/config-file.service";
import { CODING_AGENT_HOOK_COMMAND, isCognoHookCommand } from "../_shared/hook-command";
import type { HookScriptPathsService } from "../_shared/hook-script-paths.service";
import { GROK_CONFIG, type GrokHooksFile } from "./grok.config";
import { GrokProvider } from "./grok.provider";

/** A ConfigFileService over an in-memory tree of JSON files. */
function inMemoryConfigFiles() {
  const files = new Map<string, unknown>();
  const service = {
    readJson: async <T>(path: string, fallback: T) => (files.get(path) as T) ?? fallback,
    writeJson: async (path: string, data: unknown) => {
      files.set(path, JSON.parse(JSON.stringify(data)));
    },
    remove: async (path: string) => {
      files.delete(path);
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

const HOOKS_FILE = "/home/.grok/hooks/cogno.json";
const SESSION = "45f2885c";

describe("GrokProvider", () => {
  let files: Map<string, unknown>;
  let messages: Subject<unknown>;
  let provider: GrokProvider;

  beforeEach(() => {
    const memory = inMemoryConfigFiles();
    files = memory.files;
    messages = new Subject();
    provider = new GrokProvider(memory.service, scripts, {
      messages$: messages,
    } as unknown as TerminalIpcPort);
  });

  const hook = (hookEvent: string, payload: Record<string, unknown>) =>
    messages.next({
      command: CODING_AGENT_HOOK_COMMAND,
      args: ["grok", "1", hookEvent],
      terminalId: "t1",
      payload: { hookEventName: "x", session_id: SESSION, cwd: "/repo", ...payload },
    });

  it("keeps its hooks in a file of its own, one per event, and removing deletes the file", async () => {
    expect(await provider.hookState()).toBe("missing");

    await provider.installHook();

    const file = files.get(HOOKS_FILE) as GrokHooksFile;
    const commands = Object.values(file.hooks ?? {})
      .flat()
      .flatMap((group) => group.hooks.map((h) => h.command));
    expect(commands.filter(isCognoHookCommand)).toHaveLength(GROK_CONFIG.hookEvents.length);
    expect(file.hooks?.["Notification"]?.[0]?.matcher).toBe("permission_prompt");
    expect(await provider.hookState()).toBe("current");

    await provider.removeHook();
    expect(files.has(HOOKS_FILE)).toBe(false);
  });

  it("reads Grok's hooks by their Claude fields and ignores what happens inside a subagent", async () => {
    const events = firstValueFrom(provider.events$.pipe(toArray()));

    hook("UserPromptSubmit", { prompt: "Fix the build" });
    hook("SubagentStart", { subagentType: "explore" });
    hook("PreToolUse", { subagentType: "explore", tool_name: "Read" });
    hook("SessionEnd", { subagentType: "explore" });
    hook("SubagentStop", { subagentType: "explore" });
    hook("StopCancelled", { reason: "user_interrupt" });
    messages.complete();

    expect(
      (await events).map((e) => [
        e.sessionId,
        e.event.kind,
        e.event.kind === "status" ? e.event.status : "change" in e.event ? e.event.change : "",
      ]),
    ).toEqual([
      [SESSION, "status", "working"],
      [SESSION, "subagent", "start"],
      [SESSION, "subagent", "stop"],
      [SESSION, "status", "ready"],
    ]);
  });
});
