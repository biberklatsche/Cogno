import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { Config } from "@cogno/core/infrastructure/config/models/config";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { INTEGRATION_VERSION } from "@cogno/core/session/shells/shell-integration.manifest";
import { OfferedProfileContract } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { BehaviorSubject, combineLatest, concatMap, distinctUntilChanged, map } from "rxjs";

type Offer = { readonly profiles: OfferedProfileContract[]; readonly default?: string };

/**
 * Offers this machine's host the shell profiles of the config, for paired
 * machines to start shells by - none until whoever decides on that lets
 * them (`RemoteShellsPort.offerNewShells`). The host starts nothing else for another
 * machine, so that decision holds there.
 */
@Injectable({ providedIn: "root" })
export class ProfileOffer {
  private readonly newShells = new BehaviorSubject(false);

  constructor(
    configService: ConfigService,
    private readonly hosts: Hosts,
    destroyRef: DestroyRef,
  ) {
    combineLatest([configService.config$, this.newShells])
      .pipe(
        map(([config, newShells]) => offerOf(config, newShells)),
        distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        // One after the other: the host keeps what came last.
        concatMap((offer) => this.say(offer)),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe();
  }

  /** Whether paired machines may open new shells here. */
  setNewShells(on: boolean): void {
    this.newShells.next(on);
  }

  private async say(offer: Offer): Promise<void> {
    try {
      await this.hosts.offerProfiles(offer.profiles, offer.default);
    } catch (error) {
      ErrorReporter.reportException({ error, handled: true, source: "ProfileOffer" });
    }
  }
}

function offerOf({ shell }: Config, newShells: boolean): Offer {
  if (!newShells || !shell) return { profiles: [] };
  const named = Object.entries(shell.profiles);
  const inOrder = [
    ...(shell.order ?? []).flatMap((name) => named.filter(([other]) => other === name)),
    ...named.filter(([name]) => !shell.order?.includes(name)),
  ];
  return {
    profiles: inOrder.map(([name, profile]) => ({
      name,
      profile,
      integrationVersion: INTEGRATION_VERSION,
    })),
    default: shell.default,
  };
}
