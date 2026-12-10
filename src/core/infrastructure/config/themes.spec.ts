import { describe, expect, it } from "vitest";
import { defaultSettings } from "./models/default-config-values";
import { defaultTheme, themeById, themeSettings, themes } from "./themes";

describe("themes", () => {
  it("sets the colours with the cursor, selection and scrollbar matching them", () => {
    const settings = themeSettings(themes[1]);

    expect(settings["color.highlight"]).toBe("f2b84b");
    expect(settings["color.bright_red"]).toBe(settings["color.red"]);
    expect(settings["cursor.color"]).toBe("f2b84bcc");
    expect(settings["selection.inactive_background_color"]).toBe("f2b84b66");
    expect(settings["scrollbar.slider_color"]).toBe("3a3d4466");
    expect(settings["scrollbar.overview_ruler_border_color"]).toBe("16171a00");
  });

  it("has Cogno's own look first, and its settings are the defaults", () => {
    const defaults = defaultSettings as unknown as Record<string, Record<string, string>>;
    for (const [key, value] of Object.entries(themeSettings(themes[0]))) {
      const [group, name] = key.split(".");
      expect(defaults[group][name], key).toBe(value);
    }
  });

  it("finds a theme by its id, and Cogno's own look for an id there is none for", () => {
    expect(themeById("moss")).toBe(themes[2]);
    expect(themeById("neon")).toBe(defaultTheme);
    expect(themeById(undefined)).toBe(defaultTheme);
  });
});
