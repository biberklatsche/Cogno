import type { UpdaterState } from "@cogno/platform/updater";
import { describe, expect, it } from "vitest";
import { updateView } from "./updater-side.component";

function view(overrides: Partial<UpdaterState>) {
  return updateView({
    phase: "idle",
    currentVersion: "0.5.0",
    version: null,
    installable: true,
    ...overrides,
  });
}

describe("updateView", () => {
  it("offers the restart once the update is there", () => {
    const ready = view({ phase: "ready", version: "0.6.0" });
    expect(ready.title).toBe("Cogno 0.6.0 is ready");
    expect(ready.button).toEqual({ label: "Restart to update", does: "install" });
  });

  it("offers the download where Cogno cannot replace itself", () => {
    const manual = view({ phase: "available", version: "0.6.0", installable: false });
    expect(manual.button).toEqual({ label: "Download", does: "download" });
    expect(manual.detail).not.toContain("Running processes");
  });

  it("has nothing to press while it is busy", () => {
    expect(view({ phase: "checking" }).button).toBeUndefined();
    expect(view({ phase: "downloading", version: "0.6.0" }).button).toBeUndefined();
  });

  it("names the running version when there is no newer one", () => {
    expect(view({ phase: "upToDate" }).title).toBe("Cogno 0.5.0");
  });

  it("tells a failed check from a failed update", () => {
    expect(view({ phase: "failed" }).title).toBe("Could not check for updates");
    expect(view({ phase: "failed", version: "0.6.0" }).title).toBe("The update to 0.6.0 failed");
  });
});
