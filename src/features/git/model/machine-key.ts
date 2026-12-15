import { isWslShellContext, ShellContextContract } from "@cogno/shared/domain";

/**
 * The machine a context's paths and programs belong to: this one, another
 * one, or a WSL distro, which has its own files and its own programs.
 */
export function machineKey(ctx: ShellContextContract): string {
  return JSON.stringify([ctx.host ?? "", isWslShellContext(ctx) ? ctx.wslDistroName : ""]);
}
