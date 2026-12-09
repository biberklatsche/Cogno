import { ApplicationRef, createComponent, DestroyRef, Injectable, Type } from "@angular/core";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { ShellProfile } from "@cogno/core/infrastructure/config/models/shell-config";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { SessionBackend } from "@cogno/core/session/host/session-backend";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { runningShell, shownByOtherCogno } from "@cogno/core/workbench/hosts/running-shell";
import { ShellsFoundAtStart } from "@cogno/core/workbench/hosts/shells-found-at-start.service";
import {
  isHostError,
  OsPlatform,
  SeenSessionContract,
  TerminalExitContract,
} from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { SessionKeybindings } from "../../terminal/+state/session-keybindings";
import { TerminalSessionRegistry } from "../../terminal/+state/terminal-session.registry";
import { TerminalComponent } from "../../terminal/terminal.component";
import { Pane } from "../+model/model";
import { SessionEntry, SessionScopeBuilder, SessionStart } from "./session-scope.builder";
import { closesPane } from "./shell-end";
import { FoundShell, WaitingPanes } from "./waiting-panes";

/** A pane whose shell runs on another machine. */
type RemotePane = Pane & { readonly host: string };

function isRemote(pane: Pane): pane is RemotePane {
  return pane.host !== undefined;
}

/**
 * Owns the sessions: one per terminal id, started as soon as the pane exists
 * in the layout - visible or not - and closed only on an explicit destroy.
 * The view is created lazily on the first mount and moved afterwards;
 * destroying a view never ends a session (ARCHITECTURE.md 2.3).
 *
 * A pane of this machine starts its shell - or, when the shell already runs
 * (Cogno was closed and it went on, or another Cogno started it), shows it.
 * A pane of another machine (`Pane.host`) only ever shows a shell that runs
 * there: it waits (`WaitingPanes`) until that machine is connected and has
 * said that the shell runs, and again when the connection breaks.
 *
 * A pane never takes a shell from another Cogno by itself: one that finds
 * its shell shown elsewhere says so, and the user decides.
 */
@Injectable({ providedIn: "root" })
export class PaneSessionManager {
  private readonly sessions = new Map<TerminalId, SessionEntry>();
  /** Where each pane is on screen, once it was. */
  private readonly mountPoints = new Map<TerminalId, HTMLElement>();
  /** Panes the user opened to show a shell here, whoever shows it now. */
  private readonly takingOver = new Set<TerminalId>();
  /**
   * Terminals whose session gave way to waiting (the machine, or word that
   * the shell is gone): the app still knows them, though no session is there.
   */
  private readonly withoutSession = new Set<TerminalId>();

  constructor(
    private readonly appRef: ApplicationRef,
    private readonly configService: ConfigService,
    private readonly bus: AppBus,
    private readonly sessionRegistry: TerminalSessionRegistry,
    private readonly os: OsPlatform,
    private readonly hosts: Hosts,
    private readonly shellsFoundAtStart: ShellsFoundAtStart,
    private readonly scopes: SessionScopeBuilder,
    private readonly waitingPanes: WaitingPanes,
    destroyRef: DestroyRef,
  ) {
    const reopenings = this.bus
      .on$("ReattachTerminal")
      .subscribe((action) => action.payload && void this.takeBack(action.payload, true));
    reopenings.add(
      this.sessionRegistry.facts$.subscribe(({ terminalId, fact }) => {
        // A shell that another Cogno took and let go again comes back by
        // itself, into the pane that still says where it went - unless yet
        // another Cogno shows it by now: taking it from there is the user's.
        if (fact.type === "handedBack") void this.takeBack(terminalId, false);
        // A shell already ran when the pane wanted to start one - Cogno did
        // not know it was there: it is shown instead.
        if (fact.type === "shellAlreadyRuns") void this.showRunningShell(terminalId);
        // The shell the pane was to show had ended by then.
        if (fact.type === "shellGone") this.onShellGone(terminalId);
        if (fact.type === "exited" && !closesPane(fact.exit)) {
          this.onShellLost(terminalId, fact.exit);
        }
      }),
    );
    destroyRef.onDestroy(() => reopenings.unsubscribe());
  }

  /**
   * Makes sure the pane's session exists and runs; a no-op once it does.
   * Returns nothing for a pane that has no session yet: one that waits for
   * its machine, or whose shell is gone.
   */
  ensureSession(pane: Pane): SessionEntry | undefined {
    const terminalId = pane.terminalId;
    if (!terminalId) return undefined;
    const existing = this.sessions.get(terminalId);
    if (existing) return existing;
    if (this.waitingPanes.isWaiting(terminalId)) return undefined;

    if (isRemote(pane)) {
      this.waitForShell(terminalId, pane);
      return undefined;
    }
    const backend: SessionBackend = { os: this.os.platform() };
    const running = this.shellsFoundAtStart.claim(terminalId);
    const start: SessionStart = running
      ? this.showing(pane, running, this.takingOver.delete(terminalId))
      : { kind: "spawn", profile: this.configuredProfile(pane) };
    const entry = this.open(terminalId, pane, backend, start);
    // What the window found at its start is as old as the window. A shell
    // said to be shown elsewhere is never attached to, so nothing would tell
    // that it ended or is free since: it is asked for once more.
    if (start.kind === "shownElsewhere") void this.reopenShowingRunning(terminalId, entry, false);
    return entry;
  }

  /**
   * The pane about to open for `terminalId` was asked for by the user to
   * show that shell here (`CreateTab.takeOver`): it takes it from whoever
   * shows it.
   */
  takeOverWhenOpened(terminalId: TerminalId): void {
    this.takingOver.add(terminalId);
  }

  /** The keybindings of the session `terminalId`, for central action dispatch. */
  getSessionKeybindings(terminalId: TerminalId): SessionKeybindings | undefined {
    return this.sessions.get(terminalId)?.keybindings;
  }

  /** Puts the pane's terminal - or what it shows while it waits - at `mountPoint`. */
  mount(pane: Pane, mountPoint: HTMLElement): void {
    const terminalId = pane.terminalId;
    if (!terminalId) return;
    this.mountPoints.set(terminalId, mountPoint);
    const entry = this.ensureSession(pane);
    if (entry) {
      this.mountView(entry, mountPoint);
    } else {
      this.waitingPanes.mount(terminalId, mountPoint);
    }
  }

  /** Final close (pane removed): the view, the session and everything bound to it. */
  destroy(terminalId?: TerminalId): void {
    if (!terminalId) return;
    // An answer that still comes finds the pane gone and opens nothing.
    this.waitingPanes.stop(terminalId);
    this.mountPoints.delete(terminalId);
    this.takingOver.delete(terminalId);
    this.closeSession(terminalId, true);
    // No session was there to say so; the app still has to hear it.
    if (this.withoutSession.delete(terminalId)) {
      this.bus.publish({ type: "TerminalRemoved", payload: terminalId });
    }
  }

  /**
   * Shows the shell of a pane whose session lost it to another Cogno again
   * here. `byUser`: the user asked for it, so the shell is taken from whoever
   * shows it; a shell that was let go is only shown while nobody else does.
   * Resolves to whether the pane's session was replaced.
   */
  async takeBack(terminalId: TerminalId, byUser: boolean): Promise<boolean> {
    const entry = this.sessions.get(terminalId);
    if (entry?.session.runtime.status !== "takenOver") return false;
    return this.reopenShowingRunning(terminalId, entry, byUser);
  }

  /**
   * The shell ended without the user ending it; the pane stays and says so.
   * A shell of another machine whose connection broke may run on there: the
   * pane waits for that machine again.
   */
  private onShellLost(terminalId: TerminalId, exit: TerminalExitContract): void {
    const entry = this.sessions.get(terminalId);
    if (!entry || !isRemote(entry.pane) || exit.kind !== "connectionLost") return;
    this.waitAgain(terminalId, entry.pane);
  }

  /**
   * A pane's start found its shell running already: it is shown instead -
   * unless another Cogno shows it and the user did not ask for it here.
   */
  private async showRunningShell(terminalId: TerminalId): Promise<void> {
    const entry = this.sessions.get(terminalId);
    if (entry?.session.runtime.status !== "starting") return;
    await this.reopenShowingRunning(terminalId, entry, this.takingOver.delete(terminalId));
  }

  /**
   * The pane's session gives way to one that shows the running shell. The
   * shell is asked for first: the new session needs its profile and secret,
   * and the shell may have ended meanwhile. `takeOver`: the shell is taken
   * from whoever shows it.
   */
  private async reopenShowingRunning(
    terminalId: TerminalId,
    entry: SessionEntry,
    takeOver: boolean,
  ): Promise<boolean> {
    const pane = entry.pane;
    let running: SeenSessionContract;
    try {
      running = await this.hosts.session(pane.host, terminalId);
    } catch (error) {
      if (this.sessions.get(terminalId) !== entry) return false;
      if (isHostError(error, "sessionNotFound")) {
        this.onShellGone(terminalId);
        return false;
      }
      if (isRemote(pane) && isHostError(error, "notConnected", "connectionLost")) {
        // The machine has to be connected first; the waiting pane does that.
        if (takeOver) this.takingOver.add(terminalId);
        this.waitAgain(terminalId, pane);
        return true;
      }
      if (entry.session.runtime.status === "starting") {
        entry.session.failStart(error);
      } else {
        ErrorReporter.reportException({
          error,
          handled: true,
          notify: true,
          source: "PaneSessionManager",
          context: { operation: "reopenShowingRunning", terminalId },
        });
      }
      return false;
    }
    if (this.sessions.get(terminalId) !== entry) return false;
    this.reopen(terminalId, entry, this.showing(pane, running, takeOver));
    return true;
  }

  /**
   * The shell a session was to show had ended: a pane of this machine starts
   * a new one, a pane of another says that it is gone.
   */
  private onShellGone(terminalId: TerminalId): void {
    const entry = this.sessions.get(terminalId);
    if (!entry) return;
    const pane = entry.pane;
    if (isRemote(pane)) {
      // The terminal stays: features must not hear that it went.
      this.closeSession(terminalId, false);
      this.waitingPanes.showGone(pane);
      this.mountWaiting(terminalId);
      return;
    }
    this.reopen(terminalId, entry, { kind: "spawn", profile: this.configuredProfile(pane) });
  }

  /** The pane of another machine waits for its shell; see `WaitingPanes`. */
  private waitForShell(terminalId: TerminalId, pane: RemotePane): void {
    this.waitingPanes.wait(pane, (found) => this.openFound(terminalId, pane, found));
  }

  /** The pane's session gives way to waiting for its machine again. */
  private waitAgain(terminalId: TerminalId, pane: RemotePane): void {
    // The terminal stays: features must not hear that it went.
    this.closeSession(terminalId, false);
    this.waitForShell(terminalId, pane);
    this.mountWaiting(terminalId);
  }

  private openFound(terminalId: TerminalId, pane: RemotePane, found: FoundShell): void {
    const start = this.showing(pane, found.session, this.takingOver.delete(terminalId));
    this.open(terminalId, pane, { host: pane.host, os: found.os }, start);
  }

  private mountWaiting(terminalId: TerminalId): void {
    const mountPoint = this.mountPoints.get(terminalId);
    if (mountPoint) this.waitingPanes.mount(terminalId, mountPoint);
  }

  /**
   * Replaces the pane's session by a new one that starts as `start` says, on
   * screen where the pane is. The terminal stays: features must not hear
   * that it went.
   */
  private reopen(terminalId: TerminalId, entry: SessionEntry, start: SessionStart): void {
    this.closeSession(terminalId, false);
    this.open(terminalId, entry.pane, entry.backend, start);
  }

  private open(
    terminalId: TerminalId,
    pane: Pane,
    backend: SessionBackend,
    start: SessionStart,
  ): SessionEntry {
    const entry = this.scopes.open(terminalId, pane, backend, start);
    this.sessions.set(terminalId, entry);
    this.withoutSession.delete(terminalId);
    const mountPoint = this.mountPoints.get(terminalId);
    if (mountPoint) this.mountView(entry, mountPoint);
    return entry;
  }

  private closeSession(terminalId: TerminalId, removed: boolean): void {
    const entry = this.sessions.get(terminalId);
    if (!entry) return;
    try {
      this.scopes.close(terminalId, entry, removed);
    } finally {
      this.sessions.delete(terminalId);
      if (!removed) this.withoutSession.add(terminalId);
    }
  }

  private mountView(entry: SessionEntry, mountPoint: HTMLElement): void {
    if (!entry.view) {
      const view = createComponent(TerminalComponent as Type<TerminalComponent>, {
        environmentInjector: entry.injector,
      });
      this.appRef.attachView(view.hostView);
      view.changeDetectorRef.detectChanges();
      entry.view = view;
    }
    mountPoint.appendChild(entry.view.location.nativeElement); // moved, not rebuilt
    entry.view.changeDetectorRef.detectChanges();
  }

  /**
   * How the pane's session shows `running`, a shell that already runs. One
   * that is shown elsewhere is taken from there only when `takeOver`. One
   * this window shows itself - its webview was loaded again - is shown on.
   */
  private showing(pane: Pane, running: SeenSessionContract, takeOver: boolean): SessionStart {
    const shell = runningShell(this.configuredProfile(pane), running);
    const { attached } = running;
    if (takeOver || attached.to === "nowhere" || running.shownInThisWindow) {
      return { kind: "showRunning", shell };
    }
    return {
      kind: "shownElsewhere",
      shell,
      by: shownByOtherCogno(attached),
    };
  }

  private configuredProfile(pane: Pane): ShellProfile {
    const shellProfile = this.configService.getShellProfileOrDefault(pane.shellName);
    if (pane.workingDir) {
      shellProfile.working_dir = pane.workingDir;
    }
    return shellProfile;
  }
}
