import { EffectRef, effect, Injectable, Injector } from "@angular/core";
import {
  SideMenuFeatureHandleContract,
  SideMenuFeatureLifecycleContract,
} from "@cogno/core/api/contributions";
import { AgentSharing } from "./agent-sharing.service";
import { CodingAgentStartupService } from "./coding-agent-startup.service";
import { CodingAgentStatusService } from "./coding-agent-status.service";

const ATTENTION_BADGE_COLORS = {
  error: "var(--color-red)",
  question: "var(--color-yellow)",
} as const;

@Injectable({ providedIn: "root" })
export class CodingAgentsSideMenuLifecycle {
  constructor(
    private readonly startupService: CodingAgentStartupService,
    private readonly statusService: CodingAgentStatusService,
    private readonly sharing: AgentSharing,
  ) {}

  create(
    injector: Injector,
    sideMenuFeatureHandle: SideMenuFeatureHandleContract,
  ): SideMenuFeatureLifecycleContract {
    let badgeEffect: EffectRef | undefined;

    return {
      onModeChange: (mode) => {
        badgeEffect?.destroy();
        badgeEffect = undefined;
        if (mode !== "on") {
          this.statusService.stop();
          this.sharing.stop();
          return;
        }
        this.statusService.start();
        this.sharing.start();
        void this.startupService.rescan();
        // The dot on the menu entry says an agent needs the user, even while the panel is closed.
        badgeEffect = effect(
          () => {
            const attention = this.statusService.attention();
            sideMenuFeatureHandle.updateBadgeColor(
              attention ? ATTENTION_BADGE_COLORS[attention] : undefined,
            );
          },
          { injector },
        );
      },
      onOpen: () => {
        void this.startupService.rescan();
      },
    };
  }
}
