import { Injectable } from "@angular/core";
import { toObservable } from "@angular/core/rxjs-interop";
import { TerminalPlacement, TerminalPlacementPort } from "@cogno/core/api/terminal-placement-port";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { PairingService } from "@cogno/core/workbench/hosts/pairing.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { DEFAULT_WORKSPACE_COLOR } from "@cogno/core/workbench/workspace/workspace.model";
import { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import { SessionPlacementContract } from "@cogno/platform";
import { TerminalId } from "@cogno/shared/domain";
import { knownColorName } from "@cogno/shared/support";
import { map, merge, Observable } from "rxjs";

/** More workspaces than anybody has. */
const AFTER_ALL_HERE = 1_000_000;

@Injectable({ providedIn: "root" })
export class TerminalPlacementAdapterService extends TerminalPlacementPort {
  readonly changes$: Observable<void>;

  constructor(
    private readonly gridListService: GridListService,
    private readonly tabListService: TabListService,
    private readonly workspaceHost: WorkspaceHostApplicationService,
    private readonly remoteTerminals: RemoteTerminals,
    private readonly pairing: PairingService,
  ) {
    super();
    // Tab order/title changes surface on slots$, pane moves between tabs on grids$,
    // workspace order/name/color changes on the workspace list.
    this.changes$ = merge(
      this.tabListService.slots$,
      this.gridListService.grids$,
      toObservable(this.workspaceHost.workspaceList),
      // What runs on other machines, and what those are called.
      this.remoteTerminals.sessions$,
      this.pairing.machines$,
    ).pipe(map(() => undefined));
  }

  getPlacement(terminalId: TerminalId): TerminalPlacement | undefined {
    const workspaceId = this.gridListService.findWorkspaceIdentifierByTerminalId(terminalId);
    const tabId = this.gridListService.findTabIdByTerminalId(terminalId);
    if (!workspaceId || !tabId) return this.onAnotherMachine(terminalId);

    const workspaces = this.workspaceHost.workspaceList();
    const workspacePosition = workspaces.findIndex((workspace) => workspace.id === workspaceId);
    const workspace = workspaces[workspacePosition];
    if (!workspace) return undefined;

    const tabs = this.tabListService.getTabConfigs(workspaceId);
    const tabIndex = tabs.findIndex((tab) => tab.tabId === tabId);
    const tab = tabs[tabIndex];
    if (!tab) return undefined;

    return {
      workspaceId,
      workspaceName: workspace.name,
      workspaceColor: workspace.color ?? DEFAULT_WORKSPACE_COLOR,
      workspacePosition,
      // A persisted tab may lack a system title; the card then shows the user title or nothing.
      tabTitle: tab.userTitle || tab.systemTitle || "",
      tabColor: tab.color,
      tabIndex,
      ...this.machineOf(this.gridListService.findHostByTerminalId(terminalId)),
    };
  }

  private machineOf(host: string | undefined): { machine?: string } {
    return host === undefined ? {} : { machine: this.pairing.labelOf(host) };
  }

  /** Where a terminal no pane here has sits on its machine; after all places here. */
  private onAnotherMachine(terminalId: TerminalId): TerminalPlacement | undefined {
    const host = this.remoteTerminals.hostOf(terminalId);
    if (host === undefined) return undefined;
    const said = this.remoteTerminals.sessionOf(host, terminalId)?.placement;
    if (!said) return undefined;
    const machine = this.pairing.labelOf(host);
    return { ...workspaceOn(host, machine, said.workspace ?? undefined), ...tabOf(said), machine };
  }
}

function workspaceOn(
  host: string,
  machine: string,
  workspace: { id: string; name: string; position: number; color?: string | null } | undefined,
) {
  return {
    workspaceId: `${host}:${workspace?.id ?? ""}`,
    workspaceName: workspace ? `${machine}: ${workspace.name}` : machine,
    // Another Cogno may name a colour this one does not have.
    workspaceColor: knownColorName(workspace?.color) ?? DEFAULT_WORKSPACE_COLOR,
    workspacePosition: AFTER_ALL_HERE + (workspace?.position ?? AFTER_ALL_HERE),
  };
}

function tabOf({ tab, title }: Pick<SessionPlacementContract, "tab" | "title">) {
  return { tabTitle: tab?.title || title || "", tabIndex: tab?.position ?? 0 };
}
