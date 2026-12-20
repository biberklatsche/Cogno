import { z } from "zod";

export const GeneralConfigSchema = z.strictObject({
  enable_watch_config: z
    .boolean()
    .optional()
    .describe("Apply changes to the settings file as soon as it is saved."),
  update_check: z
    .boolean()
    .optional()
    .describe(
      "Look for a new version when Cogno starts and about every six hours. Cogno only goes online for this while it is on. Under About Cogno you can always look by hand.",
    ),
  update_install: z
    .enum(["background", "ask"])
    .optional()
    .describe(
      "How Cogno keeps itself up to date. `background` downloads a new version as soon as it is found and offers a restart. `ask` only announces it and downloads when you choose to update.",
    ),
  update_prereleases: z
    .boolean()
    .optional()
    .describe(
      "Also offer new versions that are still being tried out. You get them earlier, but they may have more bugs. When you turn this off, you keep the version you have until a newer one is released for everyone.",
    ),
  keep_awake: z
    .boolean()
    .optional()
    .describe(
      "Keep this computer from going to sleep when idle, while Cogno runs. Paired machines can still reach it. The display may turn off and the session may lock.",
    ),
  background: z
    .boolean()
    .optional()
    .describe(
      "Start Cogno at login without a window and keep it running in the tray when you close the last window. Your terminals keep running, and opening Cogno brings them back as they were. Paired machines can reach this computer all the time.",
    ),
  session_restore: z
    .strictObject({
      enabled: z
        .boolean()
        .optional()
        .describe(
          "Bring back your workspaces, tabs, panes and terminal output when Cogno starts. Off starts fresh each time, and you save workspaces by hand instead.",
        ),
      scrollback: z
        .boolean()
        .optional()
        .describe(
          "Bring back what the terminals showed, above a separator line. Off restores the layout with empty terminals.",
        ),
      max_lines: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "How many lines of output are kept per terminal for the next start. 0 keeps none.",
        ),
    })
    .optional()
    .describe("Bring workspaces, tabs and terminal output back on the next launch."),
});
