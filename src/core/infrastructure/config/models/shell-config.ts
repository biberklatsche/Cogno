import { z } from "zod";
import { RECORD_OF_VARIABLES } from "../zod-def";

const ShellTypeEnum = z.enum(["PowerShell", "ZSH", "Bash"]);

export type ShellType = z.infer<typeof ShellTypeEnum>;

const ShellProfileSchema = z
  .strictObject({
    shell_type: ShellTypeEnum.describe("Which shell this profile launches."),
    path: z.string().min(1).describe("Path of the shell executable, e.g. `/bin/zsh`."),
    args: z.array(z.string()).optional().describe("Extra launch arguments for the shell."),
    env: z
      .record(z.string(), z.string())
      .meta(RECORD_OF_VARIABLES)
      .optional()
      .describe("Environment variables added to the shell process."),
    working_dir: z.string().optional().describe("Directory the shell starts in."),
    inject_cogno_cli: z
      .boolean()
      .default(true)
      .describe("Make the `cogno` command available in this shell."),
    enable_shell_integration: z
      .boolean()
      .default(true)
      .describe(
        "Let Cogno see which commands run in this shell, whether they succeed and the current directory. Off leaves the command history and command status empty.",
      ),
    load_user_rc: z
      .boolean()
      .default(true)
      .describe(
        "Also load your own shell startup files (`.zshrc`, `.bashrc`, the PowerShell profile).",
      ),
  })
  .describe("One shell profile: which shell to start and how.");

const ShellProfilesSchema = z
  .record(z.string().min(1), ShellProfileSchema)
  .describe("Named shell profiles, at most 9.");

export const ShellConfigSchema = z
  .strictObject({
    default: z
      .string()
      .min(1)
      .describe("Name of the profile new terminals start with. It must exist in `shell.profiles`."),
    order: z
      .array(z.string().min(1))
      .optional()
      .describe("Order the profiles appear in menus and on the shell-profile shortcuts."),
    profiles: ShellProfilesSchema,
  })
  .superRefine((s, ctx) => {
    const profileNames = Object.keys(s.profiles);

    if (profileNames.length > 9) {
      ctx.addIssue({
        code: "custom",
        path: ["profiles"],
        message: "At most 9 shell profiles may be defined.",
      });
    }

    // default muss existieren
    if (!s.profiles[s.default]) {
      ctx.addIssue({
        code: "custom",
        path: ["default"],
        message: `Default shell profile '${s.default}' is not defined in shell.profiles.`,
      });
    }

    // order darf nur existierende Profile referenzieren
    if (s.order) {
      for (let i = 0; i < s.order.length; i++) {
        const name = s.order[i];
        if (!s.profiles[name]) {
          ctx.addIssue({
            code: "custom",
            path: ["order", i],
            message: `Shell profile '${name}' in shell.order is not defined in shell.profiles.`,
          });
        }
      }
    }
  });

/**
 * Takes the profiles without a path out of `shell` (the raw section of a
 * config before it is checked), so one of them costs only itself and not the
 * whole config. A default or order that named one moves to the profiles that
 * are left; with none left the section goes, and Cogno finds the shells again
 * as on the first start. Returns what it changed, for the user.
 */
export function dropShellProfilesWithoutPath(config: Record<string, unknown>): string[] {
  const shell = config["shell"];
  if (!isRecord(shell) || !isRecord(shell["profiles"])) return [];
  const profiles = shell["profiles"];
  const dropped = Object.keys(profiles).filter((name) => {
    const profile = profiles[name];
    return !isRecord(profile) || typeof profile["path"] !== "string" || profile["path"] === "";
  });
  if (dropped.length === 0) return [];

  const messages = dropped.map(
    (name) => `The shell profile '${name}' has no path and was left out.`,
  );
  for (const name of dropped) delete profiles[name];
  const order = Array.isArray(shell["order"])
    ? shell["order"].filter((name) => !dropped.includes(name))
    : undefined;
  if (order) shell["order"] = order;

  const left = Object.keys(profiles);
  if (left.length === 0) {
    delete config["shell"];
    messages.push("No shell profile is left. Cogno looks for your shells again.");
    return messages;
  }
  if (typeof shell["default"] === "string" && dropped.includes(shell["default"])) {
    const next = order?.find((name) => typeof name === "string" && left.includes(name)) ?? left[0];
    shell["default"] = next;
    messages.push(`New terminals start with the shell profile '${next}'.`);
  }
  return messages;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ShellConfig = z.infer<typeof ShellConfigSchema>;
export type ShellProfile = z.infer<typeof ShellProfileSchema>;
