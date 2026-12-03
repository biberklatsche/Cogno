import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { Hosts } from "@cogno/platform/hosts";
import { concatMap, distinctUntilChanged, map } from "rxjs";

/**
 * Tells this machine's host whether paired machines may follow the agents that
 * run here (`remote.share_agents`). The host enforces it.
 */
@Injectable({ providedIn: "root" })
export class AgentSharing {
  constructor(configService: ConfigService, hosts: Hosts, destroyRef: DestroyRef) {
    configService.config$
      .pipe(
        map(({ remote }) => remote?.share_agents === "on"),
        distinctUntilChanged(),
        // One after the other: the host keeps what came last.
        concatMap((on) =>
          hosts.shareAgents(on).catch((error: unknown) => {
            ErrorReporter.reportException({ error, handled: true, source: "AgentSharing" });
          }),
        ),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe();
  }
}
