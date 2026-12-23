import { Injectable } from "@angular/core";
import { ConfirmDialogComponent, ConfirmDialogData, DialogService } from "@cogno/shared/ui";
import {
  GitDeleteBranchesDialogComponent,
  GitDeleteBranchesDialogData,
  GitDeleteBranchesResult,
} from "./ui/git-delete-branches-dialog.component";
import {
  GitPromptDialogComponent,
  GitPromptDialogData,
  GitPromptResult,
} from "./ui/git-prompt-dialog.component";

/** The questions the git panel asks: a confirmation, names to type, branches to choose. */
@Injectable({ providedIn: "root" })
export class GitDialogs {
  constructor(private readonly dialogs: DialogService) {}

  confirm(message: string, confirmLabel: string): Promise<boolean> {
    const ref = this.dialogs.open<ConfirmDialogData, boolean>(ConfirmDialogComponent, {
      title: "Git",
      data: { message, confirmLabel, cancelLabel: "Cancel" },
      width: "32rem",
      maxWidth: "calc(100vw - 2rem)",
    });
    return ref.result.then((result) => result ?? false);
  }

  async confirmThen(
    message: string,
    confirmLabel: string,
    action: () => Promise<unknown>,
  ): Promise<void> {
    if (await this.confirm(message, confirmLabel)) await action();
  }

  prompt(title: string, data: GitPromptDialogData): Promise<GitPromptResult | undefined> {
    const ref = this.dialogs.open<GitPromptDialogData, GitPromptResult>(GitPromptDialogComponent, {
      title,
      data,
      width: "32rem",
      maxWidth: "calc(100vw - 2rem)",
    });
    return ref.result;
  }

  chooseBranches(data: GitDeleteBranchesDialogData): Promise<GitDeleteBranchesResult | undefined> {
    const ref = this.dialogs.open<GitDeleteBranchesDialogData, GitDeleteBranchesResult>(
      GitDeleteBranchesDialogComponent,
      { data, width: "36rem", maxWidth: "calc(100vw - 2rem)" },
    );
    return ref.result;
  }
}
