import { Injectable } from "@angular/core";
import { RemoteShellsPort } from "@cogno/core/api/remote-shells-port";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { isWslShellContext, ShellContextContract } from "@cogno/shared/domain";
import { DialogService } from "@cogno/shared/ui";
import { firstValueFrom } from "rxjs";
import { GitPlace, GitRepositoryService } from "./git-repository.service";
import { GitSignIns } from "./git-sign-ins.service";
import { GitViewState } from "./git-view-state.service";
import { GitAccessPlatform, GitAccessSituation, gitHostFor, knownGitHost } from "./hosts/git-hosts";
import { hostOf, isSshUrl } from "./model/git-remote-url";
import { machineKey } from "./model/machine-key";
import { GitAccessDialogComponent, GitAccessDialogData } from "./ui/git-access-dialog.component";

/** `git config` reads a few lines of config; no network. */
const CONFIG_TIMEOUT_MS = 10_000;

/**
 * Opens the access dialog for a remote: what git has for its host and the
 * ways to sign in. Commands go on the terminal's input line for the person to
 * run; the provider chosen for an unknown host is remembered with the view.
 */
@Injectable({ providedIn: "root" })
export class GitRemoteAccessService {
  constructor(
    private readonly repository: GitRepositoryService,
    private readonly view: GitViewState,
    private readonly dialogs: DialogService,
    private readonly navigator: TerminalNavigator,
    private readonly signIns: GitSignIns,
    private readonly remotes: RemoteShellsPort,
  ) {}

  /**
   * The other machine with the id `host`, as the person calls it; null for
   * this one. Git there uses the logins of that machine, and what it asks
   * reaches no dialog here.
   */
  async machine(host: string | undefined): Promise<string | null> {
    if (host === undefined) return null;
    const machines = await firstValueFrom(this.remotes.hosts$);
    return machines.find((machine) => machine.id === host)?.name ?? "the other machine";
  }

  /**
   * The dialog for the host `url` names - a remote's url or an origin; nothing
   * for a local path. It is about git as it runs at `place`, also when another
   * terminal has the focus by now. `rejected`: git just reported the credential it used
   * there as rejected. `signIn` runs git against the host, which then asks.
   */
  async open(
    url: string,
    place: GitPlace,
    why: { readonly rejected?: boolean; readonly signIn?: () => void } = {},
  ): Promise<void> {
    const host = hostOf(url);
    const { shellContext } = place;
    if (!host || !shellContext) return;
    // Null where git asks for no credentials, as over ssh: no helper serves that.
    const origin = await this.signIns.originOf(url);
    const machine = await this.machine(shellContext.host);
    const situation: GitAccessSituation = {
      host,
      origin,
      provider: gitHostFor(host, this.view.hosts()).id,
      platform: platformOf(shellContext),
      ssh: isSshUrl(url),
      helpers: origin ? await this.helpersFor(origin, place) : [],
      machine,
    };
    const data: GitAccessDialogData = {
      situation,
      rejected: why.rejected === true,
      askProvider: knownGitHost(host) === null,
      onProvider: (provider) => this.view.hosts.update((hosts) => ({ ...hosts, [host]: provider })),
      onSignIn: why.signIn ?? null,
      onInsert: (command) => this.insert(command, shellContext),
    };
    this.dialogs.open<GitAccessDialogData, void>(GitAccessDialogComponent, {
      title: `Access to ${host}`,
      data,
      width: "40rem",
      maxWidth: "calc(100vw - 2rem)",
    });
  }

  /**
   * The credential helpers git would ask for the origin, from its config - the
   * values, never a message. Read without includes: Cogno's own helper
   * reaches git through an include and would stand in front of the user's.
   * A helper the user set in a file their config includes is not seen either.
   */
  private async helpersFor(origin: string, place: GitPlace): Promise<ReadonlyArray<string>> {
    const result = await place.runInCwd(
      ["config", "--no-includes", "--get-urlmatch", "credential.helper", origin],
      CONFIG_TIMEOUT_MS,
    );
    if (!result || result.exitCode !== 0) return [];
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }

  /**
   * Put the command on the bound terminal's input line and bring the terminal
   * into view; the reason when the terminal refused.
   */
  private async insert(command: string, meantFor: ShellContextContract): Promise<string | null> {
    const session = this.repository.currentSession();
    if (!session) return "No terminal is bound - copy the command and run it yourself.";
    if (machineKey(session.shellContext) !== machineKey(meantFor)) {
      return "The current terminal is on another machine. Copy the command and run it in the right one.";
    }
    const result = await session.insertInput(command, session.contextRevision);
    if (result.status === "rejected") {
      return result.reason === "busy"
        ? "The terminal is running a command. Let it finish, then try again."
        : "The terminal did not take the command - copy it and run it yourself.";
    }
    await this.navigator.navigateToTerminal(session.identity.terminalId);
    return null;
  }
}

function platformOf(shellContext: Parameters<typeof isWslShellContext>[0]): GitAccessPlatform {
  if (isWslShellContext(shellContext)) return "wsl";
  return shellContext.backendOs;
}
