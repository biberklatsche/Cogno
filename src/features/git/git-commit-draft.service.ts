import { computed, effect, Injectable, signal, untracked } from "@angular/core";
import { GitRepositoryService } from "./git-repository.service";
import { splitCommitMessage } from "./model/git-parsers";

type GitMessage = { readonly summary: string; readonly description: string };

const EMPTY: GitMessage = { summary: "", description: "" };

/**
 * The commit message being written, shared by the commit form and the
 * toolbar's Stash, which takes the summary as the stash's name. It outlives
 * the form, so selecting a commit and coming back keeps it; another
 * repository starts empty.
 */
@Injectable({ providedIn: "root" })
export class GitCommitDraft {
  readonly summary = signal("");
  readonly description = signal("");
  readonly message = computed(
    (): GitMessage => ({ summary: this.summary(), description: this.description() }),
  );

  /** The message git prepared, as last put in the form. */
  private prepared: GitMessage | null = null;
  /** The repository the draft belongs to (its `key`); without one the draft stays. */
  private draftOf: string | null = null;

  /** Git's prepared message, compared by text: a refresh with the same message changes nothing. */
  private readonly preparedMessage = computed(() => this.repository.incoming()?.message ?? null);

  /** The name Stash gives the stash; empty for git's own. */
  readonly stashName = computed(() => this.summary().trim());

  constructor(private readonly repository: GitRepositoryService) {
    effect(() => {
      const key = this.repository.key();
      untracked(() => {
        if (key === null || key === this.draftOf) return;
        if (this.draftOf !== null) this.show(EMPTY);
        this.draftOf = key;
      });
    });
    // A merge, cherry pick or revert that stopped has its message ready; the
    // form shows it, as `git commit` in a terminal would - again for each stop
    // (the next commit of a cherry pick), and gone once the operation ends.
    effect(() => {
      const message = this.preparedMessage();
      untracked(() => this.syncPreparedMessage(message));
    });
  }

  /**
   * A commit in the repository `key` took `message`: the form is empty
   * again. It stays when it is another repository's by now, or holds
   * something else.
   */
  used(key: string | null, message: GitMessage): void {
    if (key === this.draftOf && this.holds(message)) this.show(EMPTY);
  }

  /** A stash took the summary of `message` as its name: a description is stored nowhere and stays. */
  usedAsStashName(key: string | null, message: GitMessage): void {
    if (!message.description.trim()) this.used(key, message);
    else if (key === this.draftOf && this.holds(message)) this.summary.set("");
  }

  /** Puts git's prepared message in the form, or takes it out; what the person typed stays. */
  private syncPreparedMessage(message: string | null): void {
    if (!this.formIsPrepared()) return;
    const parsed = message ? splitCommitMessage(message) : null;
    this.prepared = parsed;
    this.show(parsed ?? EMPTY);
  }

  /** The form is empty or still holds the prepared message unchanged. */
  private formIsPrepared(): boolean {
    return this.holds(EMPTY) || (this.prepared !== null && this.holds(this.prepared));
  }

  private holds(message: GitMessage): boolean {
    return this.summary() === message.summary && this.description() === message.description;
  }

  private show(message: GitMessage): void {
    this.summary.set(message.summary);
    this.description.set(message.description);
  }
}
