import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ProgramStatusPort, TerminalProgramStatus } from "@cogno/core/api/program-status-port";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { RemoteHostsService } from "@cogno/core/workbench/hosts/remote-hosts.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import { Hosts } from "@cogno/platform/hosts";
import { ProgramStatusMessage, ProgramStatusSource } from "@cogno/platform/program-status";
import { TerminalId } from "@cogno/shared/domain";
import { defer, Observable, Subject, startWith } from "rxjs";

/** What another machine says of one of its terminals. */
type Said = {
  status: TerminalProgramStatus;
  /** Whether its machine has named the shell as one of its own. */
  known: boolean;
  /** A reading of its machine did not name the shell. */
  missed: boolean;
};

/**
 * Keeps what the hosts say the programs in the terminals report. Of this
 * machine the app sends a window only what is of its panes; of another all
 * windows hear.
 *
 * What another machine says counts once it has named the shell as its own:
 * about a shell not known yet it waits for the next reading of that machine.
 * It holds until the shell ends (`RemoteTerminals.ended$`), as for every
 * other thing shown of it.
 * What a machine that shares no more said is forgotten - but of a terminal
 * with a pane here, which it shows.
 */
@Injectable({ providedIn: "root" })
export class ProgramStatusAdapterService extends ProgramStatusPort {
  private readonly here = new Map<TerminalId, TerminalProgramStatus>();
  /** By machine. */
  private readonly elsewhere = new Map<string, Map<TerminalId, Said>>();
  /** The machines that are connected and share no more. */
  private notSharing: ReadonlyArray<string> = [];
  private readonly news = new Subject<ReadonlyMap<TerminalId, TerminalProgramStatus>>();

  readonly statuses$: Observable<ReadonlyMap<TerminalId, TerminalProgramStatus>> = defer(() =>
    this.news.pipe(startWith(this.shown())),
  );

  constructor(
    source: ProgramStatusSource,
    private readonly hosts: Hosts,
    private readonly remoteTerminals: RemoteTerminals,
    private readonly gridList: GridListService,
    remoteHosts: RemoteHostsService,
    bus: AppBus,
    ref: DestroyRef,
  ) {
    super();
    remoteTerminals.sessions$.pipe(takeUntilDestroyed(ref)).subscribe((known) => {
      this.onSessions(known);
    });
    remoteTerminals.ended$.pipe(takeUntilDestroyed(ref)).subscribe(({ host, terminalId }) => {
      if (this.elsewhere.get(host)?.delete(terminalId)) this.publish();
    });
    remoteHosts.connections$.pipe(takeUntilDestroyed(ref)).subscribe((connections) => {
      this.notSharing = [...connections]
        .filter(
          ([, connection]) =>
            connection.status === "connected" && connection.statusShared === false,
        )
        .map(([host]) => host);
      for (const host of this.notSharing) this.forgetUnshown(host);
      this.publish();
    });
    bus
      .on$("TerminalRemoved")
      .pipe(takeUntilDestroyed(ref))
      .subscribe(({ payload }) => {
        if (!payload) return;
        this.here.delete(payload);
        // Its machine told of it only because it was shown here.
        for (const host of this.notSharing) this.elsewhere.get(host)?.delete(payload);
        this.publish();
      });
    /** The terminals heard of while asking how things stand. */
    let heard: Set<TerminalId> | undefined = new Set();
    source
      .listen((message) => {
        heard?.add(message.terminalId);
        this.keep(message);
        this.publish();
      })
      .then((unlisten) => {
        ref.onDestroy(() => unlisten());
        // What was reported before this window listened.
        return source.current();
      })
      .then((current) => {
        // What was heard meanwhile is newer than what was asked for.
        for (const message of current) if (!heard?.has(message.terminalId)) this.keep(message);
        heard = undefined;
        this.publish();
      })
      .catch(() => undefined);
  }

  share(on: boolean): Promise<void> {
    return this.hosts.shareStatus(on);
  }

  private keep(message: ProgramStatusMessage): void {
    const { terminalId, host, records, running, quiet } = message;
    const status: TerminalProgramStatus = { terminalId, records, running, quiet };
    const reportsNothing = records.length === 0;
    if (host === undefined) {
      if (reportsNothing) this.here.delete(terminalId);
      else this.here.set(terminalId, status);
    } else if (reportsNothing) {
      this.elsewhere.get(host)?.delete(terminalId);
    } else {
      const said = this.elsewhere.get(host) ?? new Map<TerminalId, Said>();
      const known = this.remoteTerminals.sessionOf(host, terminalId) !== undefined;
      said.set(terminalId, { status, known, missed: false });
      this.elsewhere.set(host, said);
    }
  }

  /**
   * A machine that is gone says nothing. A shell it said something of before
   * naming it is waited for: one reading may have crossed what was said, the
   * next one knows.
   */
  private onSessions(known: ReadonlyMap<string, KnownSessions>): void {
    for (const [host, said] of this.elsewhere) {
      const reading = known.get(host);
      if (!reading) this.elsewhere.delete(host);
      if (reading?.status !== "loaded") continue;
      for (const [terminalId, entry] of said) {
        if (entry.known) continue;
        if (this.remoteTerminals.sessionOf(host, terminalId)) entry.known = true;
        else if (entry.missed) said.delete(terminalId);
        else entry.missed = true;
      }
    }
    this.publish();
  }

  /** Says how things stand. What was news is none after it: who reads later is not told again. */
  private publish(): void {
    // Nobody listens: what is news stays news for who comes first.
    if (!this.news.observed) return;
    this.news.next(this.shown());
    for (const [terminalId, status] of this.here) {
      if (!status.quiet) this.here.set(terminalId, { ...status, quiet: true });
    }
    for (const [host, said] of this.elsewhere) {
      for (const [terminalId, entry] of said) {
        if (!entry.status.quiet && this.counts(host, terminalId, entry)) {
          entry.status = { ...entry.status, quiet: true };
        }
      }
    }
  }

  private shown(): ReadonlyMap<TerminalId, TerminalProgramStatus> {
    const statuses = new Map(this.here);
    for (const [host, said] of this.elsewhere) {
      for (const [terminalId, entry] of said) {
        if (this.counts(host, terminalId, entry)) statuses.set(terminalId, entry.status);
      }
    }
    return statuses;
  }

  /** Whether what `host` says of the terminal is shown here. */
  private counts(host: string, terminalId: TerminalId, said: Said): boolean {
    if (!said.known) return false;
    const hasPane = this.gridList.findTabIdByTerminalId(terminalId) !== undefined;
    // Not of a terminal open here as one of another machine.
    return !hasPane || this.gridList.findHostByTerminalId(terminalId) === host;
  }

  /** `host` shares no more: it says nothing of the terminals no pane here has. */
  private forgetUnshown(host: string): void {
    const said = this.elsewhere.get(host);
    for (const terminalId of said?.keys() ?? []) {
      if (this.gridList.findTabIdByTerminalId(terminalId) === undefined) said?.delete(terminalId);
    }
  }
}
