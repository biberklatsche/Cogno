import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { Config } from "@cogno/core/infrastructure/config/models/config";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { INTEGRATION_VERSION } from "@cogno/core/session/shells/shell-integration.writer";
import { OfferedProfileContract } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { concatMap, distinctUntilChanged, map } from "rxjs";

type Offer = { readonly profiles: OfferedProfileContract[]; readonly default?: string };

/**
 * Offers this machine's host the shell profiles of the config, for paired
 * machines to start shells by - none while `remote.new_shells` is off. The
 * host starts nothing else for another machine, so the setting holds there.
 */
@Injectable({ providedIn: "root" })
export class ProfileOffer {
  constructor(
    configService: ConfigService,
    private readonly hosts: Hosts,
    destroyRef: DestroyRef,
  ) {
    configService.config$
      .pipe(
        map(offerOf),
        distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        takeUntilDestroyed(destroyRef),
      )
      // One after the other: the host keeps what came last.
      .pipe(concatMap((offer) => this.say(offer)))
      .subscribe();
  }

  private async say(offer: Offer): Promise<void> {
    try {
      await this.hosts.offerProfiles(offer.profiles, offer.default);
    } catch (error) {
      ErrorReporter.reportException({ error, handled: true, source: "ProfileOffer" });
    }
  }
}

function offerOf({ remote, shell }: Config): Offer {
  if (remote?.new_shells !== "on" || !shell) return { profiles: [] };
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
