import { SlicePipe } from "@angular/common";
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
import { AGENT_ICONS, AgentIcon, AgentIconName } from "./agent-icons";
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

/** How many of the others in a terminal a card shows each; the rest it counts. */
const MAX_SHOWN_OTHERS = 5;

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
    SlicePipe,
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
              [class.untitled]="!agent.task"
              [focused]="agent.terminalId === focusedTerminalId()"
              [tint]="needsYou(agent) ? 'var(--agent-state-color)' : undefined"
              (click)="navigateTo(agent)"
            >
              <div class="agent-state">
                <app-status-indicator class="agent-face" [indicator]="face(agent.report.state)" />
                <span class="state-label">{{ stateLabel(agent.report) }}</span>
                @if (agent.report.progress !== undefined) {
                  <span class="agent-progress">{{ agent.report.progress }}%</span>
                }
                <span class="agent-others">
                  @for (other of agent.others | slice: 0 : maxShownOthers; track other.id) {
                    <app-status-indicator
                      class="agent-other"
                      [class]="other.state"
                      [indicator]="face(other.state)"
                      [appTooltip]="otherLabel(other)"
                      [appTooltipSecondary]="other.msg"
                    />
                  }
                  @if (agent.others.length > maxShownOthers) {
                    <span class="agent-others-more">+{{ agent.others.length - maxShownOthers }}</span>
                  }
                </span>
                @if (agent.icon; as icon) {
                  <svg
                    class="agent-icon"
                    viewBox="0 0 24 24"
                    role="img"
                    [attr.aria-label]="agent.name"
                    [appTooltip]="agent.name"
                  >
                    @for (path of icons[icon]; track $index) {
                      <path fill-rule="evenodd" [attr.d]="path.d" [attr.opacity]="path.opacity" />
                    }
                  </svg>
                } @else {
                  <span class="agent-name">{{ agent.name }}</span>
                }
              </div>
              <span class="agent-task" [appTooltip]="agent.task ?? ''">{{ agent.task }}</span>
              <span class="agent-detail" [appTooltip]="agent.report.msg ?? ''">{{ agent.report.msg }}</span>
              <div class="agent-footer">
                @if (agent.report.state === "working") {
                  <span class="agent-elapsed">{{ elapsed(agent) }}</span>
                }
                <app-tab-chip
                  class="agent-tab"
                  [title]="tabLabel(agent)"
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
    .summary-chip > span {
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

    /* One card = fixed slots: state, task, detail, then the tab. Each keeps
       its place when it has nothing to say, so every card is as high as the
       others and none moves when an agent reports. What it says stands at
       the top: a task it did not name leaves its place below the detail. */
    .agent-card {
      flex: 1 1 400px;
      min-width: 265px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas: "state" "task" "detail" "footer";
    }

    .agent-card.untitled {
      grid-template-areas: "state" "detail" "task" "footer";
    }

    /* How long it works on the left, the tab on the right, the machine beside it. */
    .agent-footer {
      grid-area: footer;
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 0.75rem;
      font-size: 0.75rem;
      line-height: 1.4;
    }

    .agent-elapsed {
      margin-right: auto;
    }

    .agent-tab {
      flex-shrink: 0;
      max-width: 70%;
    }

    .agent-progress {
      opacity: 0.75;
    }

    .agent-progress,
    .agent-elapsed,
    .agent-others-more {
      font-variant-numeric: tabular-nums;
    }

    /* What is said quietly: the state is what counts. */
    .agent-name,
    .agent-icon,
    .agent-elapsed,
    .agent-others-more {
      font-size: 0.75rem;
      color: var(--foreground-color);
      opacity: 0.65;
    }

    /* What else is reported in the terminal: the agent's face each, small
       and in its state's colour; what it says is its tooltip. Beyond the
       first few they are counted. On a card too narrow for them they are
       cut off, not laid over the agent's logo or name. */
    .agent-others {
      display: flex;
      align-items: center;
      gap: 0.3rem;
      flex: 1 1 0;
      min-width: 0;
      overflow: hidden;
    }

    .agent-other {
      width: 15px;
      height: 15px;
      color: var(--agent-state-color);
    }

    .agent-name {
      white-space: nowrap;
      flex-shrink: 0;
    }

    /* The agent's logo, smaller than the face: the state is what counts. */
    .agent-icon {
      flex-shrink: 0;
      width: 16px;
      height: 16px;
      fill: currentColor;
    }

    .agent-task {
      grid-area: task;
      font-size: 0.9rem;
      font-weight: 500;
      line-height: 1.35;
      min-height: 1.35em;
      /* One line, always: cards stay the same height, the tooltip carries the full prompt. */
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-card.done .agent-task {
      opacity: 0.75;
    }

    /* The row is in the state's colour: the label, and the face, which stands free as it does in the tab header. */
    .agent-state {
      grid-area: state;
      display: flex;
      align-items: center;
      gap: 0.45rem;
      font-size: 1rem;
      color: var(--agent-state-color);
    }

    /* A little larger than the text beside it. */
    .agent-face {
      width: 22px;
      height: 22px;
    }

    .state-label {
      font-weight: 500;
      white-space: nowrap;
    }

    .agent-detail {
      grid-area: detail;
      font-size: 0.75rem;
      line-height: 1.4;
      min-height: 1.4em;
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

  /** The tab, by its title; by the folder when the title says what the card already does. */
  tabLabel(agent: ActiveAgent): string {
    const tabTitle = agent.placement?.tabTitle;
    if (tabTitle && tabTitle !== agent.task) return tabTitle;
    return agent.cwd ?? tabTitle ?? "";
  }

  /** "Explore: Working 40%". */
  otherLabel(other: ProgramRecord): string {
    const progress = other.progress === undefined ? "" : ` ${other.progress}%`;
    return `${other.title ?? other.id}: ${stateLabel(other)}${progress}`;
  }

  /** A card that needs the user is tinted as a whole, not just marked. */
  needsYou(agent: ActiveAgent): boolean {
    return agent.report.state === "blocked" || agent.report.state === "error";
  }

  /** The card shows the same face as the agent's tab. */
  face(state: ProgramState): StatusIndicator {
    return AGENT_STATUS_SPECS[state].indicator;
  }

  readonly icons: Readonly<Record<AgentIconName, AgentIcon>> = AGENT_ICONS;
  readonly maxShownOthers = MAX_SHOWN_OTHERS;
}
