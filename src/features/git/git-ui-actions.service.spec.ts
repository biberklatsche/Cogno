import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitUiActions } from "./git-ui-actions.service";

describe("GitUiActions", () => {
  const view = { select: vi.fn() };
  let canAmend: boolean;
  let amending: boolean;
  let actions: GitUiActions;

  beforeEach(() => {
    vi.clearAllMocks();
    canAmend = true;
    amending = false;
    const draft = {
      amending: () => amending,
      setAmending: async () => {
        amending = canAmend;
      },
    };
    const unused = {} as never;
    actions = new GitUiActions(
      unused,
      unused,
      view as never,
      unused,
      unused,
      unused,
      unused,
      unused,
      draft as never,
    );
  });

  it("goes to the commit form to amend the last commit", async () => {
    await actions.amendLastCommit();

    expect(view.select).toHaveBeenCalledWith({ kind: "wip" });
  });

  it("stays with the commit when it cannot be amended", async () => {
    canAmend = false;
    await actions.amendLastCommit();

    expect(view.select).not.toHaveBeenCalled();
  });
});
