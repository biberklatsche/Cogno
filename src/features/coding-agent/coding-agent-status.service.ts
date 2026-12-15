import { computed, Injectable, Signal, signal } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { ProgramStatusPort, TerminalProgramStatus } from "@cogno/core/api/program-status-port";
import { TerminalAnimationPort } from "@cogno/core/api/terminal-animation-port";
import { TerminalMonitorPort } from "@cogno/core/api/terminal-monitor-port";
import { TerminalPlacement, TerminalPlacementPort } from "@cogno/core/api/terminal-placement-port";
import { ProgramRecord, ProgramState, TerminalId } from "@cogno/shared/domain";
import { Subscription } from "rxjs";
import { AgentIcon } from "./agent-icons";
import { AGENT_STATUS_REGISTRATION_KEY, AGENT_STATUS_SPECS } from "./coding-agent-animation";
import {
  CODING_AGENT_NOTIFICATION_SOURCE_ID,
  NOTIFIED_STATES,
} from "./coding-agent-notification-source";
import { knownAgent } from "./known-agents";

/** An agent that runs in a terminal, as it reports itself (ARCHITECTURE.md 3.2). */
export type ActiveAgent = {
  readonly terminalId: TerminalId;
  /** What Cogno calls the agent. */
  readonly name: string;
  /** Its logo; none when only its name can stand for it. */
  readonly icon?: AgentIcon;
  /** What the agent itself reports: its state, and its own words. */
  readonly report: ProgramRecord;
  /** What else is reported in its terminal: its subagents, its tasks. What needs the user most comes first. */
  readonly others: ReadonlyArray<ProgramRecord>;
  /** Unix milliseconds since when it is in its state. */
  readonly since: number;
  /** Where its terminal is; none while no tab here shows it and no machine names it. */
  readonly placement?: TerminalPlacement;
  readonly cwd?: string;
  /** What it works on: what it reports, else the title it gave its terminal. */
  readonly task?: string;
};

export type AgentAttention = "error" | "blocked" | undefined;

/**
 * What the agent in a terminal reports: the program at the root - not while
 * only records beneath it are -, if Cogno knows it and it still runs.
 */
function agentOf(
  status: TerminalProgramStatus,
): Pick<ActiveAgent, "name" | "icon" | "report"> | undefined {
  const report = status.records.find((record) => record.id === "");
  const known = status.running ? knownAgent(report?.app) : undefined;
  return report && known ? { name: known.name, icon: known.icon, report } : undefined;
}

/**
 * The coding agents in the terminals, read from what programs report there
 * (`ProgramStatusPort`): one per terminal whose program at the root is a known
 * agent. It shows each on its terminal's busy indicator and notifies when one
 * is done, needs the user or failed.
 */
@Injectable({ providedIn: "root" })
export class CodingAgentStatusService {
  private readonly agents = signal<ReadonlyArray<ActiveAgent>>([]);
  private following?: Subscription;

  readonly activeAgents: Signal<ReadonlyArray<ActiveAgent>> = this.agents.asReadonly();

  /** What needs the user most: an error before a question. */
  readonly attention: Signal<AgentAttention> = computed(() => {
    const states = new Set(this.agents().map((agent) => agent.report.state));
    if (states.has("error")) return "error";
    return states.has("blocked") ? "blocked" : undefined;
  });

  constructor(
    private readonly programs: ProgramStatusPort,
    private readonly animation: TerminalAnimationPort,
    private readonly monitor: TerminalMonitorPort,
    private readonly placement: TerminalPlacementPort,
    private readonly notificationCenterPort: NotificationCenterPort,
  ) {}

  start(): void {
    if (this.following) return;
    this.following = new Subscription();
    this.following.add(this.programs.statuses$.subscribe((statuses) => this.take(statuses)));
    this.following.add(this.placement.changes$.subscribe(() => this.locate()));
    this.following.add(this.monitor.cwdChanges$.subscribe(() => this.locate()));
    this.following.add(
      this.monitor.titleChanges$.subscribe(({ terminalId, title }) =>
        this.retitle(terminalId, title),
      ),
    );
  }

  /** The feature is off: no agent is shown anywhere. */
  stop(): void {
    this.following?.unsubscribe();
    this.following = undefined;
    for (const agent of this.agents()) this.hide(agent.terminalId);
    this.agents.set([]);
  }

  private take(statuses: ReadonlyMap<TerminalId, TerminalProgramStatus>): void {
    const before = new Map(this.agents().map((agent) => [agent.terminalId, agent]));
    const agents: ActiveAgent[] = [];
    for (const status of statuses.values()) {
      const agent = this.agentIn(status, before.get(status.terminalId));
      if (agent) agents.push(agent);
    }
    const now = new Set(agents.map((agent) => agent.terminalId));
    for (const terminalId of before.keys()) {
      if (!now.has(terminalId)) this.hide(terminalId);
    }
    if (agents.length > 0 || before.size > 0) this.agents.set(agents);
  }

  /** The agent `status` is of, shown on its terminal if its state is another than `known`'s. */
  private agentIn(
    status: TerminalProgramStatus,
    known: ActiveAgent | undefined,
  ): ActiveAgent | undefined {
    const reporting = agentOf(status);
    if (!reporting) return undefined;
    const { name, icon, report } = reporting;
    const others = status.records
      .filter((record) => record !== report)
      .sort(
        (one, other) =>
          AGENT_STATUS_SPECS[other.state].priority - AGENT_STATUS_SPECS[one.state].priority,
      );
    const changed = known?.report.state !== report.state;
    const agent: ActiveAgent = {
      terminalId: status.terminalId,
      name,
      icon,
      report,
      others,
      since: known && !changed ? known.since : Date.now(),
      ...this.whereIs(status.terminalId, report),
    };
    if (changed) {
      this.animation.register(
        agent.terminalId,
        AGENT_STATUS_REGISTRATION_KEY,
        AGENT_STATUS_SPECS[report.state],
      );
      if (!status.quiet) this.notify(agent);
    }
    return agent;
  }

  /** A tab was moved or renamed, a shell changed its folder, one on another machine its title. */
  private locate(): void {
    if (this.agents().length === 0) return;
    this.agents.update((agents) =>
      agents.map((agent) => ({
        ...agent,
        placement: undefined,
        cwd: undefined,
        task: undefined,
        ...this.whereIs(agent.terminalId, agent.report),
      })),
    );
  }

  /** The agent retitled its terminal; agents spin their titles, most of them change nothing. */
  private retitle(terminalId: TerminalId, title: string | undefined): void {
    const retitled = this.agents().find((agent) => agent.terminalId === terminalId);
    if (!retitled) return;
    const task = retitled.report.title || title;
    if (task === retitled.task) return;
    this.agents.update((agents) =>
      agents.map((agent) => (agent === retitled ? { ...agent, task } : agent)),
    );
  }

  private whereIs(
    terminalId: TerminalId,
    report: ProgramRecord,
  ): Pick<ActiveAgent, "placement" | "cwd" | "task"> {
    const placement = this.placement.getPlacement(terminalId);
    const cwd = this.monitor.getCwd(terminalId);
    const task = report.title || this.monitor.getTitle(terminalId);
    return {
      ...(placement ? { placement } : {}),
      ...(cwd ? { cwd } : {}),
      ...(task ? { task } : {}),
    };
  }

  private hide(terminalId: TerminalId): void {
    this.animation.unregister(terminalId, AGENT_STATUS_REGISTRATION_KEY);
  }

  private notify(agent: ActiveAgent): void {
    const state: ProgramState = agent.report.state;
    if (state !== "blocked" && state !== "done" && state !== "error") return;
    const notified = NOTIFIED_STATES[state];
    const machine = agent.placement?.machine;
    const who = machine ? `${agent.name} on ${machine}` : agent.name;
    const where = agent.placement?.tabTitle;
    this.notificationCenterPort.dispatch({
      event: { source: CODING_AGENT_NOTIFICATION_SOURCE_ID, id: notified.id },
      header: notified.header,
      body: where ? `${who} in ${where}` : who,
      type: notified.type,
      timestamp: new Date(),
    });
  }
}
