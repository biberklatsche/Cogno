#!/usr/bin/env node

// Releases the newest version tag on GitHub from your own machines. Set the tag
// and push it, then run on every platform:
//
//   pnpm release
//
// It builds and uploads the tag. The machine that finds every platform uploaded
// offers to publish. Run again, it goes on where it stopped.
//
// `pnpm release --prerelease` publishes the tag only to those who chose
// prereleases (`general.update_prereleases`). `pnpm release` then gives the same
// files to everyone, without a new build. A prerelease that turns out bad is
// followed by a new version, never by the same one built anew.
//
// A release for everyone also goes to winget, Homebrew and the AUR
// (package-managers.mjs).
//
// What counts is the tag on GitHub, never a local one. A tag on the wrong commit
// is deleted there and set anew: builds of the old one are not used.

import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  assertNotPublishedFromAnotherCommit,
  findMissingPlatforms,
  isNewer,
  loadReleaseSettings,
  readPublishedRelease,
  resolveCurrentPlatformName,
  resolveHeadCommit,
  resolveValidatedProjectVersion,
  runCommand,
  runCommandAndCollectOutput,
  validateVersionConsistency,
} from "./release-build.mjs";

/** What sets publishing in each feed apart. */
const publishing = {
  prerelease: {
    audience: "as a prerelease",
    options: ["--prerelease"],
  },
  release: {
    audience: "for everyone",
    options: [],
  },
};

try {
  await main();
} catch (error) {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}

async function main() {
  const feed = parseFeed();

  if (git("status", "--porcelain") !== "") {
    throw new Error("There are uncommitted changes. Commit or stash them first.");
  }

  const releaseSettings = loadReleaseSettings();
  const version = newestTaggedVersion();
  const published = await readPublishedRelease({ feed, releaseSettings });

  if (!isNewer(version, published?.version)) {
    throw new Error(
      `Nothing to release: ${published.version} is already published ${publishing[feed].audience}, and no tag on GitHub is newer. Is the new tag pushed?`,
    );
  }

  returnToCheckoutOnExit();
  checkOutTag(version);
  await assertNotPublishedFromAnotherCommit({
    commit: resolveHeadCommit(),
    releaseSettings,
    version,
  });
  await buildAndPublish({ feed, releaseSettings, releaseTag: `v${version}` });
}

function parseFeed() {
  const { prerelease } = parseArgs({
    options: { prerelease: { default: false, type: "boolean" } },
  }).values;

  return prerelease ? "prerelease" : "release";
}

/** Back to the branch, or the commit when none is checked out, also after Ctrl+C. */
function returnToCheckoutOnExit() {
  const startedFrom = git("branch", "--show-current") || resolveHeadCommit();

  process.once("exit", () => git("checkout", "--quiet", startedFrom));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => process.exit(1));
  }
}

function checkOutTag(version) {
  const tag = `v${version}`;

  // Forced: a local tag may still be the one deleted on GitHub.
  git("fetch", "--quiet", "--force", "origin", `refs/tags/${tag}:refs/tags/${tag}`);
  git("checkout", "--quiet", "--detach", tag);
  console.log(`\n${tag} is ${git("log", "-1", "--format=%h %s (%cr)")}`);

  // Checked before anything is published: the last step runs the tag's own script.
  if (!existsSync("scripts/package-managers.mjs")) {
    throw new Error(
      `${tag} is from before releases went to the package managers. Is the new tag pushed?`,
    );
  }

  validateVersionConsistency(version, resolveValidatedProjectVersion());
}

async function buildAndPublish(release) {
  const { audience, options } = publishing[release.feed];
  const command = ["pnpm release", ...options].join(" ");
  let missingPlatforms = await findMissingPlatforms(release);

  if (missingPlatforms.includes(resolveCurrentPlatformName())) {
    runCommand("pnpm", ["install", "--frozen-lockfile"]);
    runReleaseBuild(release);
    missingPlatforms = await findMissingPlatforms(release);
  } else {
    console.log("This platform is already built and uploaded.");
  }

  if (missingPlatforms.length > 0) {
    console.log(`\nStill missing: ${missingPlatforms.join(", ")}. Run there: ${command}`);
  } else if (await confirm(`\nAll platforms are uploaded. Publish ${release.releaseTag.slice(1)} ${audience} now?`)) {
    publish(release);
  } else {
    console.log(`Not published. To publish it later: ${command}`);
  }
}

function publish(release) {
  if (taggedCommit(release.releaseTag) !== resolveHeadCommit()) {
    throw new Error(
      `${release.releaseTag} was deleted or set anew on GitHub meanwhile. Nothing was published.`,
    );
  }

  runReleaseBuild(release, "--finalize", ...publishing[release.feed].options);

  if (release.feed === "release") {
    runCommand("node", ["scripts/package-managers.mjs", "--submit"]);
  }
}

/** In a process of its own: what is checked out now is the code of the tag. */
function runReleaseBuild({ releaseTag }, ...options) {
  runCommand("node", [
    "scripts/release-build.mjs",
    "--tag",
    releaseTag,
    ...options,
  ]);
}

function newestTaggedVersion() {
  const tags = git("ls-remote", "--tags", "--refs", "--sort=-version:refname", "origin");
  const newestTag = tags.match(/refs\/tags\/v(\d+\.\d+\.\d+)$/mu);

  if (newestTag === null) {
    throw new Error("There is no version tag on GitHub, like v0.6.0. Is the new tag pushed?");
  }

  return newestTag[1];
}

/** The commit the tag on GitHub stands for; an annotated tag names it with ^{}. */
function taggedCommit(tag) {
  const lines = git("ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split("\n");

  return lines.at(-1).split("\t")[0];
}

async function confirm(question) {
  if (!process.stdin.isTTY) {
    throw new Error("This needs an answer. Run it in a terminal.");
  }

  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  // The prompt takes Ctrl+C for itself.
  prompt.once("SIGINT", () => process.exit(1));

  try {
    return /^y(es)?$/iu.test((await prompt.question(`${question} [y/N] `)).trim());
  } finally {
    prompt.close();
  }
}

function git(...gitArguments) {
  return runCommandAndCollectOutput("git", gitArguments);
}
