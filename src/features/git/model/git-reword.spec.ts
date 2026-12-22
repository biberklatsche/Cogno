import { describe, expect, it } from "vitest";
import {
  buildRewordImport,
  importDateFormat,
  isInHistory,
  isSigned,
  parseRawCommits,
} from "./git-reword";

const entry = (sha: string, text: string) =>
  `${sha} commit ${new TextEncoder().encode(text).length}\n${text}\n`;
const commitText = (parents: string[], message: string, extra = "") =>
  [
    "tree 7ee",
    ...parents.map((parent) => `parent ${parent}`),
    "author Jö <j@example.com> 100 +0100",
    "committer Git Hub <g@example.com> 200 +0000",
    `${extra}\n${message}`,
  ].join("\n");

describe("isInHistory", () => {
  const commits = [
    { sha: "side", parents: ["base"] },
    { sha: "head", parents: ["mid", "merged"] },
    { sha: "merged", parents: ["base"] },
    { sha: "mid", parents: ["base"] },
    { sha: "base", parents: ["older"] },
  ];

  it("knows HEAD and what it builds on, through merges too, from other branches", () => {
    for (const sha of ["head", "mid", "merged", "base"]) {
      expect(isInHistory(commits, "head", sha)).toBe(true);
    }
    expect(isInHistory(commits, "head", "side")).toBe(false);
    expect(isInHistory(commits, null, "head")).toBe(false);
  });
});

describe("parseRawCommits", () => {
  it("reads commits whose text is longer in bytes than in characters", () => {
    const output =
      entry("a1", commitText([], "Größe\n\nbödy\n")) +
      entry("b2", commitText(["a1", "c3"], "Merge\n", "gpgsig -----BEGIN\n more\n"));

    const commits = parseRawCommits(output);

    expect(
      commits?.map(({ sha, parents, message, hasExtras }) => [sha, parents, message, hasExtras]),
    ).toEqual([
      ["a1", [], "Größe\n\nbödy\n", false],
      ["b2", ["a1", "c3"], "Merge\n", true],
    ]);
    expect(commits?.[0]?.author).toBe("Jö <j@example.com> 100 +0100");
  });

  it("refuses text that was not UTF-8", () => {
    // One byte git counted, read as the three of the replacement character.
    expect(parseRawCommits(`a1 commit 60\n${commitText([], "Gr\uFFFDe\n")}\n`)).toBeNull();
    // A character cut short, by chance as long in bytes as the replacement character.
    expect(parseRawCommits(entry("a1", commitText([], "Gr\uFFFDe\n")))).toBeNull();
    expect(parseRawCommits(entry("a1", commitText([], "x\n", "encoding ISO-8859-1\n")))).toBeNull();
  });
});

it("tells what a commit loses: the signature of a merged tag too, its own only when signed", () => {
  const merge = commitText(["a1", "c3"], "Merge\n", "mergetag object c3\n type commit\n");

  expect(parseRawCommits(entry("b2", merge))?.[0]?.hasExtras).toBe(true);
  expect(isSigned(merge)).toBe(false);
  expect(isSigned(commitText([], "x\n", "gpgsig -----BEGIN\n more\n"))).toBe(true);
  expect(isSigned(commitText([], "x\n\ngpgsig in the text\n"))).toBe(false);
});

describe("buildRewordImport", () => {
  it("gives the first commit the message and puts the others on the new versions", () => {
    const commits = parseRawCommits(
      entry("a1", commitText(["00"], "Old\n")) + entry("b2", commitText(["a1", "c3"], "Next\n")),
    );

    const input = buildRewordImport(commits ?? [], "Größe");

    expect(input).toContain('data 8\nGröße\n\nfrom 00\nM 040000 7ee ""\n');
    expect(input).toContain("data 5\nNext\n\nfrom :1\nmerge c3\n");
    expect(input).toMatch(/get-mark :1\nget-mark :2\ndone\n$/);
  });
});

it("asks for the format older git does not know only where a time zone needs it", () => {
  const formatFor = (zone: string) => {
    const commits = parseRawCommits(entry("a1", commitText([], "x\n").replace("+0100", zone)));
    return importDateFormat(commits ?? []);
  };

  expect(["+0100", "-0930", "+1400"].map(formatFor)).toEqual(["raw", "raw", "raw"]);
  expect(["+051800", "-7530"].map(formatFor)).toEqual(["raw-permissive", "raw-permissive"]);
});
