#!/usr/bin/env node

// Releases the newest version tag on GitHub from your own machines. Set the tag
// and push it, then run on every platform:
//
//   pnpm release
//
// It builds and uploads the tag. The machine that finds every platform uploaded
// offers to publish. Run again, it goes on where it stopped.
//
// `pnpm release --channel dev` does the same for the dev channel, to try a tag
// before everyone gets it. Each channel is built for itself: the app carries the
// channel it looks for updates in.
//
// What counts is the tag on GitHub, never a local one. A tag on the wrong commit
// is deleted there and set anew: builds of the old one are not used.

import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  findMissingPlatforms,
  loadReleaseSettings,
  readPublishedVersion,
  resolveCurrentPlatformName,
  resolveHeadCommit,
  resolveValidatedProjectVersion,
  runCommand,
  runCommandAndCollectOutput,
  validateChannel,
  validateVersionConsistency,
} from "./release-build.mjs";

try {
  await main();
} catch (error) {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}

async function main() {
  const releaseChannel = parseChannel();

  if (git("status", "--porcelain") !== "") {
    throw new Error("There are uncommitted changes. Commit or stash them first.");
  }

  const releaseSettings = loadReleaseSettings({ releaseChannel });
  const version = newestTaggedVersion();
  const publishedVersion = await readPublishedVersion({ releaseChannel, releaseSettings });

  if (!isNewer(version, publishedVersion)) {
    throw new Error(
      `Nothing to release: ${publishedVersion} is published in "${releaseChannel}", and no tag on GitHub is newer. Is the new tag pushed?`,
    );
  }

  returnToCheckoutOnExit();
  checkOutTag(version);
  await buildAndPublish({ releaseChannel, releaseSettings, releaseTag: `v${version}` });
}

function parseChannel() {
  const { channel } = parseArgs({
    options: { channel: { default: "release", type: "string" } },
  }).values;

  validateChannel(channel);

  return channel;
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

  if (!existsSync("scripts/release.mjs")) {
    throw new Error(`${tag} is from before \`pnpm release\`. Is the new tag pushed?`);
  }

  validateVersionConsistency(version, resolveValidatedProjectVersion());
}

async function buildAndPublish(release) {
  const command = `pnpm release --channel ${release.releaseChannel}`;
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
  } else if (await confirm(`\nAll platforms are uploaded. Publish ${release.releaseTag.slice(1)} in "${release.releaseChannel}" now?`)) {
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

  runReleaseBuild(release, "--finalize");
}

/** In a process of its own: what is checked out now is the code of the tag. */
function runReleaseBuild({ releaseChannel, releaseTag }, ...options) {
  runCommand("node", [
    "scripts/release-build.mjs",
    "--channel",
    releaseChannel,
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

function isNewer(version, other) {
  return other === undefined || version.localeCompare(other, "en", { numeric: true }) > 0;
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
