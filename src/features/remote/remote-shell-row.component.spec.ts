import type { RemoteShell } from "@cogno/core/api/remote-shells-port";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemotePanelService } from "./remote-panel.service";
import { RemoteShellRowComponent } from "./remote-shell-row.component";

/** The component's own decisions, without its template. */
class TestableRemoteShellRow extends RemoteShellRowComponent {
  override shownWhere() {
    return super.shownWhere();
  }
  override onAction(action: "copy" | "edit" | "delete"): void {
    super.onAction(action);
  }
}

describe("RemoteShellRowComponent", () => {
  let panel: { end: ReturnType<typeof vi.fn> };
  let component: TestableRemoteShellRow;

  function showing(shell: RemoteShell): void {
    component.host = "office";
    component.shell = shell;
  }

  beforeEach(() => {
    panel = { end: vi.fn().mockResolvedValue(undefined) };
    component = new TestableRemoteShellRow(panel as unknown as RemotePanelService);
  });

  it("says where the shell is shown, and nothing for one nothing shows", () => {
    showing({ terminalId: "t1", shown: "thisWindow" });
    expect(component.shownWhere()).toBe("This window");
    showing({ terminalId: "t1", shown: "otherWindow" });
    expect(component.shownWhere()).toBe("Other window");
    showing({ terminalId: "t1", shown: "otherCogno", shownBy: "laptop" });
    expect(component.shownWhere()).toBe("On laptop");
    showing({ terminalId: "t1", shown: "otherCogno" });
    expect(component.shownWhere()).toBe("On another Cogno");
    showing({ terminalId: "t1", shown: "nowhere" });
    expect(component.shownWhere()).toBeUndefined();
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
