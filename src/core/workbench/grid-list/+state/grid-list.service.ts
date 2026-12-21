import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import {
  TabAddedEvent,
  TabRemovedEvent,
  TabSelectedEvent,
} from "@cogno/core/workbench/bus/tab-list/events";
import { type PaneSide, splitOn } from "@cogno/core/workbench/drag-drop/drop-target";
import {
  asNewLocalPane,
  GridConfig,
  PaneConfig,
  TabId,
  terminalIdsOf,
} from "@cogno/core/workbench/grid-layout";
import { PaneLayoutLookup } from "@cogno/core/workbench/grid-list/+state/pane-layout-lookup";
import { PaneSessionManager } from "@cogno/core/workbench/grid-list/+state/pane-session-manager";
import { closesPane } from "@cogno/core/workbench/grid-list/+state/shell-end";
import { BinaryNode, BinaryTree } from "@cogno/core/workbench/grid-list/binary-tree";
import { IdCreator } from "@cogno/core/workbench/id-creator";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { defaultWorkspaceIdContract } from "@cogno/core/workbench/workspace/workspace-entry";
import { TerminalId } from "@cogno/shared/domain";
import {
  BehaviorSubject,
  defer,
  distinctUntilChanged,
  filter,
  map,
  Observable,
  startWith,
} from "rxjs";
import { Grid, GridList, Pane, PaneSplit, SplitDirection } from "../+model/model";

/** What one workspace owns here. It is activated, moved and removed as one. */
type WorkspaceGrids = {
  grids: GridList;
  activeTabId?: TabId;
  maximizedTerminalId?: TerminalId;
};

/** Where a drop lands: beside a pane, or beside a tab's whole grid. */
type PaneDrop = { terminalId: TerminalId; side: PaneSide } | { tabId: TabId };

/** The node a drop splits, in its grid, and on which side. */
type DropPlace = { grid: Grid; node: BinaryNode<Pane>; side: PaneSide };

/** Where a terminal's pane sits. */
type PaneLocation = {
  workspaceIdentifier: string;
  tabId: TabId;
  grid: Grid;
  node: BinaryNode<Pane>;
};

@Injectable({ providedIn: "root" })
export class GridListService implements PaneLayoutLookup {
  /** What every workspace owns, shown or not; the only store. */
  private readonly stateByWorkspaceIdentifier = new Map<string, WorkspaceGrids>();
  /** Fires after every write to the shown workspace, and when the shown workspace changes. */
  private readonly changed = new BehaviorSubject<void>(undefined);
  /** Counts the writes that touched the shown workspace's grids; `grids$` tells them apart by it. */
  private gridsVersion = 0;
  private activeWorkspaceIdentifier: string | undefined = defaultWorkspaceIdContract;
  get grids$(): Observable<Grid[]> {
    return this.changed.pipe(
      map(() => this.gridsVersion),
      distinctUntilChanged(),
      map(() => Object.values(this.activeState()?.grids ?? {})),
    );
  }
  get activeTabId$(): Observable<TabId | undefined> {
    return this.changed.pipe(
      map(() => this.activeTabId),
      distinctUntilChanged(),
    );
  }
  get maximizedTerminalId$(): Observable<TerminalId | undefined> {
    return this.changed.pipe(
      map(() => this.maximizedTerminalId),
      distinctUntilChanged(),
    );
  }

  activateWorkspace(workspaceIdentifier: string): void {
    this.activeWorkspaceIdentifier = workspaceIdentifier;
    if (!this.stateByWorkspaceIdentifier.has(workspaceIdentifier)) {
      this.stateByWorkspaceIdentifier.set(workspaceIdentifier, { grids: {} });
    }
    this.notify(true);
  }

  /** Every terminal id laid out in a workspace's grids (session restore). */
  terminalIdsForWorkspace(workspaceIdentifier: string): TerminalId[] {
    const grids = this.stateByWorkspaceIdentifier.get(workspaceIdentifier)?.grids ?? {};
    return Object.values(grids).flatMap((grid) => this.leafTerminalIds(grid));
  }

  /** Every terminal id laid out in the workspace that is showing. */
  terminalIdsInActiveWorkspace(): TerminalId[] {
    return this.activeWorkspaceIdentifier
      ? this.terminalIdsForWorkspace(this.activeWorkspaceIdentifier)
      : [];
  }

  findWorkspaceIdentifierByTerminalId(terminalId: TerminalId): string | undefined {
    return this.locate(terminalId)?.workspaceIdentifier;
  }

  findTabIdByTerminalId(terminalId: TerminalId): TabId | undefined {
    return this.locate(terminalId)?.tabId;
  }

  /** The way from its tab to the terminal's pane, split by split. */
  findSplitsByTerminalId(terminalId: TerminalId): PaneSplit[] {
    const located = this.locate(terminalId);
    if (!located) return [];
    return located.grid.tree.branchesTo(located.node.key).flatMap(({ data, second }) => {
      const direction = data?.splitDirection;
      return direction ? [{ direction, ratio: data.ratio ?? 0.5, second }] : [];
    });
  }

  /** The title the program running in the terminal set; its session holds it. */
  findProgramTitleByTerminalId(terminalId: TerminalId): string | undefined {
    return this.sessionRegistry.get(terminalId)?.host.state.title;
  }

  /** `findProgramTitleByTerminalId`, now and whenever the program retitles. */
  programTitle$(terminalId: TerminalId): Observable<string | undefined> {
    return defer(() =>
      this.sessionRegistry.facts$.pipe(
        filter((said) => said.terminalId === terminalId && said.fact.type === "titleChanged"),
        startWith(undefined),
        map(() => this.findProgramTitleByTerminalId(terminalId)),
      ),
    );
  }

  /** What the terminal's pane is called: its program's title, else its directory. */
  findTitleByTerminalId(terminalId: TerminalId): string | undefined {
    const pane = this.locate(terminalId)?.node.data;
    return pane ? this.resolvePaneTitle(pane) : undefined;
  }

  /** The shell the terminal's pane was opened with; undefined for the default one. */
  findShellNameByTerminalId(terminalId: TerminalId): string | undefined {
    return this.locate(terminalId)?.node.data?.shellName;
  }

  /** The terminals of a tab, in the shown workspace. */
  findTerminalIdsByTabId(tabId: TabId): TerminalId[] {
    const grid = this.activeState()?.grids[tabId];
    return grid ? this.leafTerminalIds(grid) : [];
  }

  /** The machines the shells of a tab run on, in the shown workspace; none for this one. */
  findHostsByTabId(tabId: TabId): (string | undefined)[] {
    const grid = this.activeState()?.grids[tabId];
    return grid ? grid.tree.find((node) => node.isLeaf).map((node) => node.data?.host) : [];
  }

  /** Where the pane is that the tab is called after, in the shown workspace. */
  directoryOfTab$(tabId: TabId): Observable<string | undefined> {
    return this.grids$.pipe(
      map(() => {
        const tree = this.activeState()?.grids[tabId]?.tree;
        const shown = tree?.first((node) => node.isLeaf && !!node.data?.isFocused);
        return (shown ?? tree?.first((node) => node.isLeaf))?.data?.workingDir;
      }),
      distinctUntilChanged(),
    );
  }

  /** The machine the terminal's shell runs on; none for this one. */
  findHostByTerminalId(terminalId: TerminalId): string | undefined {
    return this.locate(terminalId)?.node.data?.host;
  }

  removeWorkspaceRuntime(workspaceIdentifier: string): void {
    this.destroyWorkspaceGridList(this.stateByWorkspaceIdentifier.get(workspaceIdentifier)?.grids);
    this.stateByWorkspaceIdentifier.delete(workspaceIdentifier);
    if (this.activeWorkspaceIdentifier === workspaceIdentifier) {
      this.activeWorkspaceIdentifier = undefined;
      this.notify(true);
    }
  }

  get activeGridIsSplit$(): Observable<boolean> {
    return this.changed.pipe(
      map(() => {
        const grid = this.getActiveGrid();
        return grid ? !grid.tree.root.isLeaf : false;
      }),
      distinctUntilChanged(),
    );
  }

  constructor(
    private bus: AppBus,
    private paneSessionManager: PaneSessionManager,
    private readonly sessionRegistry: TerminalSessionRegistry,
    destroyRef: DestroyRef,
  ) {
    this.changed
      .pipe(
        map(() => {
          const grid = this.getActiveGrid();
          return grid ? this.leafTerminalIds(grid) : [];
        }),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe((terminalIds) => {
        this.bus.publish({
          type: "VisibleTerminalsChanged",
          payload: { terminalIds },
        });
      });

    this.bus
      .on$("TabRemoved")
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((event: TabRemovedEvent) => {
        this.removeGrid(event.payload);
      });

    this.bus
      .on$("TabAdded")
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((event: TabAddedEvent) => {
        const payload = event.payload;
        if (!payload) return;
        const { pane = {} } = payload;
        // Said before the panes exist: their sessions start with them.
        if (payload.takeOver) {
          for (const terminalId of terminalIdsOf(pane)) {
            this.paneSessionManager.takeOverWhenOpened(terminalId);
          }
        }
        this.restoreGrid({ tabId: payload.tabId, pane });
        if (payload.isActive) {
          this.selectGrid(payload.tabId);
        }
      });

    this.bus
      .on$("TabSelected")
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((event: TabSelectedEvent) => {
        this.selectGrid(event.payload);
      });

    // Title, cwd, exit and focus come straight from the session's facts now,
    // tagged with the terminal id by the registry.
    this.sessionRegistry.facts$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(({ terminalId, fact }) => {
        switch (fact.type) {
          case "titleChanged":
            this.applyPaneTitle(terminalId);
            break;
          case "cwdReported":
            this.applyPaneCwd(terminalId, fact.cwd);
            break;
          case "exited":
            // The user ended the shell: drop its pane (and the tab/session with
            // the last one). Any other end leaves the pane, which says what
            // happened. No bus hop - the session reports, the workbench acts.
            if (closesPane(fact.exit)) this.removePane(terminalId);
            break;
          case "focusChanged":
            if (fact.focused) this.applyPaneFocus(terminalId);
            break;
        }
      });
    this.bus
      .on$("FocusActiveTerminal")
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => this.focusActiveTerminal());
    // The command names the active pane as the fact does: a terminal shown for
    // a side panel that keeps the keyboard never reports having taken it.
    this.bus
      .on$("FocusTerminal")
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((event) => {
        if (event.payload && this.activeTabId) this.applyPaneFocus(event.payload);
      });
  }

  /** Removes the pane of `terminalId` - in whichever workspace it sits, shown or not. */
  removePane(terminalId: TerminalId) {
    const location = this.locate(terminalId);
    if (!location) return;
    const { workspaceIdentifier, grid, node } = location;
    const isShown = workspaceIdentifier === this.activeWorkspaceIdentifier;
    const state = this.stateByWorkspaceIdentifier.get(workspaceIdentifier);
    if (!state) return;
    if (state.maximizedTerminalId === terminalId) {
      state.maximizedTerminalId = undefined;
      if (isShown) this.notify();
    }
    if (node.isRoot) {
      this.bus.publish({ type: "RemoveTab", payload: grid.tabId });
    } else {
      const wasFocusedNode = node.data?.isFocused;
      const newChild = grid.tree.remove(node.key);
      if (wasFocusedNode && isShown) {
        this.deferFocusTo(newChild?.data?.terminalId);
      }
    }
    this.paneSessionManager.destroy(terminalId);
    this.storeWorkspaceGridList(workspaceIdentifier, state.grids);
  }

  /**
   * Takes the pane of `terminalId` out of its grid into a new tab of its own,
   * appended to the bar and shown. The pane keeps its session. Returns the new
   * tab; a pane that is its tab's only one has its own already, which is that one.
   */
  movePaneToNewTab(terminalId: TerminalId): TabId | undefined {
    const source = this.locateInActiveWorkspace(terminalId);
    if (!source?.node.data) return undefined;
    if (source.node.isRoot) return source.tabId;
    if (this.maximizedTerminalId === terminalId) this.minimizePane();
    const gridList = this.getActiveWorkspaceGridList();
    const pane: Pane = { ...source.node.data, isFocused: true };
    this.takeOut(source);
    const tabId = IdCreator.newTabId();
    gridList[tabId] = { tabId, tree: new BinaryTree<Pane>(new BinaryNode<Pane>(pane)) };
    this.setActiveWorkspaceGridList(gridList);
    this.bus.publish({
      type: "CreateTab",
      payload: { tabId, systemTitle: this.resolvePaneTitle(pane), isActive: true },
    });
    return tabId;
  }

  /**
   * Splits the pane of `target.terminalId` on `target.side` and puts the pane of
   * `terminalId` there; a pane that is its tab's only one brings the tab along
   * (`moveTab`). With `target.tabId` the pane goes beside that tab's whole grid,
   * on the right. Every pane keeps its session; the moved one gets the keyboard.
   */
  movePane(terminalId: TerminalId, target: PaneDrop): void {
    const source = this.locateInActiveWorkspace(terminalId);
    if (!source?.node.data) return;
    if (source.node.isRoot) {
      this.moveTab(source.tabId, target);
      return;
    }
    const at = this.dropPlace(target);
    if (!at || at.node === source.node) return;
    if (this.maximizedTerminalId === terminalId) this.minimizePane();
    this.takeOut(source);
    this.putBeside(at, source.node, terminalId);
    this.deferFocusTo(terminalId);
  }

  /**
   * Splits the pane of `target.terminalId` on `target.side` and puts the whole
   * grid of `tabId` there, or beside the whole grid of `target.tabId`; the tab
   * leaves the bar, its panes keep their sessions.
   */
  moveTab(tabId: TabId, target: PaneDrop): void {
    const gridList = this.getActiveWorkspaceGridList();
    const grid = gridList[tabId];
    const at = this.dropPlace(target);
    if (!grid || !at || at.grid === grid) return;
    if (this.maximizedTerminalId) this.minimizePane();
    const terminalId = this.terminalToFocusIn(grid);
    delete gridList[tabId];
    this.putBeside(at, grid.tree.root, terminalId);
    this.bus.publish({ type: "RemoveTab", payload: tabId });
    this.deferFocusTo(terminalId);
  }

  /** The node a drop splits, with its grid: a pane, or a tab's whole grid. */
  private dropPlace(target: PaneDrop): DropPlace | undefined {
    if ("tabId" in target) {
      const grid = this.getActiveWorkspaceGridList()[target.tabId];
      return grid ? { grid, node: grid.tree.root, side: "right" } : undefined;
    }
    const location = this.locateInActiveWorkspace(target.terminalId);
    return location ? { grid: location.grid, node: location.node, side: target.side } : undefined;
  }

  /**
   * Takes a pane out of its grid; its sibling takes the split's place. A grid
   * keeps one pane with the keyboard: was it this one, the first of what took
   * its place has it now, and names the tab.
   */
  private takeOut(location: PaneLocation): void {
    const hadKeyboard = !!location.node.data?.isFocused;
    const promoted = location.grid.tree.remove(location.node.key);
    const heir = hadKeyboard ? promoted?.find((each) => each.isLeaf)[0] : undefined;
    if (!heir?.data) return;
    heir.data = { ...heir.data, isFocused: true };
    this.publishPaneTitleToTab(location.tabId, heir.data);
  }

  /**
   * Splits `at.node` and puts `node` on `at.side`. Of the grid's panes, the
   * moved ones included, `keyboard` alone has the keyboard after it and names
   * the tab.
   */
  private putBeside(at: DropPlace, node: BinaryNode<Pane>, keyboard: TerminalId): void {
    const { splitDirection, first } = splitOn(at.side);
    at.grid.tree.insert(at.node.key, first ? "l" : "r", node, { splitDirection, ratio: 0.5 });
    for (const leaf of at.grid.tree.root.find((each) => each.isLeaf)) {
      if (!leaf.data) continue;
      leaf.data = { ...leaf.data, isFocused: leaf.data.terminalId === keyboard };
      if (leaf.data.isFocused) this.publishPaneTitleToTab(at.grid.tabId, leaf.data);
    }
    this.setActiveWorkspaceGridList(this.getActiveWorkspaceGridList());
  }

  swapPanes(sourceTerminalId: TerminalId, targetTerminalId: TerminalId): void {
    if (sourceTerminalId === targetTerminalId) return;
    const gridList = this.getActiveWorkspaceGridList();
    const sourceGridAndNode = this.locateInActiveWorkspace(sourceTerminalId);
    const targetGridAndNode = this.locateInActiveWorkspace(targetTerminalId);
    if (!sourceGridAndNode || !targetGridAndNode) return;
    if (sourceGridAndNode.grid.tabId !== targetGridAndNode.grid.tabId) return;

    const sourcePane = sourceGridAndNode.node.data;
    const targetPane = targetGridAndNode.node.data;
    if (!sourcePane || !targetPane) return;

    sourceGridAndNode.node.data = targetPane;
    targetGridAndNode.node.data = sourcePane;
    this.setActiveWorkspaceGridList(gridList);
  }

  /** Splits the pane: the new one is `added`, or else one with a new shell of this machine. */
  split(
    terminalId: TerminalId,
    splitDirection: SplitDirection,
    side: "l" | "r",
    added?: { readonly terminalId: TerminalId; readonly host: string },
  ) {
    if (!this.activeTabId) throw new Error("No active tab id found.");
    const gridList = this.getActiveWorkspaceGridList();
    const tree = gridList[this.activeTabId].tree;
    const node = tree.first((s) => s.isLeaf && s.data?.terminalId === terminalId);
    if (!node) throw new Error("No focused pane found.");
    const terminalIdToBlur = node.data?.terminalId;
    if (!terminalIdToBlur) throw new Error("Focused pane does not contain a terminal id.");
    const paneParent: Pane = {
      splitDirection: splitDirection,
      ratio: 0.5,
    };
    this.bus.publish({
      type: "BlurTerminal",
      payload: terminalIdToBlur,
    });

    const paneChild: Pane = { ...(added ?? { terminalId: IdCreator.newTerminalId() }) };
    tree.add(node.key, side, paneParent, paneChild);
    this.setActiveWorkspaceGridList(gridList);
    // The new pane gets the keyboard once its view is up; a session never
    // takes it on its own.
    this.deferFocusTo(paneChild.terminalId);
  }

  restoreGridsForWorkspace(gridConfigList: GridConfig[], workspaceIdentifier: string): void {
    const state = this.stateByWorkspaceIdentifier.get(workspaceIdentifier);
    this.destroyWorkspaceGridList(state?.grids);
    // The workspace's own panes are gone; only the other workspaces' ids are taken.
    this.stateByWorkspaceIdentifier.set(workspaceIdentifier, { ...state, grids: {} });
    const takenTerminalIds = this.laidOutTerminalIds();
    const restoredGridList: GridList = {};
    for (const grid of gridConfigList) {
      restoredGridList[grid.tabId] = {
        tabId: grid.tabId,
        tree: this.createTree(grid, takenTerminalIds),
      };
    }
    this.stateByWorkspaceIdentifier.set(workspaceIdentifier, { ...state, grids: restoredGridList });
    this.ensureSessions(restoredGridList);
    this.titleTabs(restoredGridList);
    if (this.activeWorkspaceIdentifier === workspaceIdentifier) {
      this.notify(true);
    }
  }

  /**
   * Every pane in a layout has a running session, on screen or not
   * (ARCHITECTURE.md 2.3): the shell runs, commands are recorded, the title
   * follows. Only the visible panes are attached.
   */
  private ensureSessions(gridList: GridList): void {
    for (const grid of Object.values(gridList)) {
      for (const node of grid.tree.find((node) => node.isLeaf)) {
        if (node.data?.terminalId) this.paneSessionManager.ensureSession(node.data);
      }
    }
  }

  /** A restored tab is called what its first pane says; no title is stored with it. */
  private titleTabs(gridList: GridList): void {
    for (const grid of Object.values(gridList)) {
      const pane = grid.tree.first((node) => node.isLeaf)?.data;
      if (pane) this.publishPaneTitleToTab(grid.tabId, pane);
    }
  }

  getGridConfigs(workspaceIdentifier?: string): GridConfig[] {
    const result: GridConfig[] = [];
    const targetWorkspaceIdentifier =
      workspaceIdentifier ?? this.getRequiredActiveWorkspaceIdentifier();
    const gridList = this.stateByWorkspaceIdentifier.get(targetWorkspaceIdentifier)?.grids ?? {};
    for (const grid of Object.values(gridList)) {
      result.push({
        tabId: grid.tabId,
        pane: this.serializeNode(grid.tree.root),
      });
    }
    return result;
  }

  restoreGrid(gridConfig: GridConfig) {
    const gridList = this.getActiveWorkspaceGridList();
    if (gridList[gridConfig.tabId]) return;
    gridList[gridConfig.tabId] = {
      tabId: gridConfig.tabId,
      tree: this.createTree(gridConfig, this.laidOutTerminalIds()),
    };
    this.setActiveWorkspaceGridList(gridList);
  }

  /** Every terminal id laid out in any workspace. */
  private laidOutTerminalIds(): Set<TerminalId> {
    const ids = new Set<TerminalId>();
    for (const { grids } of this.stateByWorkspaceIdentifier.values()) {
      for (const grid of Object.values(grids)) {
        for (const terminalId of this.leafTerminalIds(grid)) ids.add(terminalId);
      }
    }
    return ids;
  }

  private createTree(paneConfig: GridConfig, takenTerminalIds: Set<TerminalId>): BinaryTree<Pane> {
    const rootNode: BinaryNode<Pane> = new BinaryNode();
    this.addNode(rootNode, paneConfig.pane, takenTerminalIds);
    return new BinaryTree(rootNode);
  }

  private addNode(
    parent: BinaryNode<Pane>,
    nodeConfig: PaneConfig,
    takenTerminalIds: Set<TerminalId>,
  ) {
    if (nodeConfig.splitDirection) {
      parent.data = { splitDirection: nodeConfig.splitDirection, ratio: nodeConfig.ratio };
      if (!nodeConfig.leftChild || !nodeConfig.rightChild) {
        throw new Error("Invalid split pane configuration");
      }
      const leftChild: BinaryNode<Pane> = new BinaryNode();
      const rightChild: BinaryNode<Pane> = new BinaryNode();
      parent.addToNode(leftChild, "l");
      parent.addToNode(rightChild, "r");
      this.addNode(leftChild, nodeConfig.leftChild, takenTerminalIds);
      this.addNode(rightChild, nodeConfig.rightChild, takenTerminalIds);
    } else {
      // Reuse the persisted terminal id so restored scrollback (keyed by it)
      // matches; generate one for a fresh pane. A terminal id names
      // one session in one pane: a persisted id that is laid out already is a
      // defect in the data, and the pane gets a new id rather than that session.
      const persistedTerminalId = nodeConfig.terminalId;
      if (persistedTerminalId && takenTerminalIds.has(persistedTerminalId)) {
        console.error(
          `[grid-list] Terminal ${persistedTerminalId} is laid out twice; the second pane gets a new id.`,
        );
      }
      const keepsItsShell = !!persistedTerminalId && !takenTerminalIds.has(persistedTerminalId);
      const terminalId = keepsItsShell ? persistedTerminalId : IdCreator.newTerminalId();
      const leaf = keepsItsShell ? nodeConfig : asNewLocalPane(nodeConfig, terminalId);
      takenTerminalIds.add(terminalId);
      parent.data = {
        shellName: leaf.shellName,
        workingDir: leaf.workingDir,
        terminalId,
        host: leaf.host,
      };
    }
  }

  private serializeNode(node: BinaryNode<Pane>): PaneConfig {
    // Leaf node -> TerminalConfig
    if (node.isLeaf) {
      return {
        shellName: node.data?.shellName,
        workingDir: node.data?.workingDir,
        // Persisted so a restored pane keeps its terminal id and its scrollback
        // snapshot (keyed by it) can be replayed.
        terminalId: node.data?.terminalId,
        host: node.data?.host,
      };
    }
    // Split node
    const pane = node.data;
    const leftChild = node.left;
    const rightChild = node.right;
    if (!pane?.splitDirection || leftChild === undefined || rightChild === undefined) {
      throw new Error("Invalid split pane node.");
    }
    return {
      splitDirection: pane.splitDirection,
      ratio: pane.ratio,
      leftChild: this.serializeNode(leftChild),
      rightChild: this.serializeNode(rightChild),
    };
  }

  /** Removes the grid of `tab` - in whichever workspace it sits, shown or not. */
  removeGrid(tab?: TabId) {
    if (tab === undefined) return;
    const workspaceIdentifier = this.workspaceOfTab(tab);
    const state = workspaceIdentifier
      ? this.stateByWorkspaceIdentifier.get(workspaceIdentifier)
      : undefined;
    const grid = state?.grids[tab];
    if (!workspaceIdentifier || !state || !grid) return;
    const terminalIds = this.leafTerminalIds(grid);
    delete state.grids[tab];
    this.endSessionsShownNowhere(terminalIds);
    this.storeWorkspaceGridList(workspaceIdentifier, state.grids);
    if (state.activeTabId === tab) {
      state.activeTabId = undefined;
      if (workspaceIdentifier === this.activeWorkspaceIdentifier) this.notify();
    }
  }

  /** A session ends with the last pane that shows it; one moved to another grid goes on. */
  private endSessionsShownNowhere(terminalIds: TerminalId[]): void {
    for (const terminalId of terminalIds) {
      if (!this.locate(terminalId)) this.paneSessionManager.destroy(terminalId);
    }
  }

  selectGrid(tab?: TabId) {
    if (tab === undefined) return;
    const grid = this.getActiveWorkspaceGridList()[tab];
    if (!grid) return;
    this.minimizePane();
    this.setActiveWorkspaceTabIdentifier(tab);
    this.deferFocusTo(this.terminalToFocusIn(grid));
  }

  /** The pane of a grid that gets the keyboard: the one that had it, or the first. */
  private terminalToFocusIn(grid: Grid): TerminalId {
    const focused = grid.tree.first((node) => node.isLeaf && !!node.data?.isFocused);
    return focused?.data?.terminalId ?? this.getFirstTerminalId(grid.tree.root);
  }

  private getFirstTerminalId(node: BinaryNode<Pane>): TerminalId {
    if (node.isLeaf) {
      const terminalId = node.data?.terminalId;
      if (!terminalId) throw new Error("Leaf pane does not contain a terminal id.");
      return terminalId;
    }
    if (!node.left) throw new Error("Split pane does not contain a left child.");
    return this.getFirstTerminalId(node.left);
  }

  private applyPaneFocus(terminalId: TerminalId): void {
    if (!this.activeTabId) throw new Error("No active tab id found.");
    const gridList = this.getActiveWorkspaceGridList();
    const focused = this.locateInActiveWorkspace(terminalId);
    if (!focused?.node.data || focused.tabId !== this.activeTabId) return;
    // Named twice for one focus, by the command and by the terminal's report.
    if (focused.node.data.isFocused) return;
    const currentFocusedTab = focused.grid.tree.first(
      (s) => (s.isLeaf && s.data?.isFocused) ?? false,
    );
    if (currentFocusedTab?.data) currentFocusedTab.data.isFocused = false;
    focused.node.data.isFocused = true;
    this.setActiveWorkspaceGridList(gridList);
    this.publishPaneTitleToTab(focused.tabId, focused.node.data);
  }

  /** The program retitled the terminal, or handed the title back: its tab says so, if it shows the pane. */
  private applyPaneTitle(terminalId: TerminalId): void {
    const location = this.locate(terminalId);
    if (location?.node.data?.isFocused) {
      this.publishPaneTitleToTab(location.tabId, location.node.data);
    }
  }

  private applyPaneCwd(terminalId: TerminalId, cwd: string): void {
    if (!cwd) return;
    const location = this.locate(terminalId);
    if (!location?.node.data) return;
    location.node.data = { ...location.node.data, workingDir: cwd };
    this.storeWorkspaceGridListOf(location.workspaceIdentifier);
    if (location.node.data.isFocused && !this.programTitleOf(location.node.data)) {
      this.publishPaneTitleToTab(location.tabId, location.node.data);
    }
  }

  /** The workspace holding `tabId`, shown or not; tab ids are unique across workspaces. */
  private workspaceOfTab(tabId: TabId): string | undefined {
    for (const [workspaceIdentifier, { grids }] of this.stateByWorkspaceIdentifier) {
      if (grids[tabId]) return workspaceIdentifier;
    }
    return undefined;
  }

  /** Stores a workspace's grids after a change; only the shown workspace is republished. */
  private storeWorkspaceGridList(workspaceIdentifier: string, gridList: GridList): void {
    if (workspaceIdentifier === this.activeWorkspaceIdentifier) {
      this.setActiveWorkspaceGridList(gridList);
      return;
    }
    const state = this.stateByWorkspaceIdentifier.get(workspaceIdentifier);
    if (state) state.grids = gridList;
  }

  private storeWorkspaceGridListOf(workspaceIdentifier: string): void {
    const grids = this.stateByWorkspaceIdentifier.get(workspaceIdentifier)?.grids;
    if (grids) this.storeWorkspaceGridList(workspaceIdentifier, grids);
  }

  /** True when the pane of `terminalId` belongs to the tab that is showing. */
  isPaneInActiveTab(terminalId: TerminalId): boolean {
    return !!this.getActiveGrid()?.tree.first(
      (node) => node.isLeaf && node.data?.terminalId === terminalId,
    );
  }

  getFocusedTerminalId(): TerminalId | undefined {
    const activeGrid = this.getActiveGrid();
    if (!activeGrid) return;
    const focusedNode = activeGrid.tree.first((s) => (s.isLeaf && s.data?.isFocused) ?? false);
    if (!focusedNode) return;
    return focusedNode.data?.terminalId;
  }

  /** Gives the keyboard to the focused pane of the shown tab, if there is one. */
  focusActiveTerminal(): void {
    const focusedTerminalId = this.getFocusedTerminalId();
    if (!focusedTerminalId) return;
    this.bus.publish({ type: "FocusTerminal", payload: focusedTerminalId });
  }

  focusAdjacentPane(terminalId: TerminalId, direction: 1 | -1): void {
    const activeGrid = this.getActiveGrid();
    if (!activeGrid) return;
    const currentLeaf = activeGrid.tree.first(
      (node) => node.isLeaf && node.data?.terminalId === terminalId,
    );
    if (!currentLeaf) return;

    const adjacentLeaf =
      direction === 1
        ? activeGrid.tree.getNextLeaf(currentLeaf.key)
        : activeGrid.tree.getPreviousLeaf(currentLeaf.key);
    const adjacentTerminalId = adjacentLeaf?.data?.terminalId;
    if (!adjacentTerminalId || adjacentTerminalId === terminalId) return;

    this.bus.publish({
      type: "FocusTerminal",
      payload: adjacentTerminalId,
    });
  }

  private maximizePane(terminalId: TerminalId): void {
    this.setActiveWorkspaceMaximizedTerminalIdentifier(terminalId);
  }

  isMaximized(terminalId: TerminalId): boolean {
    return this.maximizedTerminalId === terminalId;
  }

  /** Maximizes the pane or restores it, and gives it the keyboard either way. */
  togglePaneMaximize(terminalId: TerminalId): void {
    this.deferFocusTo(terminalId);
    if (this.maximizedTerminalId === terminalId) {
      this.minimizePane();
      return;
    }
    this.maximizePane(terminalId);
  }

  /** Puts the maximized pane, if there is one, back among the others. */
  minimizePane(): void {
    if (!this.maximizedTerminalId) return;
    this.setActiveWorkspaceMaximizedTerminalIdentifier(undefined);
  }

  private activeState(): WorkspaceGrids | undefined {
    return this.activeWorkspaceIdentifier
      ? this.stateByWorkspaceIdentifier.get(this.activeWorkspaceIdentifier)
      : undefined;
  }

  private get activeTabId(): TabId | undefined {
    return this.activeState()?.activeTabId;
  }

  private get maximizedTerminalId(): TerminalId | undefined {
    return this.activeState()?.maximizedTerminalId;
  }

  private getActiveGrid(): Grid | undefined {
    const state = this.activeState();
    return state?.activeTabId ? state.grids[state.activeTabId] : undefined;
  }

  private leafTerminalIds(grid: Grid): TerminalId[] {
    return grid.tree
      .find((node) => node.isLeaf)
      .map((node) => node.data?.terminalId)
      .filter((terminalId): terminalId is TerminalId => terminalId !== undefined);
  }

  /** Finds the pane of a terminal, in one workspace or - without one - in all of them. */
  private locate(
    terminalId: TerminalId | undefined,
    workspaceIdentifier?: string,
  ): PaneLocation | undefined {
    if (!terminalId) return;
    for (const [identifier, { grids }] of this.stateByWorkspaceIdentifier) {
      if (workspaceIdentifier && identifier !== workspaceIdentifier) continue;
      for (const grid of Object.values(grids)) {
        const node = grid.tree.first((p) => p.data?.terminalId === terminalId);
        if (node?.isLeaf) {
          return { workspaceIdentifier: identifier, tabId: grid.tabId, grid, node };
        }
      }
    }
    return;
  }

  private locateInActiveWorkspace(terminalId: TerminalId | undefined): PaneLocation | undefined {
    return this.locate(terminalId, this.getRequiredActiveWorkspaceIdentifier());
  }

  private publishPaneTitleToTab(tabId: TabId, pane: Pane): void {
    this.bus.publish({
      type: "ChangeTabTitle",
      payload: { tabId, title: this.resolvePaneTitle(pane) },
    });
  }

  private resolvePaneTitle(pane: Pane): string {
    return this.programTitleOf(pane) ?? pane.workingDir ?? "Shell";
  }

  private programTitleOf(pane: Pane): string | undefined {
    return pane.terminalId && this.findProgramTitleByTerminalId(pane.terminalId);
  }

  private getRequiredActiveWorkspaceIdentifier(): string {
    if (!this.activeWorkspaceIdentifier) {
      throw new Error("No active workspace found for grid list.");
    }
    return this.activeWorkspaceIdentifier;
  }

  private getActiveWorkspaceState(): WorkspaceGrids {
    const workspaceIdentifier = this.getRequiredActiveWorkspaceIdentifier();
    let state = this.stateByWorkspaceIdentifier.get(workspaceIdentifier);
    if (!state) {
      state = { grids: {} };
      this.stateByWorkspaceIdentifier.set(workspaceIdentifier, state);
    }
    return state;
  }

  private getActiveWorkspaceGridList(): GridList {
    return this.getActiveWorkspaceState().grids;
  }

  private setActiveWorkspaceGridList(gridList: GridList): void {
    this.getActiveWorkspaceState().grids = gridList;
    this.ensureSessions(gridList);
    this.notify(true);
  }

  private setActiveWorkspaceTabIdentifier(tabIdentifier: TabId | undefined): void {
    this.getActiveWorkspaceState().activeTabId = tabIdentifier;
    this.notify();
  }

  private setActiveWorkspaceMaximizedTerminalIdentifier(terminalId: TerminalId | undefined): void {
    this.getActiveWorkspaceState().maximizedTerminalId = terminalId;
    this.notify();
  }

  /** Tells the observables that the shown workspace changed; `gridsChanged` also wakes `grids$`. */
  private notify(gridsChanged = false): void {
    if (gridsChanged) this.gridsVersion++;
    this.changed.next();
  }

  private destroyWorkspaceGridList(gridList: GridList | undefined): void {
    if (!gridList) return;
    for (const grid of Object.values(gridList)) {
      for (const terminalId of this.leafTerminalIds(grid)) {
        this.paneSessionManager.destroy(terminalId);
      }
    }
  }

  deferFocusTo(terminalId: TerminalId | undefined): void {
    if (!terminalId) {
      return;
    }

    // Focus after the current UI update has committed instead of relying on a fixed delay.
    nextFrame(() => {
      this.bus.publish({ type: "FocusTerminal", payload: terminalId });
    });
  }

  /** Runs `callback` once every focus deferred up to now has been given: the frame after. */
  afterDeferredFocus(callback: () => void): void {
    nextFrame(() => nextFrame(callback));
  }
}

function nextFrame(callback: () => void): void {
  const schedule =
    globalThis.requestAnimationFrame ??
    ((run: FrameRequestCallback) => queueMicrotask(() => run(0)));
  schedule(() => callback());
}
