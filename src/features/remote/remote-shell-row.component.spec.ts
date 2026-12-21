import type { RemoteShell } from "@cogno/core/api/remote-shells-port";
import type { TerminalStatus } from "@cogno/core/api/terminal-status-port";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemotePanelService } from "./remote-panel.service";
import { RemoteShellRowComponent } from "./remote-shell-row.component";

/** The component's own decisions, without its template. */
class TestableRemoteShellRow extends RemoteShellRowComponent {
  override shownWhere() {
    return super.shownWhere();
  }
  override canBring() {
    return super.canBring();
  }
  override bringTooltip() {
    return super.bringTooltip();
  }
  override show(): void {
    super.show();
  }
  override canEnd() {
    return super.canEnd();
  }
  override indicator() {
    return super.indicator();
  }
  override tooltip() {
    return super.tooltip();
  }
  override takeoverHint() {
    return super.takeoverHint();
  }
  override detail() {
    return super.detail();
  }
  override onAction(action: "copy" | "edit" | "delete"): void {
    super.onAction(action);
  }
}

describe("RemoteShellRowComponent", () => {
  let statuses: Map<string, TerminalStatus>;
  let panel: {
    statuses: () => ReadonlyMap<string, TerminalStatus>;
    end: ReturnType<typeof vi.fn>;
    endOpenedHere: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    showOpenedHere: ReturnType<typeof vi.fn>;
  };
  let component: TestableRemoteShellRow;

  function showing(...shells: RemoteShell[]): void {
    component.host = "office";
    component.shells = shells;
  }

  beforeEach(() => {
    statuses = new Map();
    panel = {
      statuses: () => statuses,
      end: vi.fn().mockResolvedValue(undefined),
      endOpenedHere: vi.fn().mockResolvedValue(undefined),
      show: vi.fn().mockResolvedValue(undefined),
      showOpenedHere: vi.fn().mockResolvedValue(undefined),
    };
    component = new TestableRemoteShellRow(panel as unknown as RemotePanelService);
  });

  it("says where a shell is shown, where that says something", () => {
    showing({ terminalId: "t1", shown: "thisWindow" });
    expect(component.shownWhere()).toBeUndefined();
    showing({ terminalId: "t1", shown: "otherWindow" });
    expect(component.shownWhere()).toBe("other window");
    showing({ terminalId: "t1", shown: "otherCogno", shownBy: "tablet" });
    expect(component.shownWhere()).toBe("on tablet");
    showing({ terminalId: "t1", shown: "otherCogno" });
    expect(component.shownWhere()).toBe("on another Cogno");
    // The usual: its own Cogno, or nothing.
    showing({ terminalId: "t1", shown: "itsCogno" });
    expect(component.shownWhere()).toBeUndefined();
    showing({ terminalId: "t1", shown: "nowhere" });
    expect(component.shownWhere()).toBeUndefined();
  });

  it("offers to bring here what this window does not show all of, and says from whom", () => {
    showing({ terminalId: "t1", shown: "thisWindow" });
    expect(component.canBring()).toBe(false);

    showing({ terminalId: "t1", shown: "thisWindow" }, { terminalId: "t2", shown: "itsCogno" });
    expect(component.canBring()).toBe(true);
    expect(component.bringTooltip()).toBe("Show it here");

    showing({ terminalId: "t1", shown: "otherCogno", shownBy: "tablet" });
    expect(component.bringTooltip()).toBe("Take it over from tablet");
  });

  it("says of a tab how many shells it has, and whom a click takes one from", () => {
    showing({ terminalId: "t1", shown: "itsCogno", directory: "~/dev/api" });
    expect(component.detail()).toBe("");
    expect(component.tooltip()).toBe("~/dev/api");
    expect(component.takeoverHint()).toBeUndefined();

    showing(
      { terminalId: "t1", shown: "thisWindow", directory: "~/dev/api" },
      { terminalId: "t2", shown: "otherCogno", shownBy: "tablet", directory: "~/dev/web" },
    );
    expect(component.detail()).toBe("2 shells");
    expect(component.shownWhere()).toBe("on tablet");
    expect(component.tooltip()).toBe("~/dev/api\n~/dev/web");
    expect(component.takeoverHint()).toBe("A click takes it over from tablet");
  });

  it("shows and ends what another machine opened here, also while it is shown there", () => {
    const shell: RemoteShell = { terminalId: "t1", shown: "itsCogno", shownBy: "laptop" };
    showing(shell);
    expect(component.canEnd()).toBe(false);

    component.host = undefined;
    expect(component.canEnd()).toBe(true);
    expect(component.shownWhere()).toBe("on laptop");
    component.show();
    component.onAction("delete");
    expect(panel.showOpenedHere).toHaveBeenCalledWith(shell);
    expect(panel.endOpenedHere).toHaveBeenCalledWith(shell);
    expect(panel.show).not.toHaveBeenCalled();
    expect(panel.end).not.toHaveBeenCalled();
  });

  it("shows what goes on in the shells; of several, what needs the user most", () => {
    showing({ terminalId: "t1", shown: "nowhere" }, { terminalId: "t2", shown: "nowhere" });
    expect(component.indicator()).toBeUndefined();

    statuses.set("t1", { indicator: { motif: "equalizer", mood: "busy" }, priority: 2 });
    expect(component.indicator()).toEqual({ motif: "equalizer", mood: "busy" });
    statuses.set("t2", { indicator: { motif: "face", mood: "calm" }, priority: 25 });
    expect(component.indicator()).toEqual({ motif: "face", mood: "calm" });
    statuses.set("t1", { indicator: { motif: "face", mood: "asking" }, priority: 75 });
    expect(component.indicator()).toEqual({ motif: "face", mood: "asking" });
  });

  it("ends the shell only when its deletion is confirmed", () => {
    const shell: RemoteShell = { terminalId: "t1", shown: "nowhere" };
    showing(shell);

    component.onAction("edit");
    expect(panel.end).not.toHaveBeenCalled();

    component.onAction("delete");
    expect(panel.end).toHaveBeenCalledWith("office", shell);
  });
});
