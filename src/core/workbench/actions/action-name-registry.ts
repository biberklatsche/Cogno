import { Injectable } from "@angular/core";
import { ActionCatalogEntryContract } from "@cogno/shared/domain";

/**
 * The actions features declare, for the action catalogue. The feature-host
 * fills this in its declaration phase - they are known independent of mode,
 * so CLI, HTTP and the palette can offer them whether or not the feature is on
 * (ARCHITECTURE.md 6.1). Their handlers come and go with the feature.
 */
@Injectable({ providedIn: "root" })
export class ActionNameRegistry {
  private readonly actions = new Map<string, ActionCatalogEntryContract>();

  register(actions: ReadonlyArray<ActionCatalogEntryContract>): void {
    for (const action of actions) {
      this.actions.set(action.name, action);
    }
  }

  getActionNames(): ReadonlyArray<string> {
    return [...this.actions.keys()];
  }

  /** The actions as the features declare them. */
  getActions(): ReadonlyArray<ActionCatalogEntryContract> {
    return [...this.actions.values()];
  }

  /** What a feature calls its action; undefined for any other action. */
  labelOf(actionName: string): string | undefined {
    return this.actions.get(actionName)?.label;
  }

  /** True when a feature declared this action name (known, regardless of mode). */
  has(actionName: string): boolean {
    return this.actions.has(actionName);
  }
}
