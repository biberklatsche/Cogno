import { afterEach, describe, expect, it, vi } from "vitest";
import { ThirdPartyLicensesDialogComponent } from "./third-party-licenses-dialog.component";

describe("ThirdPartyLicensesDialogComponent", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the licenses that were built into the app", async () => {
    const fetched = vi.fn().mockResolvedValue({ ok: true, text: async () => "MIT License" });
    vi.stubGlobal("fetch", fetched);
    const dialog = new ThirdPartyLicensesDialogComponent();

    await dialog.ngOnInit();

    expect(fetched).toHaveBeenCalledWith("assets/third-party-licenses.txt");
    expect(dialog.text()).toBe("MIT License");
  });

  it("says so when they cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    const missing = new ThirdPartyLicensesDialogComponent();
    await missing.ngOnInit();
    expect(missing.text()).toBe("The licenses could not be read.");

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const failed = new ThirdPartyLicensesDialogComponent();
    await failed.ngOnInit();
    expect(failed.text()).toBe("The licenses could not be read.");
  });
});
