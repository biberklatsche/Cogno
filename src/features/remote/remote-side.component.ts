import { ChangeDetectionStrategy, Component, computed, signal } from "@angular/core";
import { RemoteHost } from "@cogno/core/api/remote-shells-port";
import {
  ConfirmDialogComponent,
  ConfirmDialogData,
  ContextMenuItem,
  ContextMenuOverlayService,
  DialogService,
  IconComponent,
  StatusDotComponent,
  StatusDotState,
  TooltipDirective,
  TreeComponent,
  TreeRowDirective,
  WorkspaceLabelComponent,
} from "@cogno/shared/ui";
import { RemoteHostFormComponent } from "./remote-host-form.component";
import { RemotePairFormComponent } from "./remote-pair-form.component";
import { newShellsOff, RemotePanelService } from "./remote-panel.service";
import { RemoteReachablePrompt } from "./remote-reachable.prompt";
import { RemoteShellRowComponent } from "./remote-shell-row.component";
import { hostNodes, openedHereNodes, RemoteTreeNode } from "./remote-shell-tree";

/** How far the connection to a machine is, as its line says it. */
const CONNECTION_WORDS: Record<RemoteHost["connection"], string> = {
  connected: "connected",
  connecting: "connecting",
  disconnected: "offline",
  failed: "failed",
};

/** How far the connection to a machine is, as the dot before its name says it. */
const CONNECTION_DOTS: Record<RemoteHost["connection"], StatusDotState> = {
  connected: "on",
  connecting: "pending",
  disconnected: "off",
  failed: "failed",
};

/** The way a connection takes, in a word and in a sentence. */
const WAYS: Record<NonNullable<RemoteHost["way"]>, { word: string; hint: string }> = {
  direct: { word: "direct", hint: "Connected directly, from machine to machine." },
  relay: {
    word: "via relay",
    hint: "Connected through the relay, which passes on what it cannot read. Cogno switches to a direct connection as soon as it finds one.",
  },
};

/** The form that is open: one to pair with a machine, or one to rename `host`. */
type OpenForm = { readonly kind: "pair" } | { readonly kind: "host"; readonly host: RemoteHost };

/** How wide the question is, and how wide at most in a narrow window. */
const DIALOG_WIDTH = "32rem";
const DIALOG_MAX_WIDTH = "calc(100vw - 2rem)";

@Component({
  selector: "app-remote-side",
  standalone: true,
  imports: [
    IconComponent,
    RemoteHostFormComponent,
    RemotePairFormComponent,
    RemoteShellRowComponent,
    StatusDotComponent,
    TooltipDirective,
    TreeComponent,
    TreeRowDirective,
    WorkspaceLabelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="remote-panel">
      @if (form(); as open) {
        <!-- A form stands alone, like a page: the arrow leads back to the machines. -->
        <header class="panel-header">
          <span class="panel-title">{{ formTitle() }}</span>
          <button
            type="button"
            class="button icon-button"
            appTooltip="Back to the machines"
            (click)="form.set(null)"
          >
            <app-icon name="mdiArrowLeft"></app-icon>
          </button>
        </header>
        @if (open.kind === "pair") {
          <app-remote-pair-form (closed)="form.set(null)"></app-remote-pair-form>
        } @else {
          <app-remote-host-form [host]="open.host" (closed)="form.set(null)"></app-remote-host-form>
        }
      } @else {
        <header class="panel-header">
          <button
            type="button"
            class="button icon-button"
            appTooltip="Pair with a machine"
            (click)="pair()"
          >
            <app-icon name="mdiPlus"></app-icon>
          </button>
        </header>

        @if (failure(); as reason) {
          <div class="status failure">{{ reason }}</div>
        }

        @if (nodes().length === 0) {
          <div class="status">
            No remotes yet. Pair with another machine to open its shells here.
          </div>
        }

        <!-- Host, its tabs by workspace, and the shells of a tab with several. -->
        <app-tree
          class="hosts"
          [nodes]="nodes()"
          [childrenOf]="childrenOf"
          [keyOf]="keyOf"
          [closedAtFirst]="closedAtFirst"
          [unfetched]="unconnected"
          [plain]="saysOnly"
          (fetch)="connect($event)"
        >
          <ng-template appTreeRow [appTreeRowOf]="nodes()" let-node let-toggle="toggle" let-open="open">
            @switch (node.kind) {
              @case ("host") {
                <div class="host-row">
                  <button
                    type="button"
                    class="host-name"
                    [attr.aria-expanded]="open"
                    (click)="onHost(node.host, toggle)"
                  >
                    <!-- The dot says how far the connection is, as in the settings' lists. -->
                    <app-status-dot [state]="connectionDot(node.host)"></app-status-dot>
                    <span class="name">{{
                      node.host.name
                    }}</span>
                    <span
                      class="connection"
                      [appTooltip]="connectionHint(node.host)"
                      >{{ connectionWord(node.host) }}</span
                    >
                  </button>
                  <!-- The tooltip is the span's: a button that is off hears no pointer. -->
                  <span class="new-shell" [appTooltip]="newShellHint(node.host)">
                    <button
                      type="button"
                      class="button icon-button"
                      [disabled]="letsNobody(node.host)"
                      (click)="panel.openShell(node.host.id)"
                      (contextmenu)="openProfiles($event, node.host)"
                    >
                      <app-icon name="mdiPlus"></app-icon>
                    </button>
                  </span>
                  <button
                    #menuButton
                    type="button"
                    class="button icon-button"
                    appTooltip="More"
                    (click)="openMenu(node.host, menuButton)"
                  >
                    <app-icon name="mdiDotsHorizontal"></app-icon>
                  </button>
                </div>
              }
              @case ("workspace") {
                <button type="button" class="fold" [attr.aria-expanded]="open" (click)="toggle()">
                  <app-workspace-label [name]="node.name" [color]="node.color"></app-workspace-label>
                </button>
              }
              @case ("heading") {
                <button
                  type="button"
                  class="fold heading"
                  [attr.aria-expanded]="open"
                  (click)="toggle()"
                >
                  {{ node.name }}
                </button>
              }
              @case ("status") {
                <div class="status" [class.failure]="node.failure">{{ node.text }}</div>
              }
              @case ("shells") {
                <app-remote-shell-row
                  [host]="node.host"
                  [shells]="node.shells"
                  [name]="node.name"
                ></app-remote-shell-row>
              }
            }
          </ng-template>
        </app-tree>
      }
    </div>
  `,
  styles: `
    :host {
      font-size: var(--panel-font-size);
      display: block;
      height: 100%;
    }

    .remote-panel {
      display: flex;
      flex-direction: column;
      height: 100%;
      overflow: hidden;
    }

    .panel-header {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 2px;
      padding: 0.25rem 0;
    }

    .panel-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }

    .status {
      opacity: 0.7;
      font-size: 0.9rem;
      padding: 0.25rem 0;
      overflow-wrap: anywhere;
    }

    .status.failure {
      opacity: 1;
      color: var(--color-error);
    }

    /* Only the hosts scroll; header and form stay in place. */
    .hosts {
      flex: 1;
      min-height: 0;
      overflow-x: hidden;
      overflow-y: auto;
    }

    /* A line fills what the tree leaves next to its arrow. */
    .host-row {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 26px;
    }

    .new-shell {
      display: inline-flex;
    }

    .new-shell > :disabled {
      pointer-events: none;
    }

    .host-name {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      font-weight: 600;
      text-align: left;
      padding: 2px 0;
    }

    .name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* How far the connection is, quietly in a word at the end of its name: the dot says it loud. */
    .connection {
      flex: none;
      font-size: 0.8rem;
      font-weight: 400;
      color: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
    }

    /* A workspace's line and the other headings stand alike over their shells. */
    /* A workspace or a heading: the line folds what stands under it, as its arrow does. */
    .fold {
      flex: 1;
      min-width: 0;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      padding: 2px 0;
    }

    .heading {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 0.8rem;
      font-weight: 500;
      opacity: 0.75;
    }
  `,
})
export class RemoteSideComponent {
  /** What did not work and belongs to no remote in the tree: it stands above them. */
  readonly failure = computed(() => {
    const failure = this.panel.failure();
    if (!failure || this.panel.hosts().some(({ id }) => id === failure.host)) return undefined;
    return failure.message;
  });
  readonly form = signal<OpenForm | null>(null);
  /** What the open form is called, above it. */
  protected readonly formTitle = computed(() => {
    const open = this.form();
    return open?.kind === "host" ? `Rename ${open.host.name}` : "Pair with a machine";
  });

  /** The tree the panel shows: the hosts with what runs on them, and what they opened here. */
  readonly nodes = computed(() => [
    ...hostNodes(this.panel.hosts(), this.panel.shells(), this.panel.failure()),
    ...openedHereNodes(this.panel.openedHere()),
  ]);
  /** How far the connection is; of one that stands, the way it takes once that is known. */
  protected connectionWord(host: RemoteHost): string {
    return host.way ? WAYS[host.way].word : CONNECTION_WORDS[host.connection];
  }

  protected connectionDot(host: RemoteHost): StatusDotState {
    return CONNECTION_DOTS[host.connection];
  }

  protected connectionHint(host: RemoteHost): string {
    return host.way ? WAYS[host.way].hint : "";
  }

  readonly childrenOf = (node: RemoteTreeNode): readonly RemoteTreeNode[] => node.children;
  readonly keyOf = (node: RemoteTreeNode): string => node.key;
  /** A tab is one line until its shells are asked for. */
  readonly closedAtFirst = (node: RemoteTreeNode): boolean => node.kind === "shells";

  /** A status says something; there is nothing to click on it. */
  readonly saysOnly = (node: RemoteTreeNode): boolean => node.kind === "status";

  /** A machine that is not connected has an arrow that connects it. */
  readonly unconnected = (node: RemoteTreeNode): boolean =>
    node.kind === "host" && node.host.connection === "disconnected";

  constructor(
    protected readonly panel: RemotePanelService,
    private readonly menu: ContextMenuOverlayService,
    private readonly dialogs: DialogService,
    private readonly reachable: RemoteReachablePrompt,
  ) {}

  /** Opens the form to pair; with no machine paired, only once the user agreed to be reachable. */
  protected async pair(): Promise<void> {
    if (await this.reachable.agreed()) this.form.set({ kind: "pair" });
  }

  edit(host: RemoteHost): void {
    this.form.set({ kind: "host", host });
  }

  /** The arrow of a machine that is not connected connects it. */
  protected connect(node: RemoteTreeNode): void {
    if (node.kind === "host") this.panel.connect(node.host.id);
  }

  /** A click on a machine connects it; on one that is connected, it folds its shells. */
  protected onHost(host: RemoteHost, toggle: () => void): void {
    if (host.connection === "connected") toggle();
    else if (this.canConnect(host)) this.panel.connect(host.id);
  }

  /** Not a machine that is not paired any more: connecting fails for good. */
  private canConnect(host: RemoteHost): boolean {
    if (host.connection === "failed") return host.failure?.worthRetrying !== false;
    return host.connection === "disconnected";
  }

  /**
   * Whether the machine is known to let nobody open a shell there. One that
   * is not connected has not said: opening a shell connects it first.
   */
  protected letsNobody(host: RemoteHost): boolean {
    return host.connection === "connected" && host.profiles.length === 0;
  }

  protected newShellHint(host: RemoteHost): string {
    return this.letsNobody(host) ? newShellsOff(host.name) : `New shell on ${host.name}`;
  }

  protected openMenu(host: RemoteHost, button: HTMLElement): void {
    const items = this.menuOf(host);
    this.menu.openAtElement(button, { items }, { horizontalAlign: "right", toggle: true });
  }

  /** The profiles to open a shell by; the default one opens with a plain click. */
  protected openProfiles(event: MouseEvent, host: RemoteHost): void {
    event.preventDefault();
    const items = this.profileItems(host);
    if (items.length === 0) return;
    const button = event.currentTarget as HTMLElement;
    this.menu.openAtElement(button, { items }, { horizontalAlign: "right" });
  }

  protected menuOf(host: RemoteHost): ContextMenuItem[] {
    const newShells = this.profileItems(host);
    return [
      ...newShells,
      ...(newShells.length > 0 ? [{ separator: true }] : []),
      ...this.connectionItems(host),
      { label: "Rename", action: () => this.edit(host) },
      { label: "Remove", action: () => void this.remove(host) },
    ];
  }

  private profileItems(host: RemoteHost): ContextMenuItem[] {
    return host.profiles.map((profile) => ({
      label: `New ${profile} shell`,
      action: () => void this.panel.openShell(host.id, profile),
    }));
  }

  private connectionItems(host: RemoteHost): ContextMenuItem[] {
    const hangUp = () => void this.panel.disconnect(host.id);
    if (host.connection === "connected") return [{ label: "Disconnect", action: hangUp }];
    if (host.connection === "connecting") return [{ label: "Cancel", action: hangUp }];
    if (!this.canConnect(host)) return [];
    return [{ label: "Connect", action: () => this.panel.connect(host.id) }];
  }

  private async remove(host: RemoteHost): Promise<void> {
    const dialog = this.dialogs.open<ConfirmDialogData, boolean>(ConfirmDialogComponent, {
      title: "Remote Machines",
      data: {
        message: `Remove ${host.name}? To reach it again, the two machines have to be paired anew.`,
        confirmLabel: "Remove",
        cancelLabel: "Cancel",
      },
      width: DIALOG_WIDTH,
      maxWidth: DIALOG_MAX_WIDTH,
    });
    if (await dialog.result) await this.panel.removeHost(host);
  }
}
