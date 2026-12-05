import { Observable } from "rxjs";

/**
 * What programs on this machine say through hooks, and paired machines
 * (ARCHITECTURE.md 2.7.1): whether those may follow it here, and which of
 * them let this one follow theirs. The host enforces it.
 */
export abstract class HookSharingPort {
  /** Lets paired machines follow the hooks here, or no more. The last said holds. */
  abstract share(on: boolean): Promise<void>;
  /**
   * The connected machines that do not share their hooks with this one, once
   * they said so: what each is known by.
   */
  abstract readonly notSharing$: Observable<readonly string[]>;
}
