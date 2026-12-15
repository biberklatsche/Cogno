import { Injectable } from "@angular/core";

/**
 * On which machines (`machineKey`) git itself was not usable at the last
 * look. Once it was not, the automatic triggers (focus, cwd, a finished
 * command) run git there no more: on macOS without the command line tools
 * every attempt pops Apple's install dialog. Opening the panel or an explicit
 * refresh asks again. Shared by the bound repository and the repositories
 * overview, so both stop and resume together.
 */
@Injectable({ providedIn: "root" })
export class GitAvailability {
  private readonly missing = new Set<string>();

  isMissing(machine: string): boolean {
    return this.missing.has(machine);
  }

  markMissing(machine: string): void {
    this.missing.add(machine);
  }

  reset(): void {
    this.missing.clear();
  }
}
