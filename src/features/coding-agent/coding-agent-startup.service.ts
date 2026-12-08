import { Injectable, Signal, signal } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { ICodingAgentProvider } from "@cogno/features/coding-agent/ports";
import { Executables } from "@cogno/platform/executables";
import { Logger } from "@cogno/platform/logger";
import { ConfirmDialogComponent, ConfirmDialogData, DialogService } from "@cogno/shared/ui";
import { CodingAgentProviderRegistry } from "./coding-agent-provider-registry.service";

type InstalledProviderEntry = {
  readonly provider: ICodingAgentProvider;
  readonly hasHook: boolean;
  /** The agent's CLI is in the PATH; without it only its config folder was found. */
  readonly hasCli: boolean;
};

/** An entry as a scan finds it: whether to offer the agent's hook is decided on the way. */
type ScannedProviderEntry = InstalledProviderEntry & { readonly offerHook: boolean };

/**
 * Where the user said no to a hook, or took one out again. Cogno offers the
 * hook once per agent; after that the panel is the place to change one's mind.
 */
const HOOK_DECISIONS_STORAGE_KEY = "cogno.coding-agents.hook-decisions";
type HookDecision = "declined" | "removed";

@Injectable({ providedIn: "root" })
export class CodingAgentStartupService {
  private readonly _installedProviders = signal<ReadonlyArray<InstalledProviderEntry>>([]);
  private readonly _isScanning = signal(false);
  /** A scan asked for while one ran; it runs once that one is done, looking for CLIs if any request did. */
  private requestedRescan: { lookForClis: boolean } | undefined;
  /**
   * Providers whose problem was already reported. Said once, not on every scan,
   * until the provider scans cleanly again.
   */
  private readonly reportedProblems = new Set<string>();
  /** The last lookup's CLIs; a scan after a hook change reuses them, as no CLI came or went. */
  private clis: Readonly<Record<string, string>> | undefined;

  readonly installedProviders: Signal<ReadonlyArray<InstalledProviderEntry>> =
    this._installedProviders.asReadonly();
  readonly isScanning: Signal<boolean> = this._isScanning.asReadonly();

  constructor(
    private readonly registry: CodingAgentProviderRegistry,
    private readonly dialogs: DialogService,
    private readonly notificationCenterPort: NotificationCenterPort,
    private readonly executables: Executables,
  ) {}

  /** Scans the agents; `lookForClis` false reuses the last lookup (it starts a login shell on macOS and Linux). */
  async rescan(lookForClis = true): Promise<void> {
    if (this._isScanning()) {
      this.requestedRescan = {
        lookForClis: lookForClis || (this.requestedRescan?.lookForClis ?? false),
      };
      return;
    }
    this._isScanning.set(true);

    if (lookForClis || !this.clis) this.clis = await this.findClis();
    const installed = await this.scanAll(this.clis);
    const needsHooks = installed.filter((entry) => entry.offerHook).map((entry) => entry.provider);

    this._installedProviders.set(installed);
    this._isScanning.set(false);

    const requested = this.requestedRescan;
    if (requested) {
      // Something changed during the scan (a hook installed from the panel):
      // this result may be stale, the next scan decides what to offer.
      this.requestedRescan = undefined;
      await this.rescan(requested.lookForClis);
      return;
    }
    if (needsHooks.length > 0) {
      await this.offerHookInstallation(needsHooks);
    }
  }

  /** Every agent that is there, in the registry's order. */
  private async scanAll(
    clis: Readonly<Record<string, string>> | undefined,
  ): Promise<ScannedProviderEntry[]> {
    const installed: ScannedProviderEntry[] = [];
    for (const provider of this.registry.providers) {
      // Unknown when the lookup itself failed: then nobody is told their CLI is missing.
      const hasCli = clis ? provider.cli.name in clis : true;
      const entry = await this.scan(provider, hasCli);
      if (entry) installed.push(entry);
    }
    return installed;
  }

  /**
   * One agent's entry, its outdated hook brought up to date on the way;
   * undefined when neither its CLI nor its config folder is there, or when
   * its config cannot be read (said once).
   */
  private async scan(
    provider: ICodingAgentProvider,
    hasCli: boolean,
  ): Promise<ScannedProviderEntry | undefined> {
    try {
      if (!hasCli && !(await provider.hasConfig())) return undefined;
      let state = await provider.hookState();
      const decision = this.decisionFor(provider);
      let updateFailed = false;
      // A hook the user took out stays out, even if an older one is left over.
      if (state === "outdated" && decision !== "removed") {
        updateFailed = !(await this.updateHook(provider));
        if (!updateFailed) state = "current";
      }
      if (!updateFailed) this.reportedProblems.delete(provider.id);
      return {
        provider,
        hasHook: state === "current",
        hasCli,
        // A hook for an agent that cannot run here would never report anything.
        offerHook: hasCli && state === "missing" && !decision,
      };
    } catch (error) {
      // An agent whose config cannot be read drops out of the list; say why.
      this.reportProblem(provider, `Could not read the ${provider.name} configuration`, error);
      return undefined;
    }
  }

  /** The CLIs found, by executable name, all agents in one lookup; undefined when it failed. */
  private async findClis(): Promise<Readonly<Record<string, string>> | undefined> {
    try {
      return await this.executables.find(this.registry.providers.map((p) => p.cli.name));
    } catch (error) {
      Logger.warn(`Could not look for the coding agents' CLIs: ${String(error)}`);
      return undefined;
    }
  }

  /** Installs the hook from the panel; a "no" or a removal from before no longer counts. */
  async installHook(provider: ICodingAgentProvider): Promise<void> {
    await this.changeHook(provider, "install", async () => {
      await provider.installHook();
      this.rememberDecision(provider, undefined);
    });
  }

  /** Takes the Cogno hook out of the agent's config; Cogno will not offer it again. */
  async removeHook(provider: ICodingAgentProvider): Promise<void> {
    await this.changeHook(provider, "remove", async () => {
      await provider.removeHook();
      this.rememberDecision(provider, "removed");
    });
  }

  /**
   * Brings an older Cogno version's hook up to date without asking: the user
   * agreed to the hook when it was installed. False when the update failed.
   */
  private async updateHook(provider: ICodingAgentProvider): Promise<boolean> {
    try {
      await provider.installHook();
      return true;
    } catch (error) {
      this.reportProblem(provider, `Could not update the ${provider.name} hook`, error);
      return false;
    }
  }

  private reportProblem(provider: ICodingAgentProvider, header: string, error: unknown): void {
    if (this.reportedProblems.has(provider.id)) return;
    this.reportedProblems.add(provider.id);
    this.notifyFailure(header, error);
  }

  private notifyFailure(header: string, error: unknown): void {
    this.notificationCenterPort.dispatch({
      header,
      body: error instanceof Error ? error.message : String(error),
      type: "error",
      timestamp: new Date(),
    });
  }

  /** Runs the change, then rescans; a failing provider becomes a notification. */
  private async changeHook(
    provider: ICodingAgentProvider,
    verb: "install" | "remove",
    change: () => Promise<void>,
  ): Promise<void> {
    try {
      await change();
    } catch (error) {
      this.notifyFailure(`Could not ${verb} the ${provider.name} hook`, error);
      return;
    }
    await this.rescan(false);
  }

  private async offerHookInstallation(needsHooks: ICodingAgentProvider[]): Promise<void> {
    const names = needsHooks.map((p) => p.name).join(", ");
    const ref = this.dialogs.open<ConfirmDialogData, boolean>(ConfirmDialogComponent, {
      title: "Coding agents found",
      data: {
        message: `${names} ${needsHooks.length === 1 ? "was" : "were"} found. Install hooks to monitor agent status?`,
      },
      width: "32rem",
      maxWidth: "calc(100vw - 2rem)",
    });
    const confirmed = (await ref.result) ?? false;

    if (!confirmed) {
      for (const provider of needsHooks) this.rememberDecision(provider, "declined");
      return;
    }

    for (const provider of needsHooks) {
      try {
        await provider.installHook();
      } catch (error) {
        this.notifyFailure(`Could not install the ${provider.name} hook`, error);
      }
    }

    await this.rescan(false);
  }

  private decisionFor(provider: ICodingAgentProvider): HookDecision | undefined {
    return this.readDecisions()[provider.id];
  }

  private rememberDecision(
    provider: ICodingAgentProvider,
    decision: HookDecision | undefined,
  ): void {
    const decisions = this.readDecisions();
    if (decision) {
      decisions[provider.id] = decision;
    } else {
      delete decisions[provider.id];
    }
    try {
      window.localStorage.setItem(HOOK_DECISIONS_STORAGE_KEY, JSON.stringify(decisions));
    } catch {
      // No storage (private window, blocked site data): the offer simply repeats.
    }
  }

  private readDecisions(): Record<string, HookDecision> {
    try {
      const raw = window.localStorage.getItem(HOOK_DECISIONS_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, HookDecision>)
        : {};
    } catch {
      return {};
    }
  }
}
