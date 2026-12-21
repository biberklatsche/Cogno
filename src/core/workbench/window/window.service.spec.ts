import { EMPTY, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type QuitHandler = (phase: "confirm" | "persist" | "save") => Promise<boolean>;

const { appWindowMock, quit } = vi.hoisted(() => {
  const quit: { handler?: QuitHandler } = {};
  return {
    quit,
    appWindowMock: {
      prepareQuit: vi.fn(),
      answerQuitRequests: vi.fn((handler: QuitHandler) => {
        quit.handler = handler;
        return EMPTY;
      }),
      isFocused: vi.fn().mockResolvedValue(true),
      isVisible: vi.fn().mockResolvedValue(true),
      isMaximized: vi.fn().mockResolvedValue(false),
      isMinimized: vi.fn().mockResolvedValue(false),
      setFocus: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      minimize: vi.fn().mockResolvedValue(undefined),
      reveal: vi.fn().mockResolvedValue(undefined),
      maximize: vi.fn().mockResolvedValue(undefined),
      unmaximize: vi.fn().mockResolvedValue(undefined),
      windowSize$: undefined as unknown,
      onCloseRequested$: undefined as unknown,
      onFocusChanged$: undefined as unknown,
      onDragDrop$: undefined as unknown,
    },
  };
});

vi.mock("@cogno/platform/logger", () => ({
  Logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { ActionFired, type ActionFiredEvent } from "@cogno/core/workbench/bus/action.models";
import type { AppBus } from "@cogno/core/workbench/bus/app-bus";
import type { TerminalBusyStateService } from "@cogno/core/workbench/terminal/terminal-busy-state.service";
import type { Background } from "@cogno/platform/background";
import { Logger } from "@cogno/platform/logger";
import { AppWindow } from "@cogno/platform/window";
import { WindowCore } from "@cogno/platform/window-core";
import {
  clear,
  getAppBus,
  getTerminalBusyStateService,
  getWindowService,
} from "../../../__test__/test-factory";
import type { WindowService } from "./window.service";

const windowCoreStub = {
  newWindow: vi.fn(() => Promise.resolve()),
} as unknown as WindowCore;

const hideWindow = vi.fn<() => Promise<boolean>>();

describe("WindowService", () => {
  let service: WindowService;
  let bus: AppBus;
  let terminalBusyStateService: TerminalBusyStateService;

  beforeEach(() => {
    appWindowMock.windowSize$ = new Subject<{ width: number; height: number }>();
    appWindowMock.onCloseRequested$ = new Subject<any>();
    appWindowMock.onFocusChanged$ = new Subject<boolean>();
    appWindowMock.onDragDrop$ = new Subject<any>();
    appWindowMock.prepareQuit.mockResolvedValue(true);
    bus = getAppBus();
    terminalBusyStateService = getTerminalBusyStateService();
    vi.spyOn(bus, "publish");
    hideWindow.mockResolvedValue(false);
    service = getWindowService(appWindowMock as unknown as AppWindow, windowCoreStub, {
      hideWindow,
    } as unknown as Background);
  });

  afterEach(() => {
    clear();
    vi.clearAllMocks();
  });

  function createActionEvent(
    actionName: "quit" | "new_window" | "close_window",
    args?: string[],
  ): ActionFiredEvent {
    return ActionFired.create(actionName, undefined, args);
  }

  /** This window's answer to a quit request of the coordinator. */
  function answerQuit(phase: "confirm" | "persist" | "save"): Promise<boolean> {
    if (!quit.handler) throw new Error("the service answers no quit requests");
    return quit.handler(phase);
  }

  /** Makes the session save wait until the returned function is called. */
  function holdPersistence(): { persist: ReturnType<typeof vi.spyOn>; finish: () => void } {
    let finish!: () => void;
    const persist = vi.spyOn(service as any, "persistSessionWithinBudget").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    return { persist, finish: () => finish() };
  }

  it("should be created and publish InitConfigCommand", () => {
    expect(service).toBeTruthy();
    expect(bus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ type: "InitConfigCommand" }),
    );
  });

  describe("ActionFired events", () => {
    it("quits through the coordinator", async () => {
      const event = createActionEvent("quit");
      bus.publish(event);

      await vi.waitFor(() => {
        expect(appWindowMock.prepareQuit).toHaveBeenCalled();
        expect(event.performed).toBe(true);
      });
    });

    it("shows a technical quit failure and leaves the action unperformed", async () => {
      appWindowMock.prepareQuit.mockRejectedValueOnce("A window did not respond");
      const event = createActionEvent("quit");
      bus.publish(event);
      await vi.waitFor(() => expect(event.performed).toBe(false));
      expect(bus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "Notification",
          payload: expect.objectContaining({
            header: "Could not quit Cogno",
            body: "A window did not respond",
          }),
        }),
      );
    });

    it("does not report a user cancellation as a technical failure", async () => {
      appWindowMock.prepareQuit.mockResolvedValueOnce(false);
      const event = createActionEvent("quit");
      bus.publish(event);
      await vi.waitFor(() => expect(event.performed).toBe(false));
      expect(bus.publish).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "Notification" }),
      );
    });

    it("should handle new_window action", async () => {
      const event = createActionEvent("new_window");
      bus.publish(event);

      await vi.waitFor(() => {
        expect(windowCoreStub.newWindow).toHaveBeenCalledWith();
        expect(event.performed).toBe(true);
      });
    });

    it("should handle close_window action", async () => {
      const event = createActionEvent("close_window");
      bus.publish(event);

      await vi.waitFor(() => {
        expect(terminalBusyStateService.confirmProceedIfNoBusyTerminals).toHaveBeenCalledWith(
          "close the application window",
        );
        expect(appWindowMock.close).toHaveBeenCalled();
        expect(event.performed).toBe(true);
      });
    });

    it("only saves when the window goes on hidden: nothing ends, nobody is asked", async () => {
      hideWindow.mockResolvedValue(true);
      const workspaceHost = (service as any).workspaceHost;
      const event = createActionEvent("close_window");
      bus.publish(event);

      await vi.waitFor(() => expect(event.performed).toBe(true));
      expect(workspaceHost.persistOpenWorkspaces).toHaveBeenCalled();
      expect(workspaceHost.recordAbortedCommands).not.toHaveBeenCalled();
      expect(terminalBusyStateService.confirmProceedIfNoBusyTerminals).not.toHaveBeenCalled();
      expect(appWindowMock.close).not.toHaveBeenCalled();
    });

    it("hides the window once when it is closed again meanwhile", async () => {
      let finish!: (hidden: boolean) => void;
      hideWindow.mockReturnValue(
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
      );
      const first = createActionEvent("close_window");
      const second = createActionEvent("close_window");
      bus.publish(first);
      bus.publish(second);
      expect(hideWindow).toHaveBeenCalledTimes(1);

      finish(true);
      await vi.waitFor(() => expect(second.performed).toBe(true));
      expect(first.performed).toBe(true);

      const later = createActionEvent("close_window");
      bus.publish(later);
      expect(hideWindow).toHaveBeenCalledTimes(2);
    });

    it("tells the user when the window cannot be hidden, and ends nothing", async () => {
      hideWindow.mockRejectedValueOnce(new Error("not hidden"));
      const event = createActionEvent("close_window");
      bus.publish(event);

      await vi.waitFor(() => expect(event.performed).toBe(false));
      expect(bus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "Notification",
          payload: expect.objectContaining({ header: "Could not close the window" }),
        }),
      );
      expect(appWindowMock.close).not.toHaveBeenCalled();
    });

    it("tells the user when the window cannot be closed, and can try again", async () => {
      appWindowMock.close.mockRejectedValueOnce(new Error("not allowed"));
      const event = createActionEvent("close_window");
      bus.publish(event);

      await vi.waitFor(() => expect(event.performed).toBe(false));
      expect(bus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "Notification",
          payload: expect.objectContaining({ header: "Could not close the window" }),
        }),
      );

      const retry = createActionEvent("close_window");
      bus.publish(retry);
      await vi.waitFor(() => expect(retry.performed).toBe(true));
    });

    it("should not close the window when busy terminals block the action", async () => {
      vi.mocked(terminalBusyStateService.confirmProceedIfNoBusyTerminals).mockResolvedValue(false);
      const event = createActionEvent("close_window");
      bus.publish(event);

      await vi.waitFor(() => {
        expect(terminalBusyStateService.confirmProceedIfNoBusyTerminals).toHaveBeenCalledWith(
          "close the application window",
        );
      });

      expect(appWindowMock.close).not.toHaveBeenCalled();
      expect(event.performed).not.toBe(true);
    });

    it("should report an error if new_window fails", async () => {
      vi.mocked(windowCoreStub.newWindow).mockRejectedValueOnce(new Error("Failed"));
      const event = createActionEvent("new_window");
      bus.publish(event);

      await vi.waitFor(() => {
        expect(event.performed).toBe(true);
      });

      expect(Logger.error).toHaveBeenCalled();
    });
  });

  describe("answering quit requests", () => {
    it("confirms after asking about busy terminals, and saves nothing yet", async () => {
      const { persist } = holdPersistence();
      await expect(answerQuit("confirm")).resolves.toBe(true);
      expect(terminalBusyStateService.confirmProceedIfNoBusyTerminals).toHaveBeenCalledWith(
        "quit the application",
      );
      expect(persist).not.toHaveBeenCalled();
    });

    it("answers no when the user keeps the busy terminals", async () => {
      vi.mocked(terminalBusyStateService.confirmProceedIfNoBusyTerminals).mockResolvedValue(false);
      await expect(answerQuit("confirm")).resolves.toBe(false);
    });

    it("brings a busy window forward before asking", async () => {
      vi.mocked(terminalBusyStateService.hasBusyTerminals).mockReturnValue(true);
      await expect(answerQuit("confirm")).resolves.toBe(true);
      expect(appWindowMock.reveal).toHaveBeenCalled();
    });

    it("still asks when the window cannot come forward", async () => {
      vi.mocked(terminalBusyStateService.hasBusyTerminals).mockReturnValue(true);
      appWindowMock.reveal.mockRejectedValueOnce(new Error("not allowed"));
      await expect(answerQuit("confirm")).resolves.toBe(true);
      expect(terminalBusyStateService.confirmProceedIfNoBusyTerminals).toHaveBeenCalled();
    });

    it("answers a save only once the local save finished", async () => {
      const { persist, finish } = holdPersistence();
      let answered = false;
      const answer = answerQuit("persist").then((accepted) => {
        answered = true;
        return accepted;
      });
      await vi.waitFor(() => expect(persist).toHaveBeenCalled());
      expect(answered).toBe(false);
      finish();
      await expect(answer).resolves.toBe(true);
    });

    it("saves without taking running commands for ended when the session may go on", async () => {
      const workspaceHost = (service as any).workspaceHost;
      await expect(answerQuit("save")).resolves.toBe(true);
      expect(workspaceHost.persistOpenWorkspaces).toHaveBeenCalled();
      expect(workspaceHost.recordAbortedCommands).not.toHaveBeenCalled();
    });

    it("lets a failed save through to the platform, which answers yes for it", async () => {
      vi.spyOn(service as any, "persistSessionWithinBudget").mockRejectedValueOnce(
        new Error("Save failed"),
      );
      await expect(answerQuit("persist")).rejects.toThrow("Save failed");
    });
  });

  describe("onCloseRequested$", () => {
    it("should publish close_window when window close is requested", async () => {
      (appWindowMock.onCloseRequested$ as Subject<any>).next({ preventDefault: vi.fn() });

      expect(bus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "ActionFired",
          payload: "close_window",
        }),
      );
      // The close it starts ends here, not in the next test.
      await vi.waitFor(() => expect(appWindowMock.close).toHaveBeenCalled());
    });

    it("should close the window when the native close request is received", async () => {
      const preventDefault = vi.fn();
      (appWindowMock.onCloseRequested$ as Subject<any>).next({ preventDefault });

      await vi.waitFor(() => {
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(terminalBusyStateService.confirmProceedIfNoBusyTerminals).toHaveBeenCalledWith(
          "close the application window",
        );
        expect(appWindowMock.close).toHaveBeenCalledTimes(1);
      });
    });
  });
});
