import type { CommandRunner } from "@cogno/core/api/command-runner-port";
import type { QueryContext } from "@cogno/core/session/autocomplete/autocomplete.types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandListSpecProvider } from "./command-list.spec-provider";

function commandContext(beforeCursor: string): QueryContext {
  return {
    mode: "command",
    beforeCursor,
    inputText: beforeCursor,
    cursorIndex: beforeCursor.length,
    replaceStart: 0,
    replaceEnd: beforeCursor.length,
    cwd: "/Users/larswolfram/projects/repo",
    shellContext: { shellType: "Bash", backendOs: "macos" } as any,
    terminalId: "t1",
    query: beforeCursor.trim(),
  };
}

describe("CommandListSpecProvider", () => {
  let commandRunner: CommandRunner;

  beforeEach(() => {
    commandRunner = {
      run: vi.fn(),
    };
  });

  it("returns command-backed suggestions and filters by query", async () => {
    vi.mocked(commandRunner.run).mockResolvedValue({
      stdout: "main\nfeature/search\nrelease/1.0\n",
      stderr: "",
      exitCode: 0,
    });

    const provider = new CommandListSpecProvider(commandRunner);
    const result = await provider.suggest({
      queryContext: commandContext("git checkout re"),
      command: "git",
      args: ["checkout", "re"],
      binding: {
        providerId: "command-list",
        params: {
          program: "git",
          args: ["tag", "--list"],
          itemLabel: "git tag",
        },
      },
    });

    expect(commandRunner.run).toHaveBeenCalledWith({
      cwd: "/Users/larswolfram/projects/repo",
      shellContext: expect.anything(),
      terminalId: "t1",
      program: "git",
      args: ["tag", "--list"],
      timeoutMs: undefined,
    });
    expect(result.map((item) => item.label)).toEqual(["release/1.0", "feature/search"]);
    expect(result[0]?.description).toBe("git tag");
  });

  it("maps tabular output using configured fields", async () => {
    vi.mocked(commandRunner.run).mockResolvedValue({
      stdout: "web\tnginx:latest\tUp 2 hours\napi\tmy-api:dev\tExited (0)\n",
      stderr: "",
      exitCode: 0,
    });

    const provider = new CommandListSpecProvider(commandRunner);
    const result = await provider.suggest({
      queryContext: commandContext("docker logs w"),
      command: "docker",
      args: ["logs", "w"],
      binding: {
        providerId: "command-list",
        params: {
          program: "docker",
          args: ["ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.Status}}"],
          labelField: 0,
          descriptionField: 1,
          itemLabel: "container",
        },
      },
    });

    expect(result).toEqual([
      {
        label: "web",
        description: "nginx:latest",
      },
    ]);
  });

  it("does not start the same command again while a previous load is still running", async () => {
    vi.mocked(commandRunner.run).mockReturnValue(new Promise(() => undefined));

    const provider = new CommandListSpecProvider(commandRunner);
    const context = {
      queryContext: commandContext("git checkout re"),
      command: "git",
      args: ["checkout", "re"],
      binding: {
        providerId: "command-list" as const,
        params: {
          program: "git",
          args: ["for-each-ref", "refs/heads"],
          itemLabel: "git branch",
        },
      },
      timeoutMs: 160,
    };

    void provider.suggest(context);
    const result = await provider.suggest(context);

    expect(result).toEqual([]);
    expect(commandRunner.run).toHaveBeenCalledTimes(1);
    expect(commandRunner.run).toHaveBeenCalledWith(
      expect.objectContaining({
        timeoutMs: 160,
      }),
    );
  });
});
