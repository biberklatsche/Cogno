import { Injectable } from "@angular/core";
import { ShellLineEditorActionContract } from "@cogno/core/session/shells/shell-definition";
import { ActionHandler, ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { CoreActionName } from "@cogno/core/workbench/actions/catalog";
import { SplitDirection } from "@cogno/core/workbench/grid-list/+model/model";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { RemoteShellStarter } from "@cogno/core/workbench/hosts/remote-shell-starter.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { Logger } from "@cogno/platform/logger";
import { TerminalId } from "@cogno/shared/domain";
import { decodeSendTextEscapes } from "./send-text-escapes";

/** The line-editor action each of these terminal actions runs. */
const EDITOR_ACTIONS = [
  ["clear_line", "clearLine"],
  ["clear_line_to_end", "clearLineToEnd"],
  ["clear_line_to_start", "clearLineToStart"],
  ["delete_previous_word", "deletePreviousWord"],
  ["delete_next_word", "deleteNextWord"],
  ["go_to_next_word", "goToNextWord"],
  ["go_to_previous_word", "goToPreviousWord"],
  ["go_to_start_of_line", "goToStartOfLine"],
  ["go_to_end_of_line", "goToEndOfLine"],
  ["select_text_right", "selectTextRight"],
  ["select_text_left", "selectTextLeft"],
  ["select_word_right", "selectWordRight"],
  ["select_word_left", "selectWordLeft"],
  ["select_text_to_end_of_line", "selectTextToEndOfLine"],
  ["select_text_to_start_of_line", "selectTextToStartOfLine"],
  ["select_all", "selectAll"],
] as const satisfies ReadonlyArray<readonly [CoreActionName, ShellLineEditorActionContract]>;

type TargetContext = Parameters<ActionHandler>[0];

/**
 * Every terminal action, handled centrally (ARCHITECTURE.md 5) - the successor
 * of the per-session KeybindExecutor. An action runs on the terminal it names
 * (the context menu, HTTP) or else on the focused one - a `broadcast` keybinding
 * reaches every session instead, a `workspace` keybinding every terminal of the
 * workspace that is showing; with no target it reports unperformed so the
 * keybinding falls through. `copy`/`cut` only fire (and only
 * consume) when a `performable` trigger has a selection.
 */
@Injectable({ providedIn: "root" })
export class TerminalActionHandlers {
  constructor(
    actions: ActionHandlers,
    private readonly gridListService: GridListService,
    private readonly terminalSessionRegistry: TerminalSessionRegistry,
    private readonly remoteShells: RemoteShellStarter,
  ) {
    const grid = this.gridListService;
    actions.handle(
      "split_right",
      this.onPane((id) => this.split(id, "vertical", "r")),
    );
    actions.handle(
      "split_left",
      this.onPane((id) => this.split(id, "vertical", "l")),
    );
    actions.handle(
      "split_down",
      this.onPane((id) => this.split(id, "horizontal", "r")),
    );
    actions.handle(
      "split_up",
      this.onPane((id) => this.split(id, "horizontal", "l")),
    );
    actions.handle(
      "select_next_pane",
      this.onPane((id) => grid.focusAdjacentPane(id, 1)),
    );
    actions.handle(
      "select_previous_pane",
      this.onPane((id) => grid.focusAdjacentPane(id, -1)),
    );
    // Minimize is the same toggle as maximize (the pane restores itself).
    actions.handle(
      "maximize_pane",
      this.onPane((id) => grid.togglePaneMaximize(id)),
    );
    actions.handle(
      "minimize_pane",
      this.onPane((id) => grid.togglePaneMaximize(id)),
    );
    // A pane whose shell never started has no live session, yet it must close.
    actions.handle(
      "close_terminal",
      this.onTerminal((id) => grid.removePane(id)),
    );

    actions.handle(
      "paste",
      this.onSession((id) => void this.hostOf(id)?.paste()),
    );
    actions.handle(
      "clear_buffer",
      this.onSession((id) => this.hostOf(id)?.clearBuffer()),
    );
    for (const [actionName, editorAction] of EDITOR_ACTIONS) {
      actions.handle(
        actionName,
        this.onSession((id) => this.hostOf(id)?.runEditorAction(editorAction)),
      );
    }
    // An argument is split at its colons on the way here; the text has them back.
    actions.handle("send_text", (context) => {
      const text = decodeSendTextEscapes((context.args ?? []).join(":"));
      if (text === "") {
        return false;
      }
      return this.onRunningSession((id) => this.hostOf(id)?.writeRaw(text))(context);
    });
    actions.handle(
      "terminate_processes",
      this.onRunningSession((id) => {
        this.hostOf(id)
          ?.terminateForegroundJob()
          .catch((error) => Logger.error(`Could not terminate the processes of ${id}: ${error}`));
      }),
    );
    actions.handle(
      "copy",
      this.onSelection((id) => void this.hostOf(id)?.copy()),
    );
    actions.handle(
      "cut",
      this.onSelection((id) => this.hostOf(id)?.cut()),
    );
  }

  /**
   * Runs on the terminal the action names, else on the focused one - or, for a
   * `broadcast` keybinding, on every live session and for a `workspace` one on
   * every terminal of the workspace that is showing. Unperformed when no target
   * accepts it.
   */
  private onTerminal(
    run: (terminalId: TerminalId) => void,
    accepts: (terminalId: TerminalId, context: TargetContext) => boolean = () => true,
  ): ActionHandler {
    return (context) => {
      const targets = this.targetsOf(context).filter((id) => accepts(id, context));
      if (targets.length === 0) {
        return false;
      }
      for (const terminalId of targets) {
        run(terminalId);
      }
      return true;
    };
  }

  /** An action on a session: it has to be a live one. */
  private onSession(run: (terminalId: TerminalId) => void): ActionHandler {
    return this.onTerminal(run, (id) => this.terminalSessionRegistry.has(id));
  }

  /**
   * An action on the shell itself: it has to run. A restored pane has a session
   * but no shell until it is first shown.
   */
  private onRunningSession(run: (terminalId: TerminalId) => void): ActionHandler {
    return this.onTerminal(run, (id) => this.hostOf(id)?.runtime.status === "running");
  }

  /** The new pane's shell runs where the split one's does. */
  private split(id: TerminalId, direction: SplitDirection, side: "l" | "r"): void {
    if (this.gridListService.findHostByTerminalId(id) === undefined) {
      this.gridListService.split(id, direction, side);
    } else {
      void this.remoteShells.split(id, direction, side);
    }
  }

  /** A layout action: its pane has to be in the tab that is showing. */
  private onPane(run: (terminalId: TerminalId) => void): ActionHandler {
    return this.onTerminal(run, (id) => this.gridListService.isPaneInActiveTab(id));
  }

  /**
   * A performable clipboard keybinding only consumes the key when there is a
   * selection; otherwise it falls through to the terminal.
   */
  private onSelection(run: (terminalId: TerminalId) => void): ActionHandler {
    return this.onTerminal(
      run,
      (id, context) =>
        this.terminalSessionRegistry.has(id) &&
        (!context.trigger?.performable || this.hostOf(id)?.hasSelection === true),
    );
  }

  private targetsOf(context: TargetContext): TerminalId[] {
    if (context.terminalId) {
      return [context.terminalId];
    }
    if (context.trigger?.broadcast) {
      return this.terminalSessionRegistry.entries.map((entry) => entry.terminalId);
    }
    if (context.trigger?.workspace) {
      return this.gridListService.terminalIdsInActiveWorkspace();
    }
    const focusedTerminalId = this.gridListService.getFocusedTerminalId();
    return focusedTerminalId ? [focusedTerminalId] : [];
  }

  private hostOf(terminalId: TerminalId | undefined) {
    return this.terminalSessionRegistry.get(terminalId)?.host;
  }
}
