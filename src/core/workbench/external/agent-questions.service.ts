import { DestroyRef, Injectable } from "@angular/core";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { valueAt } from "@cogno/core/infrastructure/config/config-schema-walker";
import { themeById, themeSettings } from "@cogno/core/infrastructure/config/themes";
import { paneLeavesOf } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { settingDescriptors, THEME_KEY } from "@cogno/core/workbench/settings/setting-descriptors";
import {
  buildSettingRows,
  parseInput,
  rowsMatching,
  SettingRow,
} from "@cogno/core/workbench/settings/settings-view";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import { workspaceShortcutAction } from "@cogno/core/workbench/workspace/workspace-shortcut-action.service";
import { AgentQuestion, AgentQuestions } from "@cogno/platform/agent-questions";
import { OsPlatform } from "@cogno/platform/os";
import { firstValueFrom } from "rxjs";

/**
 * A tool of `cogno mcp` with the arguments the agent gave, passed on as they
 * are (`src-tauri/src/mcp.rs` lists the tools).
 */
type AgentRequest = {
  readonly tool?: string;
  readonly arguments?: Readonly<Record<string, unknown>> | null;
};

/** What the agent is told; `error` when it could not be done. */
type AgentReply = Readonly<Record<string, unknown>>;

/**
 * Answers what a coding agent asks this window through `cogno mcp`:
 * what is open here, and the settings - read as the settings panel shows
 * them, changed through the one way the file is written
 * (`ConfigService.update`). Actions take another way: the app answers
 * those itself, as for `cogno action run`.
 */
@Injectable({ providedIn: "root" })
export class AgentQuestionsService {
  constructor(
    private readonly questions: AgentQuestions,
    private readonly config: ConfigService,
    private readonly os: OsPlatform,
    private readonly workspaces: WorkspaceHostApplicationService,
    private readonly grids: GridListService,
    private readonly tabs: TabListService,
    ref: DestroyRef,
  ) {
    void this.questions
      .register((question) => void this.respond(question))
      .then((unlisten) => ref.onDestroy(() => unlisten()));
  }

  async answer(terminalId: string | undefined, request: unknown): Promise<AgentReply> {
    const { tool, arguments: given } = (request ?? {}) as AgentRequest;
    const args = given ?? {};
    switch (tool) {
      case "get_state":
        return this.state(terminalId);
      case "read_settings":
        return this.readSettings(text(args["query"]) ?? "");
      case "change_setting":
        return this.changeSetting(text(args["key"]) ?? "", args["value"]);
      default:
        return { error: `This Cogno does not know ${tool ?? "that tool"} yet.` };
    }
  }

  private async respond(question: AgentQuestion): Promise<void> {
    const reply = await this.answer(question.terminalId, question.request).catch(
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
    );
    // Too late when the app stopped waiting; nothing is left to tell.
    await this.questions.answer(question.requestId, reply).catch(() => undefined);
  }

  private state(ownTerminalId: string | undefined): AgentReply {
    const workspaces = this.workspaces.workspaceEntries().map((workspace, index) => {
      const action = workspaceShortcutAction(index);
      const listed = {
        name: workspace.name,
        active: workspace.isActive,
        open: workspace.isOpen,
        ...(action ? { selectAction: action } : {}),
      };
      if (!workspace.isOpen) return listed;
      const paneByTab = new Map(
        this.grids.getGridConfigs(workspace.id).map((grid) => [grid.tabId, grid.pane]),
      );
      const tabs = this.tabs.getTabs(workspace.id).map((tab) => {
        const pane = paneByTab.get(tab.id);
        return {
          title: tab.userTitle || tab.systemTitle,
          active: tab.isActive,
          panes: (pane ? paneLeavesOf(pane) : []).map((leaf) => ({
            folder: leaf.workingDir,
            title: leaf.terminalId && this.grids.findProgramTitleByTerminalId(leaf.terminalId),
            shell: leaf.shellName,
            ...(ownTerminalId ? { own: leaf.terminalId === ownTerminalId } : {}),
          })),
        };
      });
      return { ...listed, tabs };
    });
    return { workspaces };
  }

  /** The settings as the settings panel shows them. */
  private async rows(): Promise<ReadonlyArray<SettingRow>> {
    const configuration = await firstValueFrom(this.config.config$);
    return buildSettingRows({
      descriptors: settingDescriptors(this.config),
      configuration,
      userKeys: await firstValueFrom(this.config.userKeys$),
      platform: this.os.platform(),
      themeDefaults: themeSettings(themeById(valueAt(configuration, THEME_KEY))),
    });
  }

  private async readSettings(query: string): Promise<AgentReply> {
    const settings = rowsMatching(await this.rows(), query).map((row) => ({
      key: row.key,
      description: row.description,
      takes: row.control,
      value: row.value,
      default: row.default,
      setByUser: row.modified,
    }));
    return { settings };
  }

  private async changeSetting(key: string, given: unknown): Promise<AgentReply> {
    // The keys read_settings lists: a map is one key, changed in the file.
    const row = (await this.rows()).find((setting) => setting.key === key);
    if (!row) return { error: `There is no setting ${key}. See read_settings.` };
    // Only a value left out resets: one that cannot be read must not.
    if (given === undefined || given === null) {
      await this.config.update({ [key]: undefined });
      return { changed: key, value: "default" };
    }
    // An agent may give 16 or true where the tool asks for "16" or "true".
    const value = typeof given === "number" || typeof given === "boolean" ? String(given) : given;
    if (typeof value !== "string") return { error: `${key}: give the value as text.` };
    const parsed = parseInput(row.control, value);
    if ("error" in parsed) return { error: `${key}: ${parsed.error}` };
    await this.config.update({ [key]: parsed.value });
    return { changed: key, value: value.trim() };
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
