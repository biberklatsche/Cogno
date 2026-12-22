import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitUiActions } from "./git-ui-actions.service";

describe("GitUiActions", () => {
  const rewriter = { read: vi.fn(), reword: vi.fn() };
  const view = { selection: vi.fn(), revealCommit: vi.fn() };
  const confirm = vi.fn();
  let actions: GitUiActions;

  beforeEach(() => {
    vi.clearAllMocks();
    const unused = {} as never;
    actions = new GitUiActions(
      unused,
      { here: () => ({ rewriter, isShown: () => true }) } as never,
      view as never,
      { confirm } as never,
      unused,
      unused,
      unused,
      unused,
      unused,
    );
  });

  describe("reword", () => {
    const free = {
      kind: "amend",
      head: "a1",
      losesExtras: false,
      pushed: false,
      keptElsewhere: false,
    };

    beforeEach(() => {
      rewriter.reword.mockResolvedValue("new1");
      view.selection.mockReturnValue({ kind: "commit", sha: "a1" });
    });

    it("does not ask when it costs nothing, and selects the commit under its new sha", async () => {
      rewriter.read.mockResolvedValue(free);

      expect(await actions.reword("a1", "Better", "Why")).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(rewriter.reword).toHaveBeenCalledWith(free, "Better", "Why");
      expect(view.revealCommit).toHaveBeenCalledWith("new1");
    });

    it.each([
      [{ pushed: true }, "force push"],
      [{ keptElsewhere: true }, "Other branches or tags"],
      [{ losesExtras: true }, "loses its signature"],
    ])("asks first with %o, and writes nothing unless confirmed", async (cost, said) => {
      rewriter.read.mockResolvedValue({ ...free, ...cost });

      confirm.mockResolvedValue(false);
      expect(await actions.reword("a1", "Better", "")).toBe(false);
      expect(confirm.mock.lastCall?.[0]).toContain(said);
      expect(rewriter.reword).not.toHaveBeenCalled();

      confirm.mockResolvedValue(true);
      expect(await actions.reword("a1", "Better", "")).toBe(true);
      expect(rewriter.reword).toHaveBeenCalledTimes(1);
    });

    it("leaves the selection alone when another commit is selected by then", async () => {
      rewriter.read.mockResolvedValue(free);
      view.selection.mockReturnValue({ kind: "commit", sha: "b2" });

      expect(await actions.reword("a1", "Better", "")).toBe(true);
      expect(view.revealCommit).not.toHaveBeenCalled();
    });
  });
});
