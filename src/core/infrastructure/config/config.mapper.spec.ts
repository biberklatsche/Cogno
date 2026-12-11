import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ConfigMapper } from "./config.mapper";
import { createConfigSchema } from "./config-schema";
import { featureSettingsExtensionFixture } from "./feature-settings.extension.fixture";
import { notificationSourcesFixture } from "./notification-sources.fixture";

type FeatureSettings = {
  git?: { mode?: string };
  coding_agents?: { mode?: string };
  workspace?: { mode?: string };
  notification_overview?: { max_items?: number };
};

const schema = createConfigSchema([featureSettingsExtensionFixture], notificationSourcesFixture);
/** The defaults plus `user`, as the reader composes them on Linux. */
const read = (user: string) => ConfigMapper.fromStringToConfig("linux", defaultText, user, schema);
let defaultText = "";
let DEFAULTS: any;

beforeAll(() => {
  const p = path.join(process.cwd(), "src-tauri", "src", "default_windows.config");
  defaultText = fs.readFileSync(p, "utf-8");
  DEFAULTS = read("").config;
});

describe("ConfigMapper", () => {
  it("drops a setting Cogno no longer has without a warning", () => {
    const { config, diagnostics } = read(
      ["http_server.port = 9001", "prompt.segment.user.className = custom"].join("\n"),
    );

    expect(diagnostics).toEqual([]);
    expect(config).not.toHaveProperty("http_server");
    expect(config.prompt?.segment?.["user"]).not.toHaveProperty("className");
  });

  it("parses booleans, numbers, arrays and merges defaults with user (keybind concatenated)", () => {
    const text = `
      # comment
      ; another comment
      terminal.webgl=true
      terminal.scrollback_lines=12345
      cursor.blink=false
      shell.default=default
      shell.profiles.default.shell_type=Bash
      shell.profiles.default.path=/bin/bash
      shell.profiles.default.args=[--login,"-i"]
      keybind=Ctrl+5=run5
    `;

    const parsed = read(text).config;

    // Basic values
    expect(parsed.terminal?.webgl).toBe(true);
    expect(parsed.terminal?.scrollback_lines).toBe(12345);
    expect(parsed.cursor?.blink).toBe(false);

    // Array parsing (non-keybind arrays are replaced)
    expect(parsed.shell?.profiles["default"]?.args).toEqual(["--login", "-i"]);

    // Keybind array concatenates: defaults first, then user values
    const defaultKeybindCount = DEFAULTS.keybind.length;
    expect(parsed.keybind?.length).toBe(defaultKeybindCount + 1);
    expect(parsed.keybind?.[defaultKeybindCount]).toBe("Ctrl+5=run5");
  });

  it("fills defaults from default config and keeps overrides", () => {
    const text = `
      terminal.webgl=true
    `;

    const settings = read(text).config;

    // Override applied
    expect(settings.terminal?.webgl).toBe(true);

    // Defaults from default file are present
    expect(settings.terminal?.scrollback_lines).toBe(100000);
    expect(settings.font?.size).toBe(14);
  });

  it("collects errors on invalid values (e.g., negative scrollback_lines) and ignores them", () => {
    const text = `
      terminal.scrollback_lines=-1
    `;
    const result = read(text);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics.some((d) => d.level === "error")).toBe(true);
    expect(result.config.terminal?.scrollback_lines).toBe(100000);
  });

  it("ignores unknown settings and reports warnings", () => {
    const text = `
      unknown_key=123
      font.size=13
    `;
    const result = read(text);
    expect(result.config.font?.size).toBe(13);
    expect(result.diagnostics.some((d) => d.level === "warning")).toBe(true);
  });

  it("names a misspelled nested setting in a warning and keeps the rest of the config", () => {
    const text = `
      font.sizee=20
      font.size=13
      feature.ai.mode=on
      cursor.blink=false
    `;
    const result = read(text);

    // Only the two unknown keys are dropped; nothing falls back to the defaults.
    expect(result.config.font?.size).toBe(13);
    expect(result.config.cursor?.blink).toBe(false);
    expect(result.diagnostics.every((d) => d.level === "warning")).toBe(true);
    const messages = result.diagnostics.map((d) => d.message).join("\n");
    expect(messages).toContain("'sizee'");
    expect(messages).toContain("'ai'");
  });

  it("reads `unlimited` and plain numbers for a limit setting", () => {
    const text = `
      notification.channel.app.duration_seconds=unlimited
      feature.notification_overview.max_items=0
      terminal.history.max_entries=200
    `;
    const result = read(text);

    expect(result.diagnostics).toEqual([]);
    expect(result.config.notification?.channel?.app?.duration_seconds).toBe("unlimited");
    expect(
      (result.config["feature"] as FeatureSettings | undefined)?.notification_overview?.max_items,
    ).toBe(0);
    expect(result.config.terminal?.history?.max_entries).toBe(200);
    expect(DEFAULTS.terminal?.history?.max_entries).toBe("unlimited");
  });

  it("accepts a keybind whose argument holds any character", () => {
    const line = "workspace:always:Ctrl+5=send_text:FOO=1 npm run a:b\\r";
    const { config, diagnostics } = read(`keybind = ${line}`);

    expect(diagnostics).toEqual([]);
    expect(config.keybind?.at(-1)).toBe(line);
  });

  it("keybind array is concatenated with defaults (defaults first, then user values)", () => {
    const text = `
      keybind=Ctrl+5=custom1
      keybind=Ctrl+6=custom2
    `;
    const config = read(text).config;

    // User keybinds should be appended to defaults
    const defaultKeybindCount = DEFAULTS.keybind.length;
    expect(config.keybind?.length).toBe(defaultKeybindCount + 2);

    // First entries should be defaults
    expect(config.keybind?.[0]).toBe(DEFAULTS.keybind[0]);

    // Last entries should be user-provided
    expect(config.keybind?.[defaultKeybindCount]).toBe("Ctrl+5=custom1");
    expect(config.keybind?.[defaultKeybindCount + 1]).toBe("Ctrl+6=custom2");
  });

  it("leaves out a shell profile without a path and keeps the rest of the file", () => {
    const { config, diagnostics } = read(`
      terminal.scrollback_lines=12345
      shell.default=work
      shell.order=[work,bash]
      shell.profiles.work.shell_type=ZSH
      shell.profiles.bash.shell_type=Bash
      shell.profiles.bash.path=/bin/bash
    `);

    expect(config.terminal?.scrollback_lines).toBe(12345);
    expect(Object.keys(config.shell?.profiles ?? {})).toEqual(["bash"]);
    expect(config.shell?.default).toBe("bash");
    expect(config.shell?.order).toEqual(["bash"]);
    expect(diagnostics.map((d) => d.message)).toEqual([
      "The shell profile 'work' has no path and was left out.",
      "New terminals start with the shell profile 'bash'.",
    ]);
  });

  it("drops the shell section when no profile has a path, so the shells are found again", () => {
    const { config, diagnostics } = read(`
      terminal.scrollback_lines=12345
      shell.default=work
      shell.profiles.work.shell_type=ZSH
    `);

    expect(config.terminal?.scrollback_lines).toBe(12345);
    expect(config.shell).toBeUndefined();
    expect(diagnostics.every((d) => d.level === "warning")).toBe(true);
  });

  it("shell args array is replaced, not concatenated", () => {
    const text = `
      shell.default=default
      shell.profiles.default.shell_type=Bash
      shell.profiles.default.path=/bin/test
      shell.profiles.default.args=[--custom,--args]
    `;
    const config = read(text).config;

    // Shell args should be replaced, not concatenated with defaults
    expect(config.shell?.profiles["default"]?.args).toEqual(["--custom", "--args"]);
    expect(config.shell?.profiles["default"]?.args?.length).toBe(2);
  });

  it("empty array [] is parsed correctly, not as [undefined]", () => {
    const text = `
      shell.default=default
      shell.profiles.default.shell_type=Bash
      shell.profiles.default.path=/bin/test
      shell.profiles.default.args=[]
    `;
    const config = read(text).config;

    // Empty array should be [], not [undefined]
    expect(config.shell?.profiles["default"]?.args).toEqual([]);
    expect(config.shell?.profiles["default"]?.args?.length).toBe(0);
  });

  it("adds platform-specific font fallbacks to font.family", () => {
    const text = `
      font.family=monospace
    `;
    const config = read(text).config;

    // Font should have fallbacks added
    expect(config.font?.family).toContain("monospace");
    expect(config.font?.family).toContain("ui-monospace");
    expect(config.font?.family).toMatch(/monospace.*ui-monospace|ui-monospace.*monospace/);
  });

  it("handles font names with spaces in fallback list", () => {
    const text = `
      font.family=Fira Code
    `;
    const config = read(text).config;

    // Font name with spaces should be preserved without quotes
    expect(config.font?.family).toMatch(/^Fira Code,/);
    expect(config.font?.family).toContain("ui-monospace");
  });

  it("parses notification channel and overview settings", () => {
    const text = `
      notification.channel.app.enabled=true
      notification.channel.app.duration_seconds=7
      notification.channel.os.enabled=false
      notification.channel.badge.enabled=false
      notification.source.terminal.long_running_command.enabled=true
      notification.source.terminal.long_running_command.minimum_duration_seconds=15
      feature.notification_overview.max_items=42
    `;
    const result = read(text);

    expect(result.diagnostics.length).toBe(0);
    expect(result.config.notification?.channel?.app?.enabled).toBe(true);
    expect(result.config.notification?.channel?.app?.duration_seconds).toBe(7);
    expect(result.config.notification?.channel?.os?.enabled).toBe(false);
    expect(result.config.notification?.channel?.badge?.enabled).toBe(false);
    expect(result.config.notification?.source?.["terminal"]?.["long_running_command"]).toEqual({
      enabled: true,
      minimum_duration_seconds: 15,
    });
    expect(
      (result.config["feature"] as FeatureSettings | undefined)?.notification_overview?.max_items,
    ).toBe(42);
  });

  it("parses terminal decoration color settings", () => {
    const text = `
      terminal.decoration.color.background=2f8fda55
      terminal.decoration.active_color.border=f5e663
    `;
    const result = read(text);

    expect(result.diagnostics.length).toBe(0);
    expect(result.config.terminal?.decoration?.color?.background).toBe("2f8fda55");
    expect(result.config.terminal?.decoration?.active_color?.border).toBe("f5e663");
  });

  it("parses numeric-looking hex color settings as strings", () => {
    const text = `
      color.background=050505
      color.black=123456
      scrollbar.slider_hover_color=123456
      selection.background_color=12345678
      terminal.decoration.color.border=123
      prompt.segment.user.background=050505
    `;
    const result = read(text);

    expect(result.diagnostics.length).toBe(0);
    expect(result.config.color?.background).toBe("050505");
    expect(result.config.color?.black).toBe("123456");
    expect(result.config.scrollbar?.slider_hover_color).toBe("123456");
    expect(result.config.selection?.background_color).toBe("12345678");
    expect(result.config.terminal?.decoration?.color?.border).toBe("123");
    expect(result.config.prompt?.segment["user"]?.background).toBe("050505");
  });

  it("reads the autocomplete allowed return codes, globally and per command", () => {
    const text = `
      autocomplete.allowed_return_codes = [0]
      autocomplete.allowed_return_codes_by_command.grep = [0,1]
      autocomplete.allowed_return_codes_by_command.diff = [0, 1]
    `;
    const result = read(text);

    expect(result.diagnostics).toEqual([]);
    expect(result.config.autocomplete?.allowed_return_codes).toEqual([0]);
    expect(result.config.autocomplete?.allowed_return_codes_by_command).toEqual({
      grep: [0, 1],
      diff: [0, 1],
    });
  });

  it("reads the default's empty allowed return codes as an empty list", () => {
    expect(DEFAULTS.autocomplete?.allowed_return_codes).toEqual([]);
    expect(DEFAULTS.autocomplete?.allowed_return_codes_by_command).toBeUndefined();
  });

  it("parses terminal progress bar visibility setting", () => {
    const text = `
      terminal.progress_bar.enabled=false
    `;
    const result = read(text);

    expect(result.diagnostics.length).toBe(0);
    expect(result.config.terminal?.progress_bar?.enabled).toBe(false);
  });

  it("does not crash on old, pre-`feature.*`-namespace settings keys and falls back to defaults", () => {
    // Old-style keys deliberately set to values that DIFFER from the new defaults below,
    // so the assertions prove the stale override was ignored, not coincidentally matched.
    const text = `
      ai.mode=hidden
      git.mode=hidden
      command_palette.mode=off
      coding_agents.mode=off
      search.mode=off
      workspace.mode=off
      notification.mode=off
      notification.exceptions.handled.enabled=true
      notifications.app.enabled=false
      search.match.background_color=000000
    `;

    expect(() => read(text)).not.toThrow();

    const result = read(text);

    expect(result.diagnostics.some((d) => d.level === "warning")).toBe(true);
    // Stale keys are stripped, not applied — the bundled feature.*/notification.* defaults win instead.
    expect((result.config["feature"] as FeatureSettings | undefined)?.git?.mode).toBe("on");
    expect(result.config.notification?.source?.["errors"]?.["handled"]?.enabled).toBe(false);
    expect(result.config.notification?.channel?.app?.enabled).toBe(true);
  });

  it("reads the legacy feature modes as on", () => {
    const text = `
      feature.git.mode=visible
      feature.coding_agents.mode=hidden
      feature.workspace.mode=off
    `;
    const result = read(text);

    expect((result.config["feature"] as FeatureSettings | undefined)?.git?.mode).toBe("on");
    expect((result.config["feature"] as FeatureSettings | undefined)?.coding_agents?.mode).toBe(
      "on",
    );
    expect((result.config["feature"] as FeatureSettings | undefined)?.workspace?.mode).toBe("off");
    expect(result.diagnostics.filter((d) => d.level === "error")).toHaveLength(0);
  });
});
