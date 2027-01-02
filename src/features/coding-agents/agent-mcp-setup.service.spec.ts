import type { AgentProgramRun, AgentPrograms } from "@cogno/platform/agent-programs";
import { describe, expect, it, vi } from "vitest";
import { AgentMcpSetupService } from "./agent-mcp-setup.service";

/** Agents as installed: what `mcp get cogno` exits with, absent when not installed. */
function programsWith(installed: Record<string, number>) {
  const state = { ...installed };
  const run = vi.fn(
    async (program: string, args: ReadonlyArray<string>): Promise<AgentProgramRun> => {
      if (!(program in state)) return { found: false, exitCode: null };
      if (args[1] === "add") state[program] = 0;
      if (args[1] === "remove") state[program] = 1;
      return { found: true, exitCode: args[1] === "get" ? state[program] : 0 };
    },
  );
  const programs = {
    run,
    starterPath: vi.fn().mockResolvedValue("/home/me/.cogno/bin/cogno"),
  } as unknown as AgentPrograms;
  return { programs, run };
}

describe("AgentMcpSetupService", () => {
  it("lists only the agents that are installed, with whether Cogno is theirs", async () => {
    const { programs } = programsWith({ claude: 0 });
    const service = serviceWith(programs);

    await service.refresh();

    expect(service.entries()).toMatchObject([{ name: "Claude Code", added: true, busy: false }]);
  });

  it("does not call an agent that gave no answer one without Cogno", async () => {
    const { programs } = programsWith({ claude: 0 });
    vi.mocked(programs.run).mockImplementation(async (program) =>
      program === "claude" ? { found: true, exitCode: null } : { found: false, exitCode: null },
    );
    const service = serviceWith(programs);

    await service.refresh();

    expect(service.entries()).toMatchObject([
      { name: "Claude Code", added: undefined, failure: "Claude Code did not answer." },
    ]);
  });

  it("keeps an entry whose change is under way when a new answer of the agents comes", async () => {
    const { programs, run } = programsWith({ claude: 1 });
    const service = serviceWith(programs);
    await service.refresh();
    const agent = run.getMockImplementation();
    let finishAdd: () => void = () => undefined;
    // The add takes until the test lets it finish; then the agent has Cogno.
    run.mockImplementationOnce(
      (program, args) =>
        new Promise((resolve) => {
          finishAdd = () => resolve(agent?.(program, args) ?? { found: true, exitCode: 0 });
        }),
    );

    const adding = service.change(onlyEntry(service), true);
    await vi.waitFor(() =>
      expect(run).toHaveBeenCalledWith("claude", expect.arrayContaining(["add"])),
    );
    await service.refresh();
    expect(service.entries()).toMatchObject([{ name: "Claude Code", busy: true }]);

    finishAdd();
    await adding;
    expect(service.entries()).toMatchObject([{ name: "Claude Code", added: true, busy: false }]);
  });

  it("shows the answer of the last ask, not of one that ends later", async () => {
    const { programs, run } = programsWith({ claude: 1 });
    const service = serviceWith(programs);
    let finishFirst: () => void = () => undefined;
    run.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = () => resolve({ found: true, exitCode: 1 });
        }),
    );

    const first = service.refresh();
    run.mockImplementation(async (program) =>
      program === "claude" ? { found: true, exitCode: 0 } : { found: false, exitCode: null },
    );
    await service.refresh();
    finishFirst();
    await first;

    expect(service.entries()).toMatchObject([{ name: "Claude Code", added: true }]);
  });

  it("adds Cogno with the agent's own command and the starter's path", async () => {
    const { programs, run } = programsWith({ claude: 1 });
    const service = serviceWith(programs);
    await service.refresh();

    await service.change(onlyEntry(service), true);

    expect(run).toHaveBeenCalledWith("claude", [
      "mcp",
      "add",
      "--scope",
      "user",
      "cogno",
      "--",
      "/home/me/.cogno/bin/cogno",
      "mcp",
    ]);
    expect(service.entries()).toMatchObject([
      { name: "Claude Code", added: true, busy: false, failure: undefined },
    ]);
  });

  it("removes Cogno again", async () => {
    const { programs, run } = programsWith({ claude: 0 });
    const service = serviceWith(programs);
    await service.refresh();

    await service.change(onlyEntry(service), false);

    expect(run).toHaveBeenCalledWith("claude", ["mcp", "remove", "cogno"]);
    expect(service.entries()[0]?.added).toBe(false);
  });

  it("says so when the agent did not take the change, and shows what it has", async () => {
    const { programs } = programsWith({ claude: 1 });
    // Claude refuses: whatever it is asked, Cogno stays out.
    vi.mocked(programs.run).mockImplementation(async (program) =>
      program === "claude" ? { found: true, exitCode: 1 } : { found: false, exitCode: null },
    );
    const service = serviceWith(programs);
    await service.refresh();

    await service.change(onlyEntry(service), true);

    expect(service.entries()).toMatchObject([
      {
        name: "Claude Code",
        added: false,
        busy: false,
        failure: "Could not add Cogno to Claude Code.",
      },
    ]);
  });
});

function serviceWith(programs: AgentPrograms) {
  return new AgentMcpSetupService(programs);
}

function onlyEntry(service: AgentMcpSetupService) {
  const [entry] = service.entries();
  if (!entry) throw new Error("no agent listed");
  return entry;
}
