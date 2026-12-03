import { DestroyRef, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import {
  HostShells,
  RemoteHost,
  RemoteShell,
  RemoteShellsPort,
} from "@cogno/core/api/remote-shells-port";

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
  private readonly failureSignal = signal<string | undefined>(undefined);

  readonly hosts = this.hostsSignal.asReadonly();
  /** The shells by the host's id. */
  readonly shells = this.shellsSignal.asReadonly();
  /** Why the last thing the user asked for did not work. */
  readonly failure = this.failureSignal.asReadonly();

  constructor(
    private readonly port: RemoteShellsPort,
    private readonly notifications: NotificationCenterPort,
    destroyRef: DestroyRef,
  ) {
    this.port.hosts$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((hosts) => this.hostsSignal.set(hosts));
    this.port.shells$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((shells) => this.shellsSignal.set(shells));
  }

  /** The panel closed: what did not work back then is no news when it opens. */
  close(): void {
    this.failureSignal.set(undefined);
  }

  connect(host: string): void {
    this.failureSignal.set(undefined);
    // How it fails shows on the host itself.
    this.port.connect(host).catch(() => undefined);
  }

  disconnect(host: string): Promise<void> {
    return this.attempt(() => this.port.disconnect(host));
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
  removeHost(host: RemoteHost): Promise<void> {
    return this.attempt(async () => {
      if (await this.port.removeHost(host.id)) return;
      this.notifications.dispatch({
        header: `Removed ${host.name} here only`,
        body: `${host.name} could not be reached to remove this machine too. It is refused the next time it connects and can remove this machine then.`,
        type: "warning",
        timestamp: new Date(),
      });
    });
  }

  /** Shows the shells in this window. */
  show(host: string, shells: readonly RemoteShell[]): Promise<void> {
    const terminalIds = shells.map(({ terminalId }) => terminalId);
    return this.attempt(() => this.port.show(host, terminalIds));
  }

  /** Ends the shell. */
  end(host: string, shell: RemoteShell): Promise<void> {
    return this.attempt(() => this.port.end(host, shell.terminalId));
  }

  private async attempt(action: () => Promise<void>): Promise<void> {
    this.failureSignal.set(undefined);
    try {
      await action();
    } catch (error) {
      this.failureSignal.set(messageOf(error));
    }
  }
}
