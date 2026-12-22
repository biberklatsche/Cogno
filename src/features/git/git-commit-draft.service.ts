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
  /** The form amends the last commit instead of making a new one. */
  readonly amending = signal(false);

  /** The commit being amended: HEAD when amending was switched on. */
  private amended: string | null = null;
  /** The message of that commit, as put in the form. */
  private amendedMessage: GitMessage = EMPTY;
  /** What was typed before amending, put back when amending is switched off. */
  private beforeAmend: GitMessage = EMPTY;
  /** The message git prepared, as last put in the form. */
  private prepared: GitMessage | null = null;
  /** The repository the draft belongs to (its `key`); without one the draft stays. */
  private draftOf: string | null = null;

  /** Git's prepared message, compared by text: a refresh with the same message changes nothing. */
  private readonly preparedMessage = computed(() => this.repository.incoming()?.message ?? null);

  /** Amending needs a commit, and none while git is stopped in an operation. */
  readonly canAmend = computed(
    () => this.repository.head().sha !== null && this.repository.operation() === null,
  );

  /** What the repository says is there; not beside one, or while it is read for the first time. */
  private readonly isRead = computed(
    () => this.repository.key() !== null && !this.repository.reading(),
  );

  /** The name Stash gives the stash; empty for git's own. Not the message being amended. */
  readonly stashName = computed(() => (this.amending() ? "" : this.summary().trim()));

  constructor(private readonly repository: GitRepositoryService) {
    effect(() => {
      const key = this.repository.key();
      untracked(() => {
        if (key === null || key === this.draftOf) return;
        if (this.draftOf !== null) this.clear();
        this.draftOf = key;
      });
    });
    // Another commit checked out ends amending: the form would put this
    // commit's message on that one.
    effect(() => {
      if (!this.isRead()) return;
      const head = this.repository.head().sha;
      untracked(() => {
        if (head !== this.amended) this.endAmend();
      });
    });
    // An operation that starts (a merge that stopped) or a repository without
    // commits ends amending. A merge, cherry pick or revert that stopped has
    // its message ready; the form shows it, as `git commit` in a terminal
    // would - again for each stop (the next commit of a cherry pick), and gone
    // once the operation ends.
    effect(() => {
      const isOver = this.isRead() && !this.canAmend();
      const message = this.preparedMessage();
      untracked(() => {
        if (isOver) this.endAmend();
        this.syncPreparedMessage(message);
      });
    });
  }

  /** Switch amending on, with the last commit's message in the form, or off. */
  async setAmending(on: boolean): Promise<void> {
    if (!on) {
      this.stopAmend();
      return;
    }
    if (this.amending() || !this.canAmend()) return;
    const key = this.repository.key();
    const head = this.repository.head().sha;
    const message = await this.repository.loadCommitMessage("HEAD");
    if (message === null || key !== this.repository.key() || !this.canAmend()) return;
    if (head !== this.repository.head().sha) return;
    this.amended = head;
    this.beforeAmend = { summary: this.summary(), description: this.description() };
    this.amending.set(true);
    this.amendedMessage = splitCommitMessage(message);
    this.show(this.amendedMessage);
  }

  /**
   * A commit, amend or stash in the repository `key` took the message: an
   * empty form, unless the form is another repository's by now.
   */
  used(key: string | null): void {
    if (key === this.draftOf) this.clear();
  }

  private clear(): void {
    this.amending.set(false);
    this.show(EMPTY);
  }

  private stopAmend(): void {
    if (!this.amending()) return;
    this.amending.set(false);
    this.show(this.beforeAmend);
  }

  /** Amending is over without the person asking for it: a message they changed stays in the form. */
  private endAmend(): void {
    if (this.holds(this.amendedMessage)) this.stopAmend();
    else this.amending.set(false);
  }

  /** Puts git's prepared message in the form, or takes it out; what the person typed stays. */
  private syncPreparedMessage(message: string | null): void {
    if (this.amending() || !this.formIsPrepared()) return;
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
