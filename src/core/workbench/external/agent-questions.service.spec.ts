import type { DestroyRef } from "@angular/core";
import type { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import type { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import type { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import type { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import type { AgentQuestions } from "@cogno/platform/agent-questions";
import type { OsPlatform } from "@cogno/platform/os";
import { BehaviorSubject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AgentQuestionsService } from "./agent-questions.service";

const schema = z.object({
  font: z.object({ size: z.number().int().describe("The size of the terminal font.") }).optional(),
  color: z.object({ theme: z.enum(["cogno", "paper"]).describe("The theme.") }).optional(),
  general: z.object({ update_check: z.boolean().describe("Look for updates.") }).optional(),
});

describe("AgentQuestionsService", () => {
  let update: ReturnType<typeof vi.fn>;
  let service: AgentQuestionsService;

  beforeEach(() => {
    update = vi.fn().mockResolvedValue(undefined);
    const config = {
      schema,
      defaultSettings: { font: { size: 14 }, color: { theme: "cogno" }, general: {} },
      config$: new BehaviorSubject({
        font: { size: 16 },
        color: { theme: "cogno" },
        general: { update_check: false },
      }),
      userKeys$: new BehaviorSubject(new Set(["font.size"])),
      update,
    } as unknown as ConfigService;
    const workspaces = {
      workspaceEntries: () => [
        { id: "w0", name: "Default", isActive: true, isOpen: true },
        { id: "w1", name: "Website", isActive: false, isOpen: false },
      ],
    } as unknown as WorkspaceHostApplicationService;
    const grids = {
      getGridConfigs: () => [
        {
          tabId: "t1",
          pane: {
            splitDirection: "vertical",
            leftChild: { terminalId: "a", workingDir: "/repo", shellName: "zsh" },
            rightChild: { terminalId: "b", workingDir: "/repo/docs", shellName: "zsh" },
          },
        },
      ],
      findProgramTitleByTerminalId: (id: string) => (id === "b" ? "claude" : undefined),
    } as unknown as GridListService;
    const tabs = {
      getTabs: () => [{ id: "t1", isActive: true, systemTitle: "claude" }],
    } as unknown as TabListService;
    service = new AgentQuestionsService(
      {
        register: vi.fn().mockResolvedValue(() => {}),
        answer: vi.fn(),
      } as unknown as AgentQuestions,
      config,
      { platform: () => "macos" } as unknown as OsPlatform,
      workspaces,
      grids,
      tabs,
      { onDestroy: vi.fn() } as unknown as DestroyRef,
    );
  });

  it("tells what is open, and which pane is the agent's own", async () => {
    const reply = await service.answer("b", { tool: "get_state" });

    expect(reply).toEqual({
      workspaces: [
        {
          name: "Default",
          active: true,
          open: true,
          selectAction: "select_workspace_default",
          tabs: [
            {
              title: "claude",
              active: true,
              panes: [
                { folder: "/repo", shell: "zsh", own: false },
                { folder: "/repo/docs", title: "claude", shell: "zsh", own: true },
              ],
            },
          ],
        },
        { name: "Website", active: false, open: false, selectAction: "select_workspace_1" },
      ],
    });
  });

  it("marks no pane as the agent's own when its terminal is not known", async () => {
    const reply = await service.answer(undefined, { tool: "get_state" });

    expect(JSON.stringify(reply)).toContain("/repo/docs");
    expect(JSON.stringify(reply)).not.toContain('"own"');
  });

  it("reads a setting with what it takes, its default and its value", async () => {
    const reply = await service.answer("b", {
      tool: "read_settings",
      arguments: { query: "theme" },
    });

    expect(reply).toEqual({
      settings: [
        {
          key: "color.theme",
          description: "The theme.",
          takes: { kind: "enum", values: ["cogno", "paper"] },
          value: "cogno",
          default: "cogno",
          setByUser: false,
        },
      ],
    });
  });

  it("changes a setting through the config file", async () => {
    const reply = await service.answer("b", {
      tool: "change_setting",
      arguments: { key: "color.theme", value: "paper" },
    });

    expect(update).toHaveBeenCalledWith({ "color.theme": "paper" });
    expect(reply).toEqual({ changed: "color.theme", value: "paper" });
  });

  it("puts a setting back to its default when no value is given", async () => {
    await service.answer("b", { tool: "change_setting", arguments: { key: "font.size" } });

    expect(update).toHaveBeenCalledWith({ "font.size": undefined });
  });

  it("takes a number or a boolean as the value, and resets nothing for a value it cannot read", async () => {
    const number = await service.answer("b", {
      tool: "change_setting",
      arguments: { key: "font.size", value: 16 },
    });
    const list = await service.answer("b", {
      tool: "change_setting",
      arguments: { key: "font.size", value: [16] },
    });

    expect(number).toEqual({ changed: "font.size", value: "16" });
    expect(list).toEqual({ error: "font.size: give the value as text." });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ "font.size": 16 });
  });

  it("takes arguments given as null like none", async () => {
    const reply = await service.answer("b", { tool: "read_settings", arguments: null });

    expect(reply["settings"]).toBeDefined();
  });

  it("writes nothing for a value the setting does not take, or an unknown key", async () => {
    const wrong = await service.answer("b", {
      tool: "change_setting",
      arguments: { key: "general.update_check", value: "yes" },
    });
    const unknown = await service.answer("b", {
      tool: "change_setting",
      arguments: { key: "font.weight", value: "bold" },
    });

    expect(wrong).toEqual({ error: "general.update_check: true or false" });
    expect(unknown).toEqual({ error: "There is no setting font.weight. See read_settings." });
    expect(update).not.toHaveBeenCalled();
  });
});
