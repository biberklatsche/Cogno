import type { Config } from "@cogno/core/infrastructure/config/models/config";
import { describe, expect, it } from "vitest";
import { toTerminalTheme } from "./terminal-theme.mapper";

describe("toTerminalTheme", () => {
  it("maps white and bright white from their own config keys", () => {
    const theme = toTerminalTheme({
      color: { white: "aaaaaa", bright_white: "ffffff" },
    } as Config);

    expect(theme.white).toBe("#aaaaaa");
    expect(theme.brightWhite).toBe("#ffffff");
  });

  it("keeps the background's colour when the terminal is seen through, so contrast is measured against it", () => {
    const color = { background: "f5f1e8" };

    expect(
      toTerminalTheme({ color, terminal: { allow_transparency: true } } as Config).background,
    ).toBe("#f5f1e800");
    expect(
      toTerminalTheme({ color, terminal: { allow_transparency: false } } as Config).background,
    ).toBe("#f5f1e8");
  });
});
