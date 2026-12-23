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
  /** The commit the form amends, HEAD when that was switched on; null when it makes a new one. */
  readonly amended = signal<string | null>(null);
  readonly amending = computed(() => this.amended() !== null);
  readonly message = computed(
    (): GitMessage => ({ summary: this.summary(), description: this.description() }),
  );

  /** The message of that commit, as put in the form. */
  private amendedMessage: GitMessage = EMPTY;
  /**
   * What was typed before amending, the latest last. It is put back when
   * amending is switched off, or once the message kept in its place is used.
   */
  private setAside: GitMessage[] = [];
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
        if (head !== this.amended()) this.endAmend();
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
    const key = this.repository.key();
    const head = this.repository.head().sha;
    if (head === null || !this.canStartAmend(key, head)) return;
    const message = await this.repository.loadCommitMessage(head);
    // Asked again: it may be another commit by now, or have been clicked twice.
    if (message === null || !this.canStartAmend(key, head)) return;
    this.setAside.push(this.message());
    this.amended.set(head);
    this.amendedMessage = splitCommitMessage(message);
    this.show(this.amendedMessage);
  }

  private canStartAmend(key: string | null, head: string): boolean {
    const { repository } = this;
    const isShown = key === repository.key() && head === repository.head().sha;
    return isShown && this.canAmend() && !this.amending();
  }

  /**
   * A commit or amend in the repository `key` took `message`: the form
   * goes on with what was set aside for it, else empty. It stays when it is
   * another repository's by now, or holds something else.
   */
  used(key: string | null, message: GitMessage): void {
    if (key === this.draftOf && this.holds(message)) this.showSetAside();
  }

  /** A stash took the summary of `message` as its name: a description is stored nowhere and stays. */
  usedAsStashName(key: string | null, message: GitMessage): void {
    if (!message.description.trim()) this.used(key, message);
    else if (key === this.draftOf && this.holds(message)) this.summary.set("");
  }

  private clear(): void {
    this.amended.set(null);
    this.setAside = [];
    this.show(EMPTY);
  }

  private stopAmend(): void {
    if (this.amending()) this.showSetAside();
  }

  /** Amending is over without the person asking for it: a message they changed stays in the form. */
  private endAmend(): void {
    if (this.holds(this.amendedMessage)) this.stopAmend();
    else this.amended.set(null);
  }

  private showSetAside(): void {
    this.amended.set(null);
    this.show(this.setAside.pop() ?? EMPTY);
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
