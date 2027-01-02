import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { SelectionHandler } from "@cogno/core/terminal/handlers/selection.handler";
import type { MachineTerminal } from "@cogno/core/terminal/machine-terminal";
import { IPty } from "@cogno/core/terminal/pty";
import { ITerminalHandler } from "@cogno/core/terminal/terminal-handler";
import { bytesToBase64, ClipboardAccess } from "@cogno/platform/clipboard";
import { IDisposable } from "@cogno/shared/support";
import { Subscription } from "rxjs";
import { TerminalInputWriter } from "../editor/input-writer";
import { CommandLineBuffer } from "../model/command-line.buffer";
import { SessionModel } from "../model/session-model";

function base64ToText(base64: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
}

/** The OSC 52 answer that hands over nothing: refused, or nothing to read. */
const OSC52_EMPTY_REPLY = "\x1b]52;c;\x07";

/**
 * How long a program is taken to wait for the clipboard. A reply after it gave
 * up is not an answer any more: it arrives as keystrokes in whatever runs then.
 */
export const CLIPBOARD_ANSWER_WINDOW_MS = 10_000;

/**
 * Copy, paste and OSC 52 for one session. `paste()` and `copy()` are asked
 * for; what they do with the input line is decided here.
 *
 * A program reading the clipboard over OSC 52 is not the user pasting:
 * anything in the output can send the request - a `cat` of a prepared file,
 * an SSH host. With `clipboard.read = ask` the session states the request
 * and holds the answer back until `answerClipboardRead`. The question stays
 * open only while the program can still be waiting for it; after that it
 * expires and nothing is written.
 */
export class ClipboardHandler implements ITerminalHandler {
  private _terminal?: MachineTerminal;
  private osc52Disposable?: IDisposable;
  private pointerSelections?: Subscription;
  /** A read the user has been asked about and not answered yet. */
  private readAwaitingAnswer?: {
    readonly expiry: ReturnType<typeof setTimeout>;
    /** Whether a command ran when the program asked: once that changes, the program is gone. */
    readonly wasCommandRunning: boolean;
  };

  constructor(
    private readonly _clipboard: ClipboardAccess,
    private readonly model: SessionModel,
    private pty: IPty,
    private configService: ConfigService,
    private readonly selectionHandler: SelectionHandler,
    private readonly commandLineBuffer: CommandLineBuffer,
    private readonly inputWriter: TerminalInputWriter,
  ) {}

  dispose(): void {
    this.osc52Disposable?.dispose();
    this.osc52Disposable = undefined;
    this.pointerSelections?.unsubscribe();
    this.pointerSelections = undefined;
    this.closeReadQuestion();
  }

  /** Forgets the open question; true when its program can still be waiting for the answer. */
  private closeReadQuestion(): boolean {
    const question = this.readAwaitingAnswer;
    if (!question) return false;
    clearTimeout(question.expiry);
    this.readAwaitingAnswer = undefined;
    return question.wasCommandRunning === this.model.isCommandRunning;
  }

  /** The user's answer to `clipboardReadRequested`. Without an open request it does nothing. */
  async answerClipboardRead(allowed: boolean): Promise<void> {
    if (!this.closeReadQuestion()) return;
    if (allowed) {
      await this.replyWithClipboard();
    } else {
      this.pty.write(OSC52_EMPTY_REPLY);
    }
  }

  registerTerminal(terminal: MachineTerminal): IDisposable {
    this._terminal = terminal;
    this.commandLineBuffer.setTerminal(terminal);
    this.osc52Disposable = terminal.parser.registerOscHandler(52, (data) => {
      void this.handleOsc52(data);
      return true;
    });
    this.pointerSelections = this.selectionHandler.selectedByPointer$.subscribe(() => {
      void this.copyPointerSelection();
    });
    return this;
  }

  /** Copies the selection, if there is one. */
  async copy(): Promise<void> {
    if (!this.selectionHandler.hasSelection()) return;
    await this._clipboard.writeText(this.getSelectionText());
    if (this.configService.config.selection?.clear_on_copy) {
      this.selectionHandler.clearSelection();
    }
  }

  /**
   * `selection.copy_on_select`: what the pointer selected goes to the
   * clipboard. The selection stays, also with `selection.clear_on_copy`: it
   * was only just made.
   */
  private async copyPointerSelection(): Promise<void> {
    if (!this.configService.config.selection?.copy_on_select) return;
    const text = this.getSelectionText();
    if (text !== "") await this._clipboard.writeText(text);
  }

  private getSelectionText(): string {
    const raw = this.commandLineBuffer.sanitizeCopiedText(this.selectionHandler.getSelection());
    const trimTrailing = this.configService.config.clipboard?.trim_trailing_spaces ?? true;
    if (!trimTrailing) return raw;
    return raw
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n");
  }

  /** Pastes the clipboard: an image as its file path, text into the line or the composer. */
  async paste(): Promise<void> {
    if (!this._terminal) return;

    const filePath = await this._clipboard.readImageFromClipboard();
    if (filePath !== null) {
      // A real paste (bracketed) lets coding agents attach the image right away.
      this._terminal.paste(filePath.includes(" ") ? `"${filePath}"` : filePath);
      return;
    }

    let clipboardText: string;
    try {
      clipboardText = await this._clipboard.readText();
    } catch {
      return;
    }

    if (this.model.isCommandRunning) {
      this._terminal.paste(clipboardText);
      return;
    }
    if (this.replaceSelectedInput(clipboardText)) return;
    if (this.openComposerForMultilinePaste(clipboardText)) return;
    this._terminal.paste(clipboardText);
  }

  /**
   * Pasting multiline text at the prompt opens the composer seeded with the
   * current input plus the pasted text at the cursor: the user reviews and
   * edits it there instead of the shell receiving half-executed lines.
   */
  private openComposerForMultilinePaste(clipboardText: string): boolean {
    if (!/\r?\n/.test(clipboardText)) return false;
    const input = this.model.input;
    const cursor = Math.max(0, Math.min(this.model.editingCursorIndex, input.text.length));
    const pasted = clipboardText.replace(/\r\n/g, "\n");
    this.model.report({
      type: "composerRequested",
      seedText: input.text.slice(0, cursor) + pasted + input.text.slice(cursor),
      cursorIndex: cursor + pasted.length,
    });
    return true;
  }

  private async handleOsc52(data: string): Promise<void> {
    const semicolonIndex = data.indexOf(";");
    if (semicolonIndex === -1) return;
    const pd = data.slice(semicolonIndex + 1);

    if (pd === "?") {
      await this.handleOsc52Read();
    } else {
      await this.handleOsc52Write(pd);
    }
  }

  private async handleOsc52Read(): Promise<void> {
    const access = this.configService.config.clipboard?.read ?? "ask";
    if (access === "allow") {
      await this.replyWithClipboard();
      return;
    }
    // One question at a time: a request while one is open is refused, not queued.
    if (access === "deny" || this.readAwaitingAnswer) {
      this.pty.write(OSC52_EMPTY_REPLY);
      return;
    }
    this.readAwaitingAnswer = {
      wasCommandRunning: this.model.isCommandRunning,
      expiry: setTimeout(() => {
        this.closeReadQuestion();
        this.model.report({ type: "clipboardReadExpired" });
      }, CLIPBOARD_ANSWER_WINDOW_MS),
    };
    this.model.report({ type: "clipboardReadRequested" });
  }

  private async replyWithClipboard(): Promise<void> {
    try {
      const text = await this._clipboard.readText();
      this.pty.write(`\x1b]52;c;${bytesToBase64(new TextEncoder().encode(text))}\x07`);
    } catch {
      this.pty.write(OSC52_EMPTY_REPLY);
    }
  }

  private async handleOsc52Write(base64Data: string): Promise<void> {
    const allowed = (this.configService.config.clipboard?.write ?? "allow") === "allow";
    if (!allowed) return;
    try {
      await this._clipboard.writeText(base64ToText(base64Data));
    } catch {
      // Silently ignore malformed base64
    }
  }

  private replaceSelectedInput(replacementText: string): boolean {
    if (!this.selectionHandler.hasSelection()) return false;

    const selectionRange = this.commandLineBuffer.selectedInputRange(
      this.model.input.maxCursorIndex,
    );
    if (!selectionRange) return false;

    const deleteLength = selectionRange.endIndex - selectionRange.startIndex;
    if (deleteLength <= 0) return false;

    const input = this.model.input;
    const nextText =
      input.text.slice(0, selectionRange.startIndex) +
      replacementText +
      input.text.slice(selectionRange.endIndex);
    this.selectionHandler.clearSelection();
    this.inputWriter.replaceInput(nextText, selectionRange.startIndex + replacementText.length);
    return true;
  }
}
