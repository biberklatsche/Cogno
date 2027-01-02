import fs from "node:fs";
import path from "node:path";
import { actionsOf } from "@cogno/core/api/contributions/feature-manifest";
import { KeybindInterpreter } from "@cogno/core/infrastructure/keybindings/keybind-action.interpreter";
import { coreActionCatalog } from "@cogno/core/workbench/actions/catalog";
import {
  terminalShortcutLines,
  terminalShortcuts,
} from "@cogno/core/workbench/welcome/terminal-shortcuts";
import { describe, expect, it } from "vitest";
import { featureManifests } from "./features";

/** Every action of the composed app, as the welcome screen gets them. */
const actions = [...coreActionCatalog, ...featureManifests.flatMap(actionsOf)];
const TERMINAL_SHORTCUTS = terminalShortcuts(actions);

/** A line as Cogno reads it: `[key, action]`, the key in Cogno's own spelling. */
function binding(line: string): [string, string] {
  const parsed = KeybindInterpreter.parse(line);
  if (!parsed) throw new Error(`Not a keybind: ${line}`);
  return [parsed.shortcutDefinition.steps.join(">"), parsed.actionDefinition.actionName];
}

/** Each action has one key, the last line naming it sets it. */
function keysOf(lines: ReadonlyArray<string>): Map<string, string> {
  return new Map(lines.map((line) => binding(line).reverse() as [string, string]));
}

describe.each(["linux", "windows"])("terminal shortcuts on %s", (platform) => {
  const defaults = fs
    .readFileSync(
      path.join(process.cwd(), "src-tauri", "src", `default_${platform}.config`),
      "utf-8",
    )
    .split("\n")
    .filter((line) => line.startsWith("keybind = "))
    .map((line) => line.slice("keybind = ".length));
  const defaultKeys = keysOf(defaults);

  it("compares against the keys Cogno has by default", () => {
    for (const shortcut of TERMINAL_SHORTCUTS) {
      expect(defaultKeys.get(shortcut.action)).toBe(
        binding(`${shortcut.app}=${shortcut.action}`)[0],
      );
    }
  });

  it("moves a key with the conditions its default has", () => {
    const lines = terminalShortcutLines(actions);

    expect(lines).toContain("performable:F3=search_next_match");
    expect(lines).toContain("always:Ctrl+Shift+T=new_tab");
    expect(lines).toContain("Shift+Home=select_text_to_start_of_line");
  });

  it("moves only actions that exist", () => {
    for (const line of terminalShortcutLines(actions)) {
      expect(defaultKeys.has(binding(line)[1])).toBe(true);
    }
  });

  it("leaves no key with two actions and gives the Ctrl keys back to the shell", () => {
    const keys = keysOf([...defaults, ...terminalShortcutLines(actions)]);
    const actionsByKey = new Map<string, string[]>();
    for (const [action, key] of keys) {
      actionsByKey.set(key, [...(actionsByKey.get(key) ?? []), action]);
    }
    // One key may maximize and bring the panes back: that pair is one toggle.
    const clashes = [...actionsByKey].filter(
      ([, actions]) => actions.length > 1 && actions.join() !== "maximize_pane,minimize_pane",
    );
    expect(clashes).toEqual([]);
    for (const letter of ["W", "T", "N", "P", "F", "Q", "V", "G"]) {
      expect(actionsByKey.has(binding(`Ctrl+${letter}=x`)[0])).toBe(false);
    }
  });
});
