import { Injectable } from "@angular/core";

/**
 * The actions features declare, for the action catalogue. The feature-host
 * fills this in its declaration phase - they are known independent of mode,
 * so CLI, HTTP and the palette can offer them whether or not the feature is on
 * (ARCHITECTURE.md 6.1). Their handlers come and go with the feature.
 */
@Injectable({ providedIn: "root" })
export class ActionNameRegistry {
  private readonly labels = new Map<string, string>();

  register(actions: ReadonlyArray<{ readonly name: string; readonly label: string }>): void {
    for (const action of actions) {
      this.labels.set(action.name, action.label);
    }
  }

  getActionNames(): ReadonlyArray<string> {
    return [...this.labels.keys()];
  }

  /** What a feature calls its action; undefined for any other action. */
  labelOf(actionName: string): string | undefined {
    return this.labels.get(actionName);
  }

  /** True when a feature declared this action name (known, regardless of mode). */
  has(actionName: string): boolean {
    return this.labels.has(actionName);
  }
}
