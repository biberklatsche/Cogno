import { Injectable, signal } from "@angular/core";
import { AgentPrograms } from "@cogno/platform/agent-programs";
import { KNOWN_AGENTS, McpCommands } from "./known-agents";

/** Where Cogno stands with one agent, as the panel shows it. */
export type AgentMcpEntry = {
  readonly name: string;
  readonly mcp: McpCommands;
  /** Undefined when the agent did not say: it took too long or did not start. */
  readonly added: boolean | undefined;
  /** Adding or removing is under way. */
  readonly busy: boolean;
  /** Why the last change did not happen. */
  readonly failure?: string;
};

/**
 * Whether Cogno is an MCP server of each installed agent, and the switch for
 * it. Asked of the agents themselves (`claude mcp get cogno`), so what the
 * user did in the agent counts. One per block, and a block lives for one
 * opening of the settings: the agents are asked once per opening, and again
 * only when the user asks. Agents that are not installed are left out.
 */
@Injectable()
export class AgentMcpSetupService {
  private readonly entriesSignal = signal<ReadonlyArray<AgentMcpEntry>>([]);
  readonly entries = this.entriesSignal.asReadonly();
  /** Counts the times the agents were asked: only the last answer counts. */
  private asking = 0;

  constructor(private readonly programs: AgentPrograms) {}

  async refresh(): Promise<void> {
    const asking = ++this.asking;
    const found = await Promise.all(
      KNOWN_AGENTS.map(async (agent) => {
        const mcp = agent.mcp;
        if (!mcp) return undefined;
        const run = await this.programs
          .run(mcp.program, mcp.get)
          .catch(() => ({ found: false, exitCode: null }));
        if (!run.found) return undefined;
        const added = addedBy(run.exitCode);
        return {
          name: agent.name,
          mcp,
          added,
          busy: false,
          failure: added === undefined ? silentText(agent.name) : undefined,
        };
      }),
    );
    // An older ask that ends last would show what was before.
    if (asking !== this.asking) return;
    // An entry with a change under way keeps what it shows: the change
    // asks the agent itself when it is done.
    const busy = new Map(
      this.entries()
        .filter((entry) => entry.busy)
        .map((entry) => [entry.name, entry]),
    );
    this.entriesSignal.set(
      found.filter((entry) => entry !== undefined).map((entry) => busy.get(entry.name) ?? entry),
    );
  }

  /** Adds Cogno to the agent, or removes it. */
  async change({ name, mcp }: AgentMcpEntry, add: boolean): Promise<void> {
    this.patch(name, { busy: true, failure: undefined });
    try {
      const args = add ? mcp.add(await this.programs.starterPath()) : mcp.remove;
      await this.programs.run(mcp.program, args);
      // What the agent has now, whatever it said: that is what counts.
      const check = await this.programs.run(mcp.program, mcp.get);
      const added = addedBy(check.exitCode);
      this.patch(name, {
        busy: false,
        added,
        failure:
          added === add
            ? undefined
            : added === undefined
              ? silentText(name)
              : failureText(name, add),
      });
    } catch {
      this.patch(name, { busy: false, failure: failureText(name, add) });
    }
  }

  private patch(name: string, change: Partial<AgentMcpEntry>): void {
    this.entriesSignal.update((entries) =>
      entries.map((entry) => (entry.name === name ? { ...entry, ...change } : entry)),
    );
  }
}

/** What `mcp get` says: 0 is there, another code is not, none is no answer. */
function addedBy(exitCode: number | null): boolean | undefined {
  return exitCode === null ? undefined : exitCode === 0;
}

function silentText(name: string): string {
  return `${name} did not answer.`;
}

function failureText(name: string, add: boolean): string {
  return add ? `Could not add Cogno to ${name}.` : `Could not remove Cogno from ${name}.`;
}
