import { DestroyRef, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { OpenedHere, OpenedHerePort } from "@cogno/core/api/opened-here-port";
import {
  HostShells,
  RemoteHost,
  RemoteShell,
  RemoteShellsPort,
} from "@cogno/core/api/remote-shells-port";
import { TerminalStatus, TerminalStatusPort } from "@cogno/core/api/terminal-status-port";
import { isHostError } from "@cogno/platform";
import { Subscription } from "rxjs";

/** What did not work, and on which machine; none when it was about no paired one. */
export type PanelFailure = { readonly host?: string; readonly message: string };

/** What says that `machine` lets nobody open a shell there, and where to change it. */
function newShellsOff(machine: string): string {
  return `New shells are off on ${machine}. Switch on feature.remote.new_shells there.`;
}

/** Whether the user gave up on what they asked for: nothing went wrong. */
function gaveUp(error: unknown): boolean {
  return isHostError(error, "hungUp");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What the Remote panel shows: the paired machines, and the shells that run
 * on every connected one.
 */
@Injectable({ providedIn: "root" })
export class RemotePanelService {
  private readonly hostsSignal = signal<readonly RemoteHost[]>([]);
  private readonly shellsSignal = signal<ReadonlyMap<string, HostShells>>(new Map());
  private readonly failureSignal = signal<PanelFailure | undefined>(undefined);

  private readonly openedHereSignal = signal<readonly OpenedHere[]>([]);
  private readonly statusesSignal = signal<ReadonlyMap<string, TerminalStatus>>(new Map());
  private looking?: Subscription;

  /** What goes on in the terminals something goes on in. */
  readonly statuses = this.statusesSignal.asReadonly();

  /** The shells paired machines opened on this one; known while the panel is open. */
  readonly openedHere = this.openedHereSignal.asReadonly();
  readonly hosts = this.hostsSignal.asReadonly();
  /** The shells by the host's id. */
  readonly shells = this.shellsSignal.asReadonly();
  /** Why the last thing the user asked for did not work. */
  readonly failure = this.failureSignal.asReadonly();

  constructor(
    private readonly port: RemoteShellsPort,
    private readonly openedHerePort: OpenedHerePort,
    private readonly notifications: NotificationCenterPort,
    terminalStatus: TerminalStatusPort,
    destroyRef: DestroyRef,
  ) {
    terminalStatus.statuses$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((statuses) => this.statusesSignal.set(statuses));
    this.port.hosts$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((hosts) => this.hostsSignal.set(hosts));
    this.port.shells$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((shells) => this.shellsSignal.set(shells));
  }

  open(): void {
    this.looking ??= this.openedHerePort.openedHere$.subscribe((opened) =>
      this.openedHereSignal.set(opened),
    );
  }

  /** The panel closed: what did not work back then is no news when it opens. */
  close(): void {
    this.looking?.unsubscribe();
    this.looking = undefined;
    this.failureSignal.set(undefined);
  }

  /**
   * Connects a machine. When that does not work, the user is notified and
   * the machine stays offline; not when the user gave up on it.
   */
  connect(host: RemoteHost): void {
    this.failureSignal.set(undefined);
    this.port.connect(host.id).catch((error: unknown) => {
      if (gaveUp(error)) return;
      this.notifications.dispatch({
        header: `Could not connect to ${host.name}`,
        body: messageOf(error),
        type: "error",
        timestamp: new Date(),
      });
    });
  }

  disconnect(host: string): Promise<boolean> {
    return this.attempt(host, () => this.port.disconnect(host));
  }

  /** Renames a machine; resolves with why not, if it did not. */
  async renameHost(host: string, name: string): Promise<string | undefined> {
    try {
      await this.port.renameHost(host, name);
      return undefined;
    } catch (error) {
      return messageOf(error);
    }
  }

  /**
   * Removes a machine. When that machine did not hear of it, the user is
   * notified: that stays to be read, whatever the panel does meanwhile.
   */
  removeHost(host: RemoteHost): Promise<boolean> {
    return this.attempt(host.id, async () => {
      if (await this.port.removeHost(host.id)) return;
      this.notifications.dispatch({
        header: `Removed ${host.name} here only`,
        body: `${host.name} could not be reached to remove this machine too. This machine now refuses connections from it. To revoke access in both directions, remove this machine on ${host.name} too.`,
        type: "warning",
        timestamp: new Date(),
      });
    });
  }

  /** Shows the shells in this window. */
  show(host: string, shells: readonly RemoteShell[]): Promise<boolean> {
    const terminalIds = shells.map(({ terminalId }) => terminalId);
    return this.attempt(host, () => this.port.show(host, terminalIds));
  }

  /** Opens a new shell on `host`, by its profile of that name or its default one. */
  openShell(host: string, profile?: string): Promise<boolean> {
    return this.attempt(host, async () => {
      try {
        await this.port.open(host, profile);
      } catch (error) {
        if (!isHostError(error, "newShellsOff")) throw error;
        const name = this.hosts().find(({ id }) => id === host)?.name ?? "that machine";
        throw new Error(newShellsOff(name));
      }
    });
  }

  showOpenedHere(shell: RemoteShell): Promise<boolean> {
    return this.attempt(undefined, () => this.openedHerePort.show(shell.terminalId));
  }

  /** Ends a shell another machine opened here; false when it could not. */
  endOpenedHere(shell: RemoteShell): Promise<boolean> {
    return this.attempt(undefined, () => this.openedHerePort.end(shell.terminalId));
  }

  /** Ends the shell; false when it could not. */
  end(host: string, shell: RemoteShell): Promise<boolean> {
    return this.attempt(host, () => this.port.end(host, shell.terminalId));
  }

  /** Does what the user asked for on `host`; why not shows there, unless they gave up on it. */
  /** Whether it worked. */
  private async attempt(host: string | undefined, action: () => Promise<void>): Promise<boolean> {
    this.failureSignal.set(undefined);
    try {
      await action();
      return true;
    } catch (error) {
      if (!gaveUp(error)) this.failureSignal.set({ host, message: messageOf(error) });
      return false;
    }
  }
}
