import { ShellContextContract } from "./shell";

type BaseShellContextContract = {
  backendOs: ShellContextContract["backendOs"];
  shellType: ShellContextContract["shellType"];
  host?: ShellContextContract["host"];
};

type WslShellContextContract = BaseShellContextContract & {
  wslDistroName: string;
  backendOs: "windows";
  shellType: "Bash" | "ZSH";
};

export type ResolvedShellContextContract = BaseShellContextContract | WslShellContextContract;

/** Whether the context's shell runs on another machine than Cogno. */
export function isRemoteShellContext(ctx: ShellContextContract): boolean {
  return ctx.host !== undefined;
}

/**
 * What tells two contexts apart: the same path or command in another shell,
 * distro or machine is another one.
 */
export function shellContextKey(ctx: ShellContextContract): readonly string[] {
  return [
    ctx.backendOs,
    ctx.shellType,
    isWslShellContext(ctx) ? ctx.wslDistroName : "",
    ctx.host ?? "",
  ];
}

export function isWslShellContext(ctx: ShellContextContract): ctx is WslShellContextContract {
  return (
    ctx.backendOs === "windows" &&
    (ctx.shellType === "Bash" || ctx.shellType === "ZSH") &&
    "wslDistroName" in ctx
  );
}
