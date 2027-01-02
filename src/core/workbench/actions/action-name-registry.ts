import { Injectable } from "@angular/core";
import { ActionCatalogEntryContract } from "@cogno/shared/domain";
import { coreActionCatalog } from "./catalog";

/**
 * Every action Cogno knows: core's, and those the features declare. The
 * feature-host adds the features' in its declaration phase - they are known
 * independent of mode, so CLI, HTTP and the palette can offer them whether or
 * not the feature is on (ARCHITECTURE.md 6.1). Their handlers come and go
 * with the feature.
 */
@Injectable({ providedIn: "root" })
export class ActionNameRegistry {
  private readonly actions = new Map<string, ActionCatalogEntryContract>(
    coreActionCatalog.map((action) => [action.name, action]),
  );

  /** Adds the actions of the features. */
  register(actions: ReadonlyArray<ActionCatalogEntryContract>): void {
    for (const action of actions) {
      this.actions.set(action.name, action);
    }
  }

  getActionNames(): ReadonlyArray<string> {
    return [...this.actions.keys()];
  }

  getActions(): ReadonlyArray<ActionCatalogEntryContract> {
    return [...this.actions.values()];
  }

  /** What the action is called in the palette; undefined for a name nobody declared. */
  labelOf(actionName: string): string | undefined {
    return this.actions.get(actionName)?.label;
  }

  /** True when core or a feature declared this action name (known, regardless of mode). */
  has(actionName: string): boolean {
    return this.actions.has(actionName);
  }
}
