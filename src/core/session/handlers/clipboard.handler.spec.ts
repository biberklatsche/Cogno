import type { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { posixInsertSanitizer } from "@cogno/core/session/shells/common/posix-insert-sanitizer";
import type {
  ShellLineEditorDefinitionContract,
  ShellSessionCapabilitiesContract,
} from "@cogno/core/session/shells/shell-definition";
import { SelectionHandler } from "@cogno/core/terminal/handlers/selection.handler";
import type { MachineTerminal } from "@cogno/core/terminal/machine-terminal";
import type { IPty } from "@cogno/core/terminal/pty";
import { ClipboardAccess } from "@cogno/platform/clipboard";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { withExpectedCursor } from "../../../__test__/mocks/expected-cursor.mock";
import { TerminalMockFactory } from "../../../__test__/mocks/terminal-mock.factory";
import { PromptMarkerRegistry } from "../decoration/prompt-marker.registry";
import { TerminalInputWriter } from "../editor/input-writer";
import { CommandLineBuffer } from "../model/command-line.buffer";
import type { SessionModel, TerminalInput } from "../model/session-model";
import { CLIPBOARD_ANSWER_WINDOW_MS, ClipboardHandler } from "./clipboard.handler";

function makeConfigService(
  overrides: {
    read?: "ask" | "allow" | "deny";
    write?: "allow" | "deny";
    trim_trailing_spaces?: boolean;
    clear_on_copy?: boolean;
    copy_on_select?: boolean;
  } = {},
): ConfigService {
  return {
    config: {
      clipboard: {
        read: overrides.read ?? "allow",
        write: overrides.write ?? "allow",
        trim_trailing_spaces: overrides.trim_trailing_spaces ?? true,
      },
      selection: {
        clear_on_copy: overrides.clear_on_copy ?? false,
        copy_on_select: overrides.copy_on_select ?? false,
      },
    },
  } as unknown as ConfigService;
}

/** The pointer selections of the selection handler made last. */
let selectedByPointer: Subject<void>;

function makeMockSelectionHandler(): SelectionHandler {
  selectedByPointer = new Subject<void>();
  return {
    selectedByPointer$: selectedByPointer,
    hasSelection: vi.fn().mockReturnValue(false),
    getSelection: vi.fn().mockReturnValue(""),
    getSelectionPosition: vi.fn().mockReturnValue(undefined),
    clearSelection: vi.fn(),
  } as unknown as SelectionHandler;
}

const clipboardStub = {
  writeText: vi.fn(async () => undefined),
  readText: vi.fn(async () => ""),
  readImageFromClipboard: vi.fn(async () => null),
} as unknown as ClipboardAccess;

describe("ClipboardHandler", () => {
  let handler: ClipboardHandler;
  let mockTerminal: MachineTerminal;
  let mockStateManager: {
    isCommandRunning: boolean;
    input: TerminalInput;
    sessionCapabilities: ShellSessionCapabilitiesContract | undefined;
    report: ReturnType<typeof vi.fn>;
  };
  let mockPty: Pick<IPty, "write" | "executeLineEditorAction">;
  let mockConfigService: ConfigService;
  let mockSelectionHandler: SelectionHandler;

  function createHandler(
    configService: ConfigService,
    lineEditor?: ShellLineEditorDefinitionContract,
  ): ClipboardHandler {
    const model = mockStateManager as unknown as SessionModel;
    return new ClipboardHandler(
      clipboardStub,
      model,
      mockPty as IPty,
      configService,
      mockSelectionHandler,
      new CommandLineBuffer(new PromptMarkerRegistry()),
      new TerminalInputWriter(mockPty as IPty, model, lineEditor),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStateManager = withExpectedCursor({
      isCommandRunning: false,
      input: { text: "hello world", cursorIndex: 5, maxCursorIndex: 11 },
      sessionCapabilities: undefined,
      report: vi.fn(),
    });
    mockPty = { write: vi.fn(), executeLineEditorAction: vi.fn() };
    mockConfigService = makeConfigService();
    mockSelectionHandler = makeMockSelectionHandler();
    handler = createHandler(mockConfigService);
    mockTerminal = TerminalMockFactory.createTerminal();
  });

  // ─── Paste ─────────────────────────────────────────────────────────────────

  describe("paste", () => {
    beforeEach(() => {
      vi.mocked(clipboardStub.readImageFromClipboard).mockResolvedValue(null);
      handler.registerTerminal(mockTerminal);
    });

    it("pastes text from clipboard", async () => {
      const pasteSpy = vi.spyOn(mockTerminal, "paste");
      vi.mocked(clipboardStub.readText).mockResolvedValue("pasted content");

      void handler.paste();

      await vi.waitFor(() => expect(pasteSpy).toHaveBeenCalledWith("pasted content"));
    });

    it("pastes the image file path instead of the text when the clipboard holds an image", async () => {
      const pasteSpy = vi.spyOn(mockTerminal, "paste");
      vi.mocked(clipboardStub.readImageFromClipboard).mockResolvedValueOnce(
        "/tmp/cogno_paste_abc.png",
      );

      void handler.paste();

      await vi.waitFor(() => expect(pasteSpy).toHaveBeenCalledWith("/tmp/cogno_paste_abc.png"));
      expect(clipboardStub.readText).not.toHaveBeenCalled();
    });

    it("opens the composer instead of pasting when multiline text is pasted at the prompt", async () => {
      const pasteSpy = vi.spyOn(mockTerminal, "paste");
      vi.mocked(clipboardStub.readText).mockResolvedValue("echo one\necho two");

      void handler.paste();

      // Input "hello world" with cursor 5: the pasted block lands at the cursor.
      await vi.waitFor(() =>
        expect(mockStateManager.report).toHaveBeenCalledWith({
          type: "composerRequested",
          seedText: "helloecho one\necho two world",
          cursorIndex: 5 + "echo one\necho two".length,
        }),
      );
      expect(pasteSpy).not.toHaveBeenCalled();
    });

    it("pastes multiline text where a move just sent will put the cursor", async () => {
      vi.mocked(clipboardStub.readText).mockResolvedValue("one\ntwo");
      // Cursor reported at 5; the editor moved it to 0 and the shell has not echoed yet.
      (mockStateManager as unknown as SessionModel).expectCursorAt(0);

      void handler.paste();

      await vi.waitFor(() =>
        expect(mockStateManager.report).toHaveBeenCalledWith({
          type: "composerRequested",
          seedText: "one\ntwohello world",
          cursorIndex: "one\ntwo".length,
        }),
      );
    });

    it("pastes multiline text directly while a command is running", async () => {
      (mockStateManager as { isCommandRunning: boolean }).isCommandRunning = true;
      const pasteSpy = vi.spyOn(mockTerminal, "paste");
      vi.mocked(clipboardStub.readText).mockResolvedValue("echo one\necho two");

      void handler.paste();

      await vi.waitFor(() => expect(pasteSpy).toHaveBeenCalledWith("echo one\necho two"));
    });

    it("replaces selected input range when pasting over selection", async () => {
      (mockTerminal as { cols: number }).cols = 80;
      (mockTerminal.buffer.active as { length: number }).length = 2;
      vi.mocked(mockTerminal.buffer.active.getLine).mockImplementation((i) =>
        i === 0 ? TerminalMockFactory.createLine("^^#1 COGNO: / $ ") : undefined,
      );
      vi.mocked(mockSelectionHandler.hasSelection).mockReturnValue(true);
      vi.mocked(mockTerminal.getSelectionPosition).mockReturnValue({
        start: { x: 0, y: 1 },
        end: { x: 5, y: 1 },
      });
      vi.mocked(clipboardStub.readText).mockResolvedValue("bye");

      void handler.paste();

      // Unified replace path: clear the whole line ("hello world", cursor 5),
      // write the recomposed text, then move the cursor after the pasted part.
      await vi.waitFor(() => {
        expect(mockPty.write).toHaveBeenNthCalledWith(1, "\x1b[C".repeat(6) + "\x08".repeat(11));
        expect(mockPty.write).toHaveBeenNthCalledWith(2, "bye world");
        expect(mockPty.write).toHaveBeenNthCalledWith(3, "\x1b[D".repeat(6));
      });
    });

    it("flattens continuations and bracket-pastes real newlines when pasting multiline text over a selection", async () => {
      // POSIX shells provide the insert sanitizer via their shell definition.
      handler.dispose();
      handler = createHandler(mockConfigService, { insertSanitizer: posixInsertSanitizer });
      handler.registerTerminal(mockTerminal);
      (mockTerminal as { cols: number }).cols = 80;
      (mockTerminal.buffer.active as { length: number }).length = 2;
      vi.mocked(mockTerminal.buffer.active.getLine).mockImplementation((i) =>
        i === 0 ? TerminalMockFactory.createLine("^^#1 COGNO: / $ ") : undefined,
      );
      vi.mocked(mockSelectionHandler.hasSelection).mockReturnValue(true);
      vi.mocked(mockTerminal.getSelectionPosition).mockReturnValue({
        start: { x: 0, y: 1 },
        end: { x: 5, y: 1 },
      });
      vi.mocked(clipboardStub.readText).mockResolvedValue("echo a \\\n  b\necho c");

      void handler.paste();

      // The backslash continuation is flattened; the remaining real newline is
      // wrapped in bracketed paste instead of being written raw (accept-line).
      // The recomposed text keeps the unselected input tail (" world").
      await vi.waitFor(() => {
        expect(mockPty.write).toHaveBeenNthCalledWith(
          2,
          "\x1b[200~echo a b\necho c world\x1b[201~",
        );
      });
    });

    it("uses native replaceCurrentInput when shell integration supports it", async () => {
      const lineEditor: ShellLineEditorDefinitionContract = {
        nativeActionsViaShellIntegration: ["replaceCurrentInput"],
      };
      // The static definition alone is not enough: the session must have
      // reported the action in the capability handshake.
      mockStateManager.sessionCapabilities = {
        nativeActions: ["replaceCurrentInput"],
        bracketedPaste: false,
      };
      handler = createHandler(mockConfigService, lineEditor);
      handler.registerTerminal(mockTerminal);

      (mockStateManager as { input: typeof mockStateManager.input }).input = {
        text: "aaa bbb ccc",
        cursorIndex: 11,
        maxCursorIndex: 11,
      };
      (mockTerminal as { cols: number }).cols = 80;
      (mockTerminal.buffer.active as { length: number }).length = 2;
      vi.mocked(mockTerminal.buffer.active.getLine).mockImplementation((i) =>
        i === 0 ? TerminalMockFactory.createLine("^^#1 COGNO: / $ ") : undefined,
      );
      vi.mocked(mockSelectionHandler.hasSelection).mockReturnValue(true);
      vi.mocked(mockTerminal.getSelectionPosition).mockReturnValue({
        start: { x: 4, y: 1 },
        end: { x: 7, y: 1 },
      });
      vi.mocked(clipboardStub.readText).mockResolvedValue("ccc");

      void handler.paste();

      await vi.waitFor(() =>
        expect(mockPty.executeLineEditorAction).toHaveBeenCalledWith("replaceCurrentInput", {
          text: "aaa ccc ccc",
          cursorIndex: 7,
        }),
      );
    });

    it("falls back to raw writes when the session has not reported replaceCurrentInput", async () => {
      const lineEditor: ShellLineEditorDefinitionContract = {
        nativeActionsViaShellIntegration: ["replaceCurrentInput"],
      };
      // No capability handshake for this session (sessionCapabilities stays
      // undefined) — the static definition must not enable the native path.
      handler = createHandler(mockConfigService, lineEditor);
      handler.registerTerminal(mockTerminal);

      (mockTerminal as { cols: number }).cols = 80;
      (mockTerminal.buffer.active as { length: number }).length = 2;
      vi.mocked(mockTerminal.buffer.active.getLine).mockImplementation((i) =>
        i === 0 ? TerminalMockFactory.createLine("^^#1 COGNO: / $ ") : undefined,
      );
      vi.mocked(mockSelectionHandler.hasSelection).mockReturnValue(true);
      vi.mocked(mockTerminal.getSelectionPosition).mockReturnValue({
        start: { x: 0, y: 1 },
        end: { x: 5, y: 1 },
      });
      vi.mocked(clipboardStub.readText).mockResolvedValue("bye");

      void handler.paste();

      await vi.waitFor(() => expect(mockPty.write).toHaveBeenCalledWith("bye world"));
      expect(mockPty.executeLineEditorAction).not.toHaveBeenCalled();
    });
  });

  // ─── Copy ──────────────────────────────────────────────────────────────────

  describe("copy", () => {
    beforeEach(() => {
      vi.mocked(mockSelectionHandler.hasSelection).mockReturnValue(true);
      vi.mocked(mockSelectionHandler.getSelection).mockReturnValue("selected text");
      handler.registerTerminal(mockTerminal);
    });

    it("writes selection to clipboard on Copy event", async () => {
      void handler.copy();

      await vi.waitFor(() => expect(clipboardStub.writeText).toHaveBeenCalledWith("selected text"));
    });

    it("trims trailing whitespace from each line when trim_trailing_spaces is true", async () => {
      vi.mocked(mockSelectionHandler.getSelection).mockReturnValue("line one   \nline two  \n  ");

      void handler.copy();

      await vi.waitFor(() =>
        expect(clipboardStub.writeText).toHaveBeenCalledWith("line one\nline two\n"),
      );
    });

    it("does not trim trailing whitespace when trim_trailing_spaces is false", async () => {
      handler = createHandler(makeConfigService({ trim_trailing_spaces: false }));
      handler.registerTerminal(mockTerminal);
      vi.mocked(mockSelectionHandler.getSelection).mockReturnValue("line one   \n");

      void handler.copy();

      await vi.waitFor(() => expect(clipboardStub.writeText).toHaveBeenCalledWith("line one   \n"));
    });

    it("clears selection after copy when clear_on_copy is true", async () => {
      handler = createHandler(makeConfigService({ clear_on_copy: true }));
      handler.registerTerminal(mockTerminal);

      void handler.copy();

      await vi.waitFor(() => expect(clipboardStub.writeText).toHaveBeenCalled());
      expect(mockSelectionHandler.clearSelection).toHaveBeenCalled();
    });
  });

  describe("copy on select", () => {
    function selectWithThePointer(config: ConfigService, text = "selected text"): void {
      handler.dispose();
      handler = createHandler(config);
      handler.registerTerminal(mockTerminal);
      vi.mocked(mockSelectionHandler.hasSelection).mockReturnValue(true);
      vi.mocked(mockSelectionHandler.getSelection).mockReturnValue(text);
      selectedByPointer.next();
    }

    it("copies what the pointer selected and leaves the selection, also with clear_on_copy", async () => {
      selectWithThePointer(makeConfigService({ copy_on_select: true, clear_on_copy: true }));

      await vi.waitFor(() => expect(clipboardStub.writeText).toHaveBeenCalledWith("selected text"));
      expect(mockSelectionHandler.clearSelection).not.toHaveBeenCalled();
    });

    it("leaves the clipboard alone when copy_on_select is off", async () => {
      selectWithThePointer(makeConfigService({ copy_on_select: false }));
      await Promise.resolve();

      expect(clipboardStub.writeText).not.toHaveBeenCalled();
    });

    it("does not replace the clipboard with nothing", async () => {
      selectWithThePointer(makeConfigService({ copy_on_select: true }), "   ");
      await Promise.resolve();

      expect(clipboardStub.writeText).not.toHaveBeenCalled();
    });

    it("copies no more once the session is gone", async () => {
      selectWithThePointer(makeConfigService({ copy_on_select: true }));
      await vi.waitFor(() => expect(clipboardStub.writeText).toHaveBeenCalledTimes(1));

      handler.dispose();
      selectedByPointer.next();
      await Promise.resolve();

      expect(clipboardStub.writeText).toHaveBeenCalledTimes(1);
    });
  });

  // ─── OSC 52 ────────────────────────────────────────────────────────────────

  describe("OSC 52", () => {
    let triggerOsc52: (data: string) => boolean;

    beforeEach(() => {
      vi.mocked(mockTerminal.parser.registerOscHandler).mockImplementation((code, oscHandler) => {
        if (code === 52) triggerOsc52 = oscHandler as (data: string) => boolean;
        return { dispose: vi.fn() };
      });
      handler.registerTerminal(mockTerminal);
    });

    it("registers handler for OSC 52", () => {
      expect(mockTerminal.parser.registerOscHandler).toHaveBeenCalledWith(52, expect.any(Function));
    });

    describe("write (Pd = base64 data)", () => {
      it("writes decoded text to clipboard", async () => {
        const base64 = btoa(String.fromCharCode(...new TextEncoder().encode("Hello OSC")));
        triggerOsc52(`c;${base64}`);

        await vi.waitFor(() => expect(clipboardStub.writeText).toHaveBeenCalledWith("Hello OSC"));
      });

      it("does nothing when clipboard.write is deny", async () => {
        handler = createHandler(makeConfigService({ write: "deny" }));
        vi.mocked(mockTerminal.parser.registerOscHandler).mockImplementation((code, oscHandler) => {
          if (code === 52) triggerOsc52 = oscHandler as (data: string) => boolean;
          return { dispose: vi.fn() };
        });
        handler.registerTerminal(mockTerminal);

        const base64 = btoa(String.fromCharCode(...new TextEncoder().encode("secret")));
        triggerOsc52(`c;${base64}`);

        await new Promise((r) => setTimeout(r, 10));
        expect(clipboardStub.writeText).not.toHaveBeenCalled();
      });
    });

    describe("read (Pd = ?)", () => {
      it("responds with base64-encoded clipboard contents", async () => {
        vi.mocked(clipboardStub.readText).mockResolvedValue("clipboard text");

        triggerOsc52("c;?");

        await vi.waitFor(() => {
          const written = vi.mocked(mockPty.write).mock.calls[0]?.[0] as string;
          expect(written).toMatch(/^\x1b\]52;c;.+\x07$/);
          const base64 = written.slice(7, -1); // strip \x1b]52;c; and \x07
          const decoded = new TextDecoder().decode(
            Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
          );
          expect(decoded).toBe("clipboard text");
        });
      });

      it("responds with empty payload when clipboard.read is deny", async () => {
        handler = createHandler(makeConfigService({ read: "deny" }));
        vi.mocked(mockTerminal.parser.registerOscHandler).mockImplementation((code, oscHandler) => {
          if (code === 52) triggerOsc52 = oscHandler as (data: string) => boolean;
          return { dispose: vi.fn() };
        });
        handler.registerTerminal(mockTerminal);

        triggerOsc52("c;?");

        await vi.waitFor(() => expect(mockPty.write).toHaveBeenCalledWith("\x1b]52;c;\x07"));
        expect(clipboardStub.readText).not.toHaveBeenCalled();
      });

      describe("when clipboard.read is ask", () => {
        beforeEach(() => {
          handler = createHandler(makeConfigService({ read: "ask" }));
          vi.mocked(mockTerminal.parser.registerOscHandler).mockImplementation(
            (code, oscHandler) => {
              if (code === 52) triggerOsc52 = oscHandler as (data: string) => boolean;
              return { dispose: vi.fn() };
            },
          );
          handler.registerTerminal(mockTerminal);
          vi.mocked(clipboardStub.readText).mockResolvedValue("secret");
        });

        it("states the request and reads nothing until it is answered", async () => {
          triggerOsc52("c;?");
          await new Promise((r) => setTimeout(r, 10));

          expect(mockStateManager.report).toHaveBeenCalledWith({ type: "clipboardReadRequested" });
          expect(clipboardStub.readText).not.toHaveBeenCalled();
          expect(mockPty.write).not.toHaveBeenCalled();
        });

        it("hands over the clipboard once the user allows it", async () => {
          triggerOsc52("c;?");
          await handler.answerClipboardRead(true);

          expect(mockPty.write).toHaveBeenCalledWith(`\x1b]52;c;${btoa("secret")}\x07`);
        });

        it("answers with an empty payload when the user refuses", async () => {
          triggerOsc52("c;?");
          await handler.answerClipboardRead(false);

          expect(mockPty.write).toHaveBeenCalledWith("\x1b]52;c;\x07");
          expect(clipboardStub.readText).not.toHaveBeenCalled();
        });

        it("refuses a second request while the first is unanswered", async () => {
          triggerOsc52("c;?");
          triggerOsc52("c;?");
          await vi.waitFor(() => expect(mockPty.write).toHaveBeenCalledWith("\x1b]52;c;\x07"));

          expect(mockStateManager.report).toHaveBeenCalledTimes(1);
        });

        it("lets the question expire: a late answer writes nothing", async () => {
          vi.useFakeTimers();
          try {
            triggerOsc52("c;?");
            vi.advanceTimersByTime(CLIPBOARD_ANSWER_WINDOW_MS);

            expect(mockStateManager.report).toHaveBeenLastCalledWith({
              type: "clipboardReadExpired",
            });
            await handler.answerClipboardRead(true);
            expect(clipboardStub.readText).not.toHaveBeenCalled();
            expect(mockPty.write).not.toHaveBeenCalled();
          } finally {
            vi.useRealTimers();
          }
        });

        it("writes nothing once the command that asked has ended", async () => {
          mockStateManager.isCommandRunning = true;
          triggerOsc52("c;?");
          mockStateManager.isCommandRunning = false;

          await handler.answerClipboardRead(true);

          expect(clipboardStub.readText).not.toHaveBeenCalled();
          expect(mockPty.write).not.toHaveBeenCalled();
        });

        it("ignores an answer nobody asked for", async () => {
          await handler.answerClipboardRead(true);

          expect(clipboardStub.readText).not.toHaveBeenCalled();
          expect(mockPty.write).not.toHaveBeenCalled();
        });
      });
    });
  });

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  describe("lifecycle", () => {
    it("stops handling events after dispose", () => {
      handler.registerTerminal(mockTerminal);
      handler.dispose();

      const pasteSpy = vi.spyOn(mockTerminal, "paste");
      void handler.paste();

      expect(pasteSpy).not.toHaveBeenCalled();
    });
  });
});
