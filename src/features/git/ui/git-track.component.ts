import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { IconComponent, TooltipDirective } from "@cogno/shared/ui";
import type { GitBranch } from "../model/git-model";

/** How far a branch is behind and ahead of its upstream; nothing when it is level. */
@Component({
  selector: "app-git-track",
  standalone: true,
  imports: [IconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (branch().behind > 0) {
      <span class="track" [appTooltip]="branch().behind + ' behind'">{{ branch().behind }}<app-icon name="mdiArrowDown"></app-icon></span>
    }
    @if (branch().ahead > 0) {
      <span class="track" [appTooltip]="branch().ahead + ' ahead'">{{ branch().ahead }}<app-icon name="mdiArrowUp"></app-icon></span>
    }
  `,
  styles: [
    `
      :host { display: contents; }
      .track {
        display: inline-flex;
        align-items: center;
        font-size: var(--git-font-small);
        color: var(--git-subtle);
      }
      app-icon { width: 11px; height: 11px; }
    `,
  ],
})
export class GitTrackComponent {
  readonly branch = input.required<GitBranch>();
}
