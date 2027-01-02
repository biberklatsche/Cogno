import { describe, expect, it } from "vitest";
import { BashPathAdapter } from "./bash/bash.path-adapter";
import manifest from "./integration.json";
import { PowerShellPathAdapter } from "./powershell/powershell.path-adapter";
import { createPathAdapter, shellDefinitions } from "./shell-definitions";
import { ZshPathAdapter } from "./zsh/zsh.path-adapter";

describe("createPathAdapter", () => {
  it("should create BashPathAdapter", () => {
    expect(createPathAdapter({ shellType: "Bash", backendOs: "linux" })).toBeInstanceOf(
      BashPathAdapter,
    );
  });

  it("should create ZshPathAdapter", () => {
    expect(createPathAdapter({ shellType: "ZSH", backendOs: "macos" })).toBeInstanceOf(
      ZshPathAdapter,
    );
  });

  it("should create PowerShellPathAdapter", () => {
    expect(createPathAdapter({ shellType: "PowerShell", backendOs: "windows" })).toBeInstanceOf(
      PowerShellPathAdapter,
    );
  });

  it("should throw error for unsupported shell type", () => {
    expect(() => createPathAdapter({ shellType: "Unsupported" } as never)).toThrow(
      "Unsupported shell type: Unsupported",
    );
  });
});

describe("the shell integration files", () => {
  it("are the ones integration.json names, each with its script", () => {
    const files = shellDefinitions.flatMap(({ support }) => support.integrationFiles);

    expect(files.map((file) => file.relativePath)).toEqual(manifest.files.map((file) => file.path));
    expect(files.every((file) => file.content.length > 0)).toBe(true);
    const contentOf = (path: string) => files.find((file) => file.relativePath === path)?.content;
    expect(contentOf("zsh/.zshrc")).toBe(contentOf("zsh/bootstrap.zsh"));
  });
});
