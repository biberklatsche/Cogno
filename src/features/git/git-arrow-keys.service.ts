import { Injectable } from "@angular/core";
import { GitViewState } from "./git-view-state.service";

/** Who walks the files of what is selected: the panel that lists them. */
export type GitFileWalk = {
  /** The diff of the file above or below the open one, or of the first. */
  stepFile(step: 1 | -1): void;
  /** Whether there is a file to step to at all: none while they load, none in an empty list. */
  hasFiles(): boolean;
};

/** Where the person types or chooses: there the arrow keys are the field's. */
const FIELD = "input, textarea, select";

/**
 * The arrow keys in the panel: up and down through the tree, right into the
 * files of what is selected, up and down through those, left back. "In the
 * files" is the open diff, which stands where the tree was.
 *
 * Bound while the panel has the keyboard (`GitSideMenuLifecycle`), so the
 * workbench decides when they are the panel's at all; `takes` says which
 * presses are.
 */
@Injectable({ providedIn: "root" })
export class GitArrowKeys {
  static readonly keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

  private files: GitFileWalk | null = null;

  constructor(private readonly view: GitViewState) {}

  /** The panel that lists the files of the selection says it is there; null once none is. */
  walkFilesWith(files: GitFileWalk | null): void {
    this.files = files;
  }

  /**
   * Whether this press is the panel's. Not with a modifier, which makes it
   * another key; not in a field, where it moves the caret; and not an arrow
   * that leads nowhere from here - back without a diff open, into files that
   * are not there - which stays the page's.
   */
  takes(event: KeyboardEvent): boolean {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest(FIELD))) {
      return false;
    }
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown":
        return true;
      case "ArrowRight":
        return !this.inFiles() && (this.files?.hasFiles() ?? false);
      case "ArrowLeft":
        return this.inFiles();
      default:
        return false;
    }
  }

  press(event: KeyboardEvent): void {
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown": {
        const step = event.key === "ArrowDown" ? 1 : -1;
        if (this.inFiles()) this.files?.stepFile(step);
        else this.view.stepSelection(step);
        break;
      }
      case "ArrowRight":
        this.files?.stepFile(1);
        break;
      case "ArrowLeft":
        this.view.closeDiff();
        break;
    }
  }

  private inFiles(): boolean {
    return this.view.diff() !== null;
  }
}
