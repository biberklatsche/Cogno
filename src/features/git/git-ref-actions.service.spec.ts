import { expect, it, vi } from "vitest";
import { GitRefActions } from "./git-ref-actions.service";

const createBranch = vi.fn();
const prompt = vi.fn();
const unused = {} as never;
const refs = new GitRefActions(
  unused,
  { here: () => ({ createBranch }) } as never,
  unused,
  { prompt } as never,
  unused,
);

it("creates the branch named in the dialog at HEAD, and none when it is dismissed", async () => {
  prompt.mockResolvedValue(undefined);
  await refs.newBranch("fix");
  expect(prompt.mock.lastCall?.[1].fields[0].value).toBe("fix");
  expect(createBranch).not.toHaveBeenCalled();

  prompt.mockResolvedValue({ values: { name: " fix-2 " } });
  await refs.newBranch("fix");
  expect(createBranch).toHaveBeenCalledWith("fix-2", "HEAD");
});
