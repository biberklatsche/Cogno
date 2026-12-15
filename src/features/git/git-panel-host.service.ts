import { Injectable } from "@angular/core";
import { SideMenuFeatureHandleContract } from "@cogno/core/api/contributions";

/**
 * The side panel the git view stands in, for the parts that need more of it
 * than their own place: the lifecycle attaches the panel's handle.
 */
@Injectable({ providedIn: "root" })
export class GitPanelHost {
  private handle: SideMenuFeatureHandleContract | null = null;

  attach(handle: SideMenuFeatureHandleContract): void {
    this.handle = handle;
  }

  /** Spread the panel over the terminals until it loses the keyboard: for what does not fit narrow. */
  expand(): void {
    this.handle?.expand();
  }
}
