import { Injectable } from "@angular/core";
import { TerminalIpcPort } from "@cogno/core/api/terminal-ipc-port";
import {
  AgentSessionEvent,
  HookState,
  ICodingAgentProvider,
} from "@cogno/features/coding-agent/ports";
import { Observable } from "rxjs";
import { claudeStyleSession } from "../_shared/claude-style-hook.interpreter";
import { ConfigFileService } from "../_shared/config-file.service";
import { HookShell } from "../_shared/hook-command";
import { commandHookFormat, hookMapState, withCurrentCognoHooks } from "../_shared/hook-groups";
import { HookScriptPathsService } from "../_shared/hook-script-paths.service";
import { hookSessionEvents$ } from "../_shared/hook-transport";
import { GROK_CONFIG, GrokHookEntry, GrokHooksFile } from "./grok.config";
import { interpretGrokHook } from "./grok-hook.interpreter";

@Injectable({ providedIn: "root" })
export class GrokProvider implements ICodingAgentProvider {
  readonly id = GROK_CONFIG.id;
  readonly name = GROK_CONFIG.name;
  readonly cli = GROK_CONFIG.cli;
  readonly processNames = GROK_CONFIG.processNames;
  readonly events$: Observable<AgentSessionEvent>;

  constructor(
    private readonly configFile: ConfigFileService,
    private readonly scripts: HookScriptPathsService,
    ipc: TerminalIpcPort,
  ) {
    this.events$ = hookSessionEvents$(ipc, this.id, {
      hookEvents: GROK_CONFIG.hookEvents,
      interpret: interpretGrokHook,
      sessionOf: claudeStyleSession,
    });
  }

  async hasConfig(): Promise<boolean> {
    return this.configFile.exists(await this.configFile.configDir(GROK_CONFIG.configSubDir));
  }

  async hookState(): Promise<HookState> {
    const file = await this.configFile.readJson<GrokHooksFile>(await this.hooksPath(), {});
    return hookMapState(file.hooks, GROK_CONFIG.hookEvents, await this.hookFormat());
  }

  async installHook(): Promise<void> {
    const shell = this.scripts.shell();
    await this.configFile.ensureDir(await this.configFile.configDir(GROK_CONFIG.hooksSubDir));
    const hooksPath = await this.hooksPath();
    const file = await this.configFile.readJson<GrokHooksFile>(hooksPath, {});
    file.hooks = withCurrentCognoHooks(
      file.hooks,
      GROK_CONFIG.hookEvents,
      await this.hookFormat(shell),
    );
    await this.configFile.writeJson(hooksPath, file);
  }

  /** The hook file is Cogno's alone, so removing the hooks removes the file. */
  async removeHook(): Promise<void> {
    await this.configFile.remove(await this.hooksPath());
  }

  private async hookFormat(shell: HookShell = "sh") {
    return commandHookFormat<GrokHookEntry>(await this.scripts.get(), shell, this.id);
  }

  private hooksPath(): Promise<string> {
    return this.configFile.configPath(GROK_CONFIG.hooksSubDir, GROK_CONFIG.hooksFileName);
  }
}
