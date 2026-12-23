import { DestroyRef, Injectable, signal } from "@angular/core";
import { SignInProvider, SignInStatus, SignIns } from "@cogno/platform";

/** Where a sign-in in the browser stands, for whichever view started it or shows it. */
export type SignInAttempt = { readonly waiting: boolean; readonly failure?: string };

/**
 * The sign-ins Cogno holds, as the git feature shows them. The backend owns
 * them (ARCHITECTURE.md 2.1, "Anmeldungen"); this keeps the list current for
 * the dialogs and passes their requests on.
 */
@Injectable({ providedIn: "root" })
export class GitSignIns {
  private readonly statusesSignal = signal<ReadonlyArray<SignInStatus>>([]);
  /** Everything signed in, in the browser or by hand. */
  readonly statuses = this.statusesSignal.asReadonly();
  private readonly attempts = signal<Readonly<Record<string, SignInAttempt>>>({});
  /** Origins whose waiting sign-in the user backed out of: that is no failure to show. */
  private readonly backedOut = new Set<string>();

  constructor(
    private readonly signIns: SignIns,
    destroyRef: DestroyRef,
  ) {
    void signIns
      .onChanged((statuses) => this.statusesSignal.set(statuses))
      .then((unlisten) => destroyRef.onDestroy(unlisten));
    void signIns.list().then(
      (statuses) => this.statusesSignal.set(statuses),
      () => undefined,
    );
  }

  /** The origin git asks credentials for at `remote`, as the backend spells it; null for ssh or a path. */
  async originOf(remote: string): Promise<string | null> {
    try {
      return await this.signIns.originOf(remote);
    } catch {
      return null;
    }
  }

  status(origin: string): SignInStatus | null {
    return this.statuses().find((status) => status.origin === origin) ?? null;
  }

  /** The last sign-in started for `origin` here; none before the first. */
  attempt(origin: string): SignInAttempt | undefined {
    return this.attempts()[origin];
  }

  /**
   * Opens the browser; null once the sign-in is stored, else why it did not
   * happen. The attempt shows the reason too, unless the user backed out.
   */
  async signIn(origin: string, provider: SignInProvider): Promise<string | null> {
    this.backedOut.delete(origin);
    this.setAttempt(origin, { waiting: true });
    let failure: string | null = null;
    try {
      await this.signIns.signIn(origin, provider);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const backedOut = this.backedOut.delete(origin);
    this.setAttempt(origin, {
      waiting: false,
      failure: backedOut ? undefined : (failure ?? undefined),
    });
    return failure;
  }

  /** Backs out of the sign-in still waiting for the browser; nothing when none waits. */
  cancel(origin: string): void {
    if (!this.attempt(origin)?.waiting) return;
    this.backedOut.add(origin);
    void this.signIns.cancel(origin);
  }

  signOut(origin: string): Promise<void> {
    return this.signIns.signOut(origin);
  }

  private setAttempt(origin: string, attempt: SignInAttempt): void {
    this.attempts.update((attempts) => ({ ...attempts, [origin]: attempt }));
  }
}
