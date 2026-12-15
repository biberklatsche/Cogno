import { describe, expect, it } from "vitest";
import { runGit } from "./git-run";

describe("runGit", () => {
  const session = {
    contextRevision: 1,
    run: () =>
      Promise.resolve({
        status: "ran",
        result: { stdout: "a\nb", stderr: "", exitCode: 0, truncated: true },
      } as const),
  };

  it("takes a cut output for a failure, never for the whole", async () => {
    const result = await runGit(session, ["status"], 1_000);

    expect(result).toMatchObject({ stdout: "", exitCode: 1, truncated: true });
    expect(result?.stderr).not.toBe("");
  });

  it("hands out what was asked for when the caller named the limit", async () => {
    const result = await runGit(session, ["cat-file"], 1_000, { maxOutputBytes: 3 });

    expect(result).toMatchObject({ stdout: "a\nb", exitCode: 0, truncated: true });
  });
});
