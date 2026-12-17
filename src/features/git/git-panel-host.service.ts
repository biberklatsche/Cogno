import { Injectable, Type } from "@angular/core";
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

  /** Show a component beside the panel, which stays as it is; `null` takes it away. */
  showBeside(component: Type<unknown> | null): void {
    this.handle?.showBeside(component);
  }
}
