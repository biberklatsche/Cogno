import type { Filesystem } from "@cogno/core/session/exec/filesystem";
import { describe, expect, it, vi } from "vitest";
import type { SpecProviderContext } from "../spec.types";
import { NpmScriptsSpecProvider } from "./npm-scripts.spec-provider";

describe("NpmScriptsSpecProvider", () => {
  it("reads a package.json that starts with a byte order mark", async () => {
    const filesystem = {
      normalizePath: (path: string) => path,
      resolvePath: (cwd: string, name: string) => `${cwd}/${name}`,
      readTextFile: vi.fn().mockResolvedValue({
        content: '\uFEFF{ "scripts": { "build": "tsc", "test": "vitest" } }',
        truncated: false,
      }),
    } as unknown as Filesystem;
    const context = {
      queryContext: {
        cwd: "/app",
        terminalId: "t1",
        shellContext: { shellType: "Bash", backendOs: "linux" },
      },
    } as unknown as SpecProviderContext;

    const suggestions = await new NpmScriptsSpecProvider(filesystem).suggest(context);

    expect(suggestions.map((suggestion) => suggestion.label)).toEqual(["build", "test"]);
  });
});
