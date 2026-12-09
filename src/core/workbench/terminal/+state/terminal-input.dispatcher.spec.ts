import type { ShellProfile } from "@cogno/core/infrastructure/config/models/shell-config";
import type { SessionHost } from "@cogno/core/session/host/session-host";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import type { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { EMPTY } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDestroyRef } from "../../../../__test__/destroy-ref";
import { TerminalInputDispatcher } from "./terminal-input.dispatcher";
import { TerminalSessionRegistry } from "./terminal-session.registry";

function hostStub() {
  return {
    facts$: EMPTY,
    runtime$: EMPTY,
    focus: vi.fn(),
    blur: vi.fn(),
    setVisible: vi.fn(),
    clearBuffer: vi.fn(),
    writeRaw: vi.fn(),
    paste: vi.fn(async () => undefined),
    copy: vi.fn(async () => undefined),
    cut: vi.fn(),
    runEditorAction: vi.fn(),
    search: vi.fn(),
    reveal: vi.fn(),
  };
}

describe("TerminalInputDispatcher", () => {
  let bus: AppBus;
  let registry: TerminalSessionRegistry;
  let host1: ReturnType<typeof hostStub>;
  let host2: ReturnType<typeof hostStub>;
  let panelHoldsKeyboard: boolean;

  beforeEach(() => {
    bus = new AppBus();
    registry = new TerminalSessionRegistry();
    host1 = hostStub();
    host2 = hostStub();
    registry.register("t1", {} as ShellProfile, host1 as unknown as SessionHost);
    registry.register("t2", {} as ShellProfile, host2 as unknown as SessionHost);
    panelHoldsKeyboard = false;
    new TerminalInputDispatcher(
      bus,
      registry,
      { keepsKeyboardInPanel: () => panelHoldsKeyboard } as unknown as SideMenuService,
      getDestroyRef(),
    );
  });

  it("leaves the keyboard with a side panel that keeps it for the terminal it shows", () => {
    panelHoldsKeyboard = true;

    bus.publish({ type: "FocusTerminal", payload: "t1" });

    expect(host1.focus).not.toHaveBeenCalled();
    expect(host2.blur).not.toHaveBeenCalled();
  });

  it("focuses the addressed session and blurs the rest", () => {
    bus.publish({ type: "FocusTerminal", payload: "t1" });

    expect(host1.focus).toHaveBeenCalledTimes(1);
    expect(host2.blur).toHaveBeenCalledTimes(1);
    expect(host1.blur).not.toHaveBeenCalled();
  });

  it("blurs only the addressed session on BlurTerminal", () => {
    bus.publish({ type: "BlurTerminal", payload: "t1" });

    expect(host1.blur).toHaveBeenCalledTimes(1);
    expect(host2.blur).not.toHaveBeenCalled();
  });

  it("fans VisibleTerminalsChanged out to every session", () => {
    bus.publish({
      type: "VisibleTerminalsChanged",
      payload: { terminalIds: ["t1"] },
    });

    expect(host1.setVisible).toHaveBeenCalledExactlyOnceWith(true);
    expect(host2.setVisible).toHaveBeenCalledExactlyOnceWith(false);
  });
});
