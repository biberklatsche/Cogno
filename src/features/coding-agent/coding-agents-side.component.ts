import { ChangeDetectionStrategy, Component, computed, DestroyRef, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { SessionApi } from "@cogno/core/api/session-api";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { Opener } from "@cogno/platform/opener";
import { groupByWorkspace } from "@cogno/shared/domain";
import {
  CopyEditDeleteComponent,
  IconComponent,
  MachineBadgeComponent,
  SpinnerComponent,
  StatusIndicator,
  StatusIndicatorComponent,
  TabChipComponent,
  TileComponent,
  TooltipDirective,
  WorkspaceGroupComponent,
} from "@cogno/shared/ui";
import { interval } from "rxjs";
import { AGENT_STATUS_SPECS } from "./coding-agent-animation";
import { CodingAgentStartupService } from "./coding-agent-startup.service";
import { ActiveAgent, CodingAgentStatusService } from "./coding-agent-status.service";
import type { ICodingAgentProvider } from "./ports";

/** How often the elapsed time on a working card is refreshed. */
const ELAPSED_TICK_MS = 1000;

/**
 * What a card says about its agent. Splits "ready" into done (a task was worked on)
 * and idle (nothing asked yet), so the summary and the card never disagree.
 */
type CardState = "working" | "question" | "error" | "done" | "idle";

export function cardState(agent: ActiveAgent): CardState {
  if (agent.status !== "ready") return agent.status;
  return agent.task ? "done" : "idle";
}

const CARD_STATE_LABELS: Record<CardState, string> = {
  working: "Working",
  question: "Needs you",
  error: "Error",
  done: "Done",
  idle: "Idle",
};

/** "1 subagent", "2 subagents". */
export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

@Component({
  selector: "app-coding-agents-side",
  standalone: true,
  imports: [
    IconComponent,
    SpinnerComponent,
    TooltipDirective,
    StatusIndicatorComponent,
    CopyEditDeleteComponent,
    TileComponent,
    TabChipComponent,
    WorkspaceGroupComponent,
    MachineBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="agents-panel">
      @if (view() === "active") {
        <header class="panel-header">
          <div class="summary">
            @if (summary().working > 0) {
              <span class="summary-chip working"><span>{{ summary().working }} working</span></span>
            }
            @if (summary().question > 0) {
              <span class="summary-chip question"><span>{{ countOf(summary().question, "needs you", "need you") }}</span></span>
            }
            @if (summary().error > 0) {
              <span class="summary-chip error"><span>{{ countOf(summary().error, "error") }}</span></span>
            }
            @if (summary().done > 0) {
              <span class="summary-chip done"><span>{{ summary().done }} done</span></span>
            }
            @if (summary().idle > 0) {
              <span class="summary-chip idle"><span>{{ summary().idle }} idle</span></span>
            }
          </div>
          <div class="header-actions">
            <button
              type="button"
              class="button icon-button"
              appTooltip="Agent settings"
              (click)="showDetected()"
            >
              <app-icon name="mdiCog"></app-icon>
            </button>
          </div>
        </header>

        <div class="active-list">
          @for (machine of notSharing(); track machine) {
            <!-- Else the panel looked as if nothing ran there. -->
            <div class="not-sharing">{{ machine }} does not share its agents.</div>
          }
          @if (activeAgents().length === 0) {
            <div class="empty-state">
              <span>No agents currently active</span>
            </div>
          }
          @for (group of groups(); track group.workspaceId) {
            <app-workspace-group [name]="group.workspaceName" [color]="group.workspaceColor ?? ''">
            @for (agent of group.items; track agent.sessionId) {
              <button
                type="button"
                appTile
                class="agent-card"
                [class]="cardState(agent)"
                [class.unplaced]="!agent.terminalId"
                [focused]="!!agent.terminalId && agent.terminalId === focusedTerminalId()"
                [tint]="needsYou(agent) ? 'var(--agent-state-color)' : undefined"
                (click)="navigateTo(agent)"
              >
                <div class="agent-state">
                  <app-status-indicator [indicator]="statusIndicator(agent)" />
                  <span class="state-label">
                    {{ statusLabel(agent) }}
                    @if (agent.status === "working") {
                      · {{ elapsed(agent) }}
                    }
                  </span>
                  @if (agent.subagentCount > 0) {
                    <span class="subagent-pill"><span>{{ countOf(agent.subagentCount, "subagent") }}</span></span>
                  }
                  <span class="agent-identity">
                    @if (agent.model) {
                      <span class="agent-model" [appTooltip]="agent.model">{{ agent.model }}</span>
                    }
                    @if (agent.providerName) {
                      <span class="agent-badge"><span>{{ agent.providerName }}</span></span>
                    }
                  </span>
                </div>
                @if (agent.task) {
                  <span class="agent-task" [appTooltip]="agent.task">{{ agent.task }}</span>
                } @else {
                  <span class="agent-task placeholder">No prompt yet</span>
                }
                <span class="agent-detail" [appTooltip]="detail(agent) ?? ''">{{ detail(agent) ?? "" }}</span>
                <div class="agent-footer">
                  @if (agent.terminalId) {
                    <app-tab-chip
                      class="agent-tab"
                      [title]="agent.placement?.tabTitle ?? agent.cwd ?? ''"
                      [color]="agent.placement?.tabColor"
                      [tooltip]="agent.cwd ?? ''"
                    ></app-tab-chip>
                    @if (agent.placement?.machine; as machine) {
                      <app-machine-badge [name]="machine"></app-machine-badge>
                    }
                  } @else {
                    <span class="agent-folder" [appTooltip]="unplacedTooltip(agent)">
                      <app-icon name="mdiFolderOutline"></app-icon>
                      <span>{{ folderName(agent.cwd) }}</span>
                    </span>
                  }
                </div>
              </button>
            }
            </app-workspace-group>
          }
        </div>
      } @else {
        <header class="panel-header">
          <span class="panel-title">Settings</span>
          <div class="header-actions">
            <button
              type="button"
              class="button icon-button"
              appTooltip="Detect agents"
              [disabled]="isScanning()"
              (click)="rescan()"
            >
              @if (isScanning()) {
                <app-spinner></app-spinner>
              } @else {
                <app-icon name="mdiRefresh"></app-icon>
              }
            </button>
            <button
              type="button"
              class="button icon-button"
              appTooltip="Back to active agents"
              (click)="showActive()"
            >
              <app-icon name="mdiArrowLeft"></app-icon>
            </button>
          </div>
        </header>

        <div class="detected-list">
          @if (installedProviders().length === 0 && !isScanning()) {
            <span class="detected-empty">No agents found</span>
          }
          @for (entry of installedProviders(); track entry.provider.id) {
            <div class="detected-entry">
              <app-icon
                class="detected-icon"
                [class.hook-missing]="!entry.hasHook"
                [name]="entry.hasHook ? 'mdiRobot' : 'mdiRobotOff'"
                [appTooltip]="entry.hasHook ? 'Hook installed' : 'Hook not installed'"
              ></app-icon>
              <span class="detected-name">
                <span>{{ entry.provider.name }}</span>
                @if (!entry.hasCli) {
                  <span class="cli-missing">
                    CLI not found.
                    <button type="button" class="link" (click)="openInstallPage(entry.provider)">How to install</button>
                  </span>
                }
              </span>
              @if (entry.hasHook) {
                <app-copy-edit-delete
                  class="hook-action"
                  [enableEdit]="false"
                  [enableDelete]="true"
                  (onEvent)="$event === 'delete' && removeHook(entry.provider)"
                ></app-copy-edit-delete>
              } @else {
                <button
                  type="button"
                  class="button icon-button hook-action"
                  [appTooltip]="'Install hook'"
                  (click)="installHook(entry.provider)"
                >
                  <app-icon name="mdiPlus"></app-icon>
                </button>
              }
            </div>
          }
        </div>
      }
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
      justify-content: space-between;
      gap: 0.5rem;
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
    .subagent-pill > span,
    .agent-badge > span {
      text-box: trim-both cap alphabetic;
    }

    .working { --agent-state-color: var(--color-blue); }
    .question { --agent-state-color: var(--color-yellow); }
    .error { --agent-state-color: var(--color-red); }
    .done { --agent-state-color: var(--color-green); }
    .idle { --agent-state-color: color-mix(in srgb, var(--foreground-color) 65%, transparent); }

    .header-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      flex: 1;
      gap: 0.25rem;
    }

    .detected-list {
      display: flex;
      flex-direction: column;
      gap: 0.15rem;
      padding: 0.5rem 0;
    }

    .detected-empty {
      font-size: 0.8rem;
      opacity: 0.5;
      padding: 0.25rem 0;
    }

    /* Sized to the 26px icon-button at the end of the row (18px icon inside). */
    .detected-entry {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-height: 26px;
      font-size: 1rem;
    }

    .detected-icon {
      width: 18px;
      height: 18px;
      opacity: 0.6;
      flex-shrink: 0;
    }

    .detected-name {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .cli-missing {
      font-size: 0.8rem;
      color: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
    }

    .link {
      background: none;
      border: none;
      color: var(--highlight-color);
      font: inherit;
      padding: 0;
      text-underline-offset: 2px;
      cursor: pointer;
    }

    .link:hover {
      text-decoration: underline;
    }

    .hook-missing {
      color: var(--color-warning, #ff9800);
      opacity: 0.8;
    }

    .hook-action {
      flex-shrink: 0;
    }

    button.hook-action {
      color: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);

      &:hover {
        color: var(--foreground-color);
      }
    }

    .active-list {
      display: flex;
      flex-direction: column;
      flex: 1;
      overflow-y: auto;
      min-height: 0;
    }

    .not-sharing {
      padding: 0.25rem 0.5rem;
      font-size: 0.8rem;
      opacity: 0.6;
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

    /* Changed files on the left, the tab on the right, even when there are no files. */
    .agent-footer {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      font-size: 0.75rem;
      line-height: 1.4;
      /* Fixed height: every card is the same height. */
      height: 1.4em;
    }

    .agent-tab {
      flex-shrink: 0;
      max-width: 55%;
      margin-left: auto;
    }

    /* A session whose terminal is not settled shows its folder where the tab would be. */
    .agent-folder {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      min-width: 0;
      max-width: 55%;
      margin-left: auto;
      opacity: 0.6;
    }

    .agent-folder app-icon {
      width: 14px;
      height: 14px;
      flex-shrink: 0;
    }

    .agent-folder > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .agent-card.unplaced {
      cursor: default;
      border-style: dashed;
    }

    .agent-badge {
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

    /* Model and provider sit at the end of the state line; the model gives way first when it is narrow. */
    .agent-identity {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      min-width: 0;
      margin-left: auto;
    }

    .agent-model {
      min-width: 0;
      font-size: 0.75rem;
      color: var(--foreground-color);
      opacity: 0.55;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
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

    .agent-task.placeholder {
      font-style: italic;
      font-weight: 400;
      opacity: 0.5;
    }

    .agent-card.done .agent-task {
      opacity: 0.75;
    }

    /* The animation stands free, as it does in the tab header; only the label carries the state colour. */
    .agent-state {
      display: flex;
      align-items: center;
      gap: 0.45rem;
      /* Fixed height: the subagent pill must not push the line below. */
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

    .subagent-pill {
      display: inline-flex;
      align-items: center;
      height: 1.4rem;
      padding: 0 0.55rem;
      border-radius: 999px;
      font-weight: 500;
      white-space: nowrap;
      color: var(--foreground-color);
      background: color-mix(in srgb, var(--foreground-color) 10%, transparent);
    }

    .agent-detail {
      font-size: 0.75rem;
      line-height: 1.4;
      /* Fixed height: an empty detail line must not shrink the card. */
      height: 1.4em;
      font-family: monospace;
      opacity: 0.65;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .agent-card.question .agent-detail,
    .agent-card.error .agent-detail {
      color: var(--agent-state-color);
      opacity: 0.9;
    }

  `,
})
export class CodingAgentsSideComponent {
  readonly installedProviders = this.startupService.installedProviders;
  readonly isScanning = this.startupService.isScanning;
  readonly activeAgents = this.statusService.activeAgents;
  readonly notSharing = this.statusService.notSharing;
  readonly groups = computed(() =>
    groupByWorkspace(this.activeAgents(), (agent) => agent.placement),
  );
  readonly summary = computed(() => {
    const counts: Record<CardState, number> = {
      working: 0,
      question: 0,
      error: 0,
      done: 0,
      idle: 0,
    };
    for (const agent of this.activeAgents()) counts[cardState(agent)] += 1;
    return counts;
  });
  readonly view = signal<"active" | "detected">("active");

  /** Ticks every second while an agent works, so its elapsed time stays current. */
  private readonly now = signal(Date.now());
  private readonly hasWorkingAgent = computed(() =>
    this.activeAgents().some((agent) => agent.status === "working"),
  );

  private readonly focusedTerminalIdSignal = signal<string | undefined>(undefined);
  readonly focusedTerminalId = this.focusedTerminalIdSignal.asReadonly();

  constructor(
    private readonly startupService: CodingAgentStartupService,
    private readonly statusService: CodingAgentStatusService,
    private readonly navigator: TerminalNavigator,
    private readonly opener: Opener,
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

  showDetected(): void {
    this.view.set("detected");
  }

  showActive(): void {
    this.view.set("active");
  }

  installHook(provider: ICodingAgentProvider): void {
    void this.startupService.installHook(provider);
  }

  removeHook(provider: ICodingAgentProvider): void {
    void this.startupService.removeHook(provider);
  }

  rescan(): void {
    void this.startupService.rescan();
  }

  openInstallPage(provider: ICodingAgentProvider): void {
    this.opener.openUrl(provider.cli.installUrl).catch((error: unknown) => {
      console.error("[coding-agents-side] Failed to open the install page:", error);
    });
  }

  /** Goes to the agent's terminal; a session whose terminal is not settled has nowhere to go. */
  navigateTo(agent: ActiveAgent): void {
    if (!agent.terminalId) return;
    this.navigator.navigateToTerminal(agent.terminalId).catch((error: unknown) => {
      console.error("[coding-agents-side] Failed to navigate to terminal:", error);
    });
  }

  /** The folder's own name; the tooltip carries the path. */
  folderName(cwd: string | undefined): string {
    if (!cwd) return "Unknown folder";
    const segments = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
    return segments[segments.length - 1] || cwd;
  }

  unplacedTooltip(agent: ActiveAgent): string {
    const where = agent.cwd ?? "an unknown folder";
    return `Running in ${where}. Several terminals run ${agent.providerName} there, so this session cannot be placed yet.`;
  }

  /** Time spent working: "42s", "3m 05s", "1h 12m". */
  elapsed(agent: ActiveAgent): string {
    const seconds = Math.max(0, Math.floor((this.now() - agent.statusSince) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
  }

  readonly countOf = countOf;
  readonly cardState = cardState;

  /** A card that needs the user is tinted as a whole, not just marked. */
  needsYou(agent: ActiveAgent): boolean {
    const state = cardState(agent);
    return state === "question" || state === "error";
  }

  /** The card shows the same face as the agent's tab. */
  statusIndicator(agent: ActiveAgent): StatusIndicator {
    return AGENT_STATUS_SPECS[agent.status].indicator;
  }

  statusLabel(agent: ActiveAgent): string {
    return CARD_STATE_LABELS[cardState(agent)];
  }

  /** The detail line follows the state: the closing message once done, else the last activity. */
  detail(agent: ActiveAgent): string | undefined {
    return agent.status === "ready" ? agent.result : agent.activity;
  }
}
