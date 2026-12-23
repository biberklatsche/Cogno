import { expect, it, vi } from "vitest";
import { GitDialogs } from "./git-dialogs.service";

it("acts only on a yes, not when the question is dismissed", async () => {
  let answer: boolean | undefined;
  const dialogs = new GitDialogs({ open: () => ({ result: Promise.resolve(answer) }) } as never);
  const action = vi.fn();

  for (answer of [undefined, false]) await dialogs.confirmThen("Delete it?", "Delete", action);
  expect(action).not.toHaveBeenCalled();

  answer = true;
  await dialogs.confirmThen("Delete it?", "Delete", action);
  expect(action).toHaveBeenCalledTimes(1);
});
