import { ChangeDetectionStrategy, Component, computed, DestroyRef, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { SessionApi } from "@cogno/core/api/session-api";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { groupByWorkspace, ProgramRecord, ProgramState } from "@cogno/shared/domain";
import {
  MachineBadgeComponent,
  StatusIndicator,
  StatusIndicatorComponent,
  TabChipComponent,
  TileComponent,
  TooltipDirective,
  WorkspaceGroupComponent,
} from "@cogno/shared/ui";
import { interval } from "rxjs";
import { AGENT_STATUS_SPECS } from "./coding-agent-animation";
import { ActiveAgent, CodingAgentStatusService } from "./coding-agent-status.service";

/** How often the elapsed time on a working card is refreshed. */
const ELAPSED_TICK_MS = 1000;

const STATE_LABELS: Record<ProgramState, string> = {
  working: "Working",
  blocked: "Needs you",
  error: "Error",
  done: "Done",
  idle: "Idle",
};

/** What a blocked agent waits for, where it said. */
const BLOCKED_LABELS = {
  permission: "Needs permission",
  question: "Has a question",
  auth: "Needs a login",
} as const;

/** The states in the order the summary names them. */
const SUMMARY_ORDER: ReadonlyArray<ProgramState> = ["working", "blocked", "error", "done", "idle"];

/** "Needs permission", "Working". */
function stateLabel(record: ProgramRecord): string {
  return (record.blockedOn && BLOCKED_LABELS[record.blockedOn]) || STATE_LABELS[record.state];
}

/** "2 working", "1 needs you", "2 errors". */
function summaryLabel(state: ProgramState, count: number): string {
  if (state === "blocked") return `${count} ${count === 1 ? "needs" : "need"} you`;
  if (state === "error") return `${count} ${count === 1 ? "error" : "errors"}`;
  return `${count} ${state}`;
}

@Component({
  selector: "app-coding-agents-side",
  standalone: true,
  imports: [
    TooltipDirective,
    StatusIndicatorComponent,
    TileComponent,
    TabChipComponent,
    WorkspaceGroupComponent,
    MachineBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="agents-panel">
      <header class="panel-header">
        <div class="summary">
          @for (entry of summary(); track entry.state) {
            <span class="summary-chip" [class]="entry.state"><span>{{ entry.label }}</span></span>
          }
        </div>
      </header>

      <div class="active-list">
        @if (activeAgents().length === 0) {
          <div class="empty-state">
            <span>No agents currently active</span>
          </div>
        }
        @for (group of groups(); track group.workspaceId) {
          <app-workspace-group [name]="group.workspaceName" [color]="group.workspaceColor ?? ''">
          @for (agent of group.items; track agent.terminalId) {
            <button
              type="button"
              appTile
              class="agent-card"
              [class]="agent.report.state"
              [focused]="agent.terminalId === focusedTerminalId()"
              [tint]="needsYou(agent) ? 'var(--agent-state-color)' : undefined"
              (click)="navigateTo(agent)"
            >
              <div class="agent-state">
                <app-status-indicator [indicator]="statusIndicator(agent)" />
                <span class="state-label">
                  {{ stateLabel(agent.report) }}
                  @if (agent.report.state === "working") {
                    · {{ elapsed(agent) }}
                  }
                </span>
                @if (agent.report.progress !== undefined) {
                  <span class="agent-progress">{{ agent.report.progress }}%</span>
                }
                <span class="agent-badge"><span>{{ agent.name }}</span></span>
              </div>
              @if (agent.report.title; as title) {
                <span class="agent-task" [appTooltip]="title">{{ title }}</span>
              }
              @if (agent.report.msg; as msg) {
                <span class="agent-detail" [appTooltip]="msg">{{ msg }}</span>
              }
              @if (agent.others.length > 0) {
                <div class="agent-others">
                  @for (other of agent.others; track other.id) {
                    <span class="agent-other" [class]="other.state" [appTooltip]="stateLabel(other)">
                      <span>{{ other.title ?? other.id }}</span>
                      @if (other.progress !== undefined) {
                        <span class="agent-progress">{{ other.progress }}%</span>
                      }
                      @if (other.msg) {
                        <span class="other-msg">{{ other.msg }}</span>
                      }
                    </span>
                  }
                </div>
              }
              <div class="agent-footer">
                <app-tab-chip
                  class="agent-tab"
                  [title]="agent.placement?.tabTitle ?? agent.cwd ?? ''"
                  [color]="agent.placement?.tabColor"
                  [tooltip]="agent.cwd ?? ''"
                ></app-tab-chip>
                @if (agent.placement?.machine; as machine) {
                  <app-machine-badge [name]="machine"></app-machine-badge>
                }
              </div>
            </button>
          }
          </app-workspace-group>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      font-size: var(--panel-font-size);
      display: block;
      height: 100%;
    }

    .agents-panel {
      display: flex;
      flex-direction: column;
      height: 100%;
      gap: 0;
    }

    .panel-header {
      display: flex;
      align-items: center;
      padding: 0.25rem 0;
    }

    .summary {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.3rem;
      min-width: 0;
    }

    .summary-chip {
      display: inline-flex;
      align-items: center;
      height: 1.4rem;
      padding: 0 0.55rem;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 500;
      white-space: nowrap;
      color: var(--agent-state-color);
      background: color-mix(in srgb, var(--agent-state-color) 14%, transparent);
    }

    /* Trims the text to cap height and baseline, so capitals and digits sit in the optical centre whatever the font. */
    .summary-chip > span,
    .agent-badge > span {
      text-box: trim-both cap alphabetic;
    }

    .working { --agent-state-color: var(--color-info); }
    .blocked { --agent-state-color: var(--color-warning); }
    .error { --agent-state-color: var(--color-error); }
    .done { --agent-state-color: var(--color-success); }
    .idle { --agent-state-color: color-mix(in srgb, var(--foreground-color) 65%, transparent); }

    .active-list {
      display: flex;
      flex-direction: column;
      flex: 1;
      overflow-y: auto;
      min-height: 0;
    }

    .empty-state {
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 1;
      padding: 2rem 1rem;
      font-size: 0.85rem;
      opacity: 0.5;
      text-align: center;
    }

    /* One card = fixed slots: state, task, detail, then the tab. */
    .agent-card {
      flex: 1 1 400px;
      min-width: 265px;
    }

    /* The tab on the right, the machine beside it. */
    .agent-footer {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 0.75rem;
      font-size: 0.75rem;
      line-height: 1.4;
    }

    .agent-tab {
      flex-shrink: 0;
      max-width: 70%;
    }

    .agent-progress {
      font-variant-numeric: tabular-nums;
      opacity: 0.75;
    }

    /* What else is reported in the terminal: one line each, its state as a dot. */
    .agent-others {
      display: flex;
      flex-direction: column;
      gap: 0.15rem;
      font-size: 0.75rem;
      line-height: 1.4;
    }

    .agent-other {
      display: flex;
      align-items: baseline;
      gap: 0.4rem;
      min-width: 0;
    }

    .agent-other::before {
      content: "";
      width: 0.45rem;
      height: 0.45rem;
      border-radius: 50%;
      flex-shrink: 0;
      background: var(--agent-state-color);
    }

    .agent-other > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .other-msg {
      opacity: 0.6;
    }

    .agent-badge {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 18px;
      font-size: 0.7rem;
      padding: 0 6px;
      min-width: 18px;
      border-radius: 9px;
      background-color: var(--color-black);
      color: var(--color-white);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .agent-task {
      font-size: 0.9rem;
      font-weight: 500;
      line-height: 1.35;
      /* One line, always: cards stay the same height, the tooltip carries the full prompt. */
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-card.done .agent-task {
      opacity: 0.75;
    }

    /* The row is in the state's colour, which is the one the face has for its mood; an idle face has none and takes the row's. */
    .agent-state {
      display: flex;
      align-items: center;
      gap: 0.45rem;
      height: 1.5rem;
      font-size: 0.85rem;
      color: var(--agent-state-color);
    }

    /* A little larger than the text beside it. */
    .agent-state app-status-indicator {
      width: 18px;
      height: 18px;
    }

    .state-label {
      font-weight: 500;
      white-space: nowrap;
    }

    .agent-detail {
      font-size: 0.75rem;
      line-height: 1.4;
      font-family: monospace;
      opacity: 0.65;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-card.blocked .agent-detail,
    .agent-card.error .agent-detail {
      color: var(--agent-state-color);
      opacity: 0.9;
    }

  `,
})
export class CodingAgentsSideComponent {
  readonly activeAgents = this.statusService.activeAgents;
  readonly groups = computed(() =>
    groupByWorkspace(this.activeAgents(), (agent) => agent.placement),
  );
  /** How many agents are in each state, the states nobody is in left out. */
  readonly summary = computed(() =>
    SUMMARY_ORDER.map((state) => ({
      state,
      count: this.activeAgents().filter((agent) => agent.report.state === state).length,
    }))
      .filter(({ count }) => count > 0)
      .map(({ state, count }) => ({ state, label: summaryLabel(state, count) })),
  );

  /** Ticks every second while an agent works, so its elapsed time stays current. */
  private readonly now = signal(Date.now());
  private readonly hasWorkingAgent = computed(() =>
    this.activeAgents().some((agent) => agent.report.state === "working"),
  );

  private readonly focusedTerminalIdSignal = signal<string | undefined>(undefined);
  readonly focusedTerminalId = this.focusedTerminalIdSignal.asReadonly();

  constructor(
    private readonly statusService: CodingAgentStatusService,
    private readonly navigator: TerminalNavigator,
    sessionApi: SessionApi,
    destroyRef: DestroyRef,
  ) {
    // Highlight the agent whose terminal is the bound (focused) session.
    sessionApi.boundSession$.pipe(takeUntilDestroyed(destroyRef)).subscribe((boundSession) => {
      this.focusedTerminalIdSignal.set(
        boundSession.status === "active" ? boundSession.session.identity.terminalId : undefined,
      );
    });

    interval(ELAPSED_TICK_MS)
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => {
        if (this.hasWorkingAgent()) this.now.set(Date.now());
      });
  }

  navigateTo(agent: ActiveAgent): void {
    this.navigator.navigateToTerminal(agent.terminalId).catch((error: unknown) => {
      console.error("[coding-agents-side] Failed to navigate to terminal:", error);
    });
  }

  /** Time spent working: "42s", "3m 05s", "1h 12m". */
  elapsed(agent: ActiveAgent): string {
    const seconds = Math.max(0, Math.floor((this.now() - agent.since) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
  }

  readonly stateLabel = stateLabel;

  /** A card that needs the user is tinted as a whole, not just marked. */
  needsYou(agent: ActiveAgent): boolean {
    return agent.report.state === "blocked" || agent.report.state === "error";
  }

  /** The card shows the same face as the agent's tab. */
  statusIndicator(agent: ActiveAgent): StatusIndicator {
    return AGENT_STATUS_SPECS[agent.report.state].indicator;
  }
}
