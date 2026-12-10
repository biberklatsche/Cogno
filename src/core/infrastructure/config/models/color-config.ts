import { hexColorSchema } from "@cogno/core/api/contributions";
import { z } from "zod";
import { themeIds } from "../themes";
import { ThemeColorSchema } from "./shared";

/**
 * The colours that say what a state means; the theme sets `--color-<name>` for
 * each. They name a terminal colour and so follow it, unless one is set as hex.
 */
export const semanticColorNames = ["error", "warning", "success", "info"] as const;

/** Descriptions feed the generated settings reference (`pnpm generate:config-docs`). */
export const ColorSchema = z.strictObject({
  theme: z
    .enum(themeIds)
    .optional()
    .describe(
      "The colors Cogno starts from. A color you set yourself replaces the one of the theme.",
    ),
  foreground: hexColorSchema.optional().describe("Default text color of the terminal."),
  background: hexColorSchema.optional().describe("Terminal background color."),
  highlight: hexColorSchema
    .optional()
    .describe("Accent color for highlighted UI elements, e.g. the active tab."),
  error: ThemeColorSchema.optional().describe(
    "Color of what failed: an error notification, an agent with an error. A terminal color name or hex.",
  ),
  warning: ThemeColorSchema.optional().describe(
    "Color of what needs you: a warning, an agent that waits for an answer. A terminal color name or hex.",
  ),
  success: ThemeColorSchema.optional().describe(
    "Color of what went well: a success notification, an agent that is done. A terminal color name or hex.",
  ),
  info: ThemeColorSchema.optional().describe(
    "Color of what is going on: an info notification, a working agent. A terminal color name or hex.",
  ),
  black: hexColorSchema.optional().describe("ANSI color 0 (black)."),
  red: hexColorSchema.optional().describe("ANSI color 1 (red)."),
  green: hexColorSchema.optional().describe("ANSI color 2 (green)."),
  yellow: hexColorSchema.optional().describe("ANSI color 3 (yellow)."),
  blue: hexColorSchema.optional().describe("ANSI color 4 (blue)."),
  magenta: hexColorSchema.optional().describe("ANSI color 5 (magenta)."),
  cyan: hexColorSchema.optional().describe("ANSI color 6 (cyan)."),
  white: hexColorSchema.optional().describe("ANSI color 7 (white)."),
  bright_black: hexColorSchema.optional().describe("ANSI color 8 (bright black / grey)."),
  bright_red: hexColorSchema.optional().describe("ANSI color 9 (bright red)."),
  bright_green: hexColorSchema.optional().describe("ANSI color 10 (bright green)."),
  bright_yellow: hexColorSchema.optional().describe("ANSI color 11 (bright yellow)."),
  bright_blue: hexColorSchema.optional().describe("ANSI color 12 (bright blue)."),
  bright_magenta: hexColorSchema.optional().describe("ANSI color 13 (bright magenta)."),
  bright_cyan: hexColorSchema.optional().describe("ANSI color 14 (bright cyan)."),
  bright_white: hexColorSchema.optional().describe("ANSI color 15 (bright white)."),
});

export type Color = z.infer<typeof ColorSchema>;
