#!/usr/bin/env node

// Writes what winget and Homebrew need to install the newest release:
//
//   pnpm release:packages            only writes the files
//   pnpm release:packages --submit   also hands them in
//
// `pnpm release` hands them in after a release for everyone. What is already
// there is left alone, so after a failure the command can simply run again.
// winget takes a pull request, which Microsoft checks and merges.
//
// It asks dl.cogno.rocks like the website does, so it never sees a prerelease,
// and it takes each checksum from the file users get.
//
// Handing in needs `gh`, signed in.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const downloadBaseUrl = "https://dl.cogno.rocks/download";
const outputDirectoryPath = join("release-artifacts", "packages");
const homepage = "https://cogno.rocks";
const repositoryUrl = "https://github.com/biberklatsche/Cogno";
const homebrewTap = "biberklatsche/homebrew-cogno";
const wingetRepository = "microsoft/winget-pkgs";
const summary = "Terminal for you and your coding agents";

const wingetManifestVersion = "1.10.0";
const wingetIdentifier = "Cogno.Cogno";

try {
  await main();
} catch (error) {
  console.error(`\nPackage managers: ${error.message}`);
  process.exitCode = 1;
}

async function main() {
  const { submit } = parseArgs({
    options: { submit: { default: false, type: "boolean" } },
  }).values;
  const { packages, version } = await createPackages();

  rmSync(outputDirectoryPath, { force: true, recursive: true });
  for (const [name, files] of Object.entries(packages)) {
    writeFiles(join(outputDirectoryPath, name), files);
  }
  console.log(`\nFiles for the package managers, version ${version}: ${resolve(outputDirectoryPath)}`);

  if (submit) {
    handIn({ packages, version });
  }
}

/** The files of each package manager, by their path in its repository. */
async function createPackages() {
  const [dmg, nsis] = await Promise.all([
    readNewestPackage("macos/dmg"),
    readNewestPackage("windows/nsis"),
  ]);
  const { version } = dmg;

  if (nsis.version !== version) {
    throw new Error(`the downloads are of different versions: ${version}, ${nsis.version}.`);
  }

  const packages = {
    homebrew: { "Casks/cogno.rb": createHomebrewCask({ dmg, version }) },
    winget: createWingetManifests({ nsis, version }),
  };

  return { packages, version };
}

function writeFiles(directoryPath, files) {
  for (const [path, content] of Object.entries(files)) {
    const filePath = join(directoryPath, path);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
}

/** One that fails does not keep the other from getting the version. */
function handIn({ packages, version }) {
  const steps = {
    Homebrew: () => submitToHomebrew({ files: packages.homebrew, version }),
    winget: () => submitToWinget({ files: packages.winget, version }),
  };
  const failed = [];

  for (const [name, submitTo] of Object.entries(steps)) {
    try {
      console.log(`${name}: ${submitTo()}`);
    } catch (error) {
      failed.push(name);
      console.error(`${name}: ${error.message}`);
    }
  }

  if (failed.length > 0) {
    throw new Error(
      `${version} is released, but did not get to ${failed.join(", ")}. Try again with: pnpm release:packages --submit`,
    );
  }
}

function submitToHomebrew({ files, version }) {
  const commit = commitOnGitHub({
    files,
    message: `cogno ${version}`,
    parent: branchHead(homebrewTap, "main"),
    repository: homebrewTap,
  });

  if (commit === undefined) {
    return "already up to date";
  }

  gitHub(`repos/${homebrewTap}/git/refs/heads/main`, { sha: commit }, "PATCH");
  return `updated to ${version}`;
}

function submitToWinget({ files, version }) {
  const title = `${wingetIdentifier} version ${version}`;
  const branch = `cogno-${version}`;
  const user = gitHub("user").login;
  const fork = `${user}/winget-pkgs`;
  // One closed without a merge was turned down, and the version may try again.
  const pullRequest = gitHub(
    `repos/${wingetRepository}/pulls?state=all&head=${user}:${branch}`,
  ).find(({ merged_at, state }) => state === "open" || merged_at !== null);

  if (pullRequest !== undefined) {
    return `already handed in: ${pullRequest.html_url}`;
  }

  gitHub(`repos/${fork}/merge-upstream`, { branch: "master" });
  const commit = commitOnGitHub({
    files,
    message: title,
    parent: branchHead(fork, "master"),
    repository: fork,
  });

  if (commit === undefined) {
    return "already up to date";
  }

  // A branch without a pull request is left from a run that broke off or was turned down.
  const [leftOver] = gitHub(`repos/${fork}/git/matching-refs/heads/${branch}`);

  if (leftOver === undefined) {
    gitHub(`repos/${fork}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit });
  } else {
    gitHub(`repos/${fork}/git/refs/heads/${branch}`, { force: true, sha: commit }, "PATCH");
  }

  return gitHub(`repos/${wingetRepository}/pulls`, {
    base: "master",
    body: `${title}, handed in by its author. What is new: ${homepage}/docs/changes/`,
    head: `${user}:${branch}`,
    title,
  }).html_url;
}

function branchHead(repository, branch) {
  return gitHub(`repos/${repository}/git/ref/heads/${branch}`).object.sha;
}

/**
 * Commits without a clone, winget's repository is huge. No branch moves yet.
 * Undefined when `parent` has the files already.
 */
function commitOnGitHub({ files, message, parent, repository }) {
  const baseTree = gitHub(`repos/${repository}/git/commits/${parent}`).tree.sha;
  const tree = gitHub(`repos/${repository}/git/trees`, {
    base_tree: baseTree,
    tree: Object.entries(files).map(([path, content]) => ({
      content,
      mode: "100644",
      path,
      type: "blob",
    })),
  }).sha;

  return tree === baseTree
    ? undefined
    : gitHub(`repos/${repository}/git/commits`, { message, parents: [parent], tree }).sha;
}

/** Asks GitHub's API through `gh`, which knows who is signed in. */
function gitHub(path, body, method = body === undefined ? "GET" : "POST") {
  return JSON.parse(
    execFileSync(
      "gh",
      ["api", path, "--method", method, ...(body === undefined ? [] : ["--input", "-"])],
      { encoding: "utf-8", input: body && JSON.stringify(body) },
    ),
  );
}

/** The lasting address, version and checksum of what the website offers now. */
async function readNewestPackage(path) {
  const redirect = await fetch(`${downloadBaseUrl}/${path}`, { redirect: "manual" });
  const location = redirect.headers.get("location");

  if (location === null) {
    throw new Error(`no download for ${path} (${redirect.status}).`);
  }

  const url = new URL(location);
  // It only says where a download came from.
  url.search = "";

  const version = url.pathname.match(/\/v(\d+\.\d+\.\d+)\//u)?.[1];

  if (version === undefined) {
    throw new Error(`no version in ${url}.`);
  }

  return { sha256: await checksumOf(url), url: url.toString(), version };
}

async function checksumOf(url) {
  // The name keeps this out of the count of people's downloads.
  const response = await fetch(url, { headers: { "User-Agent": "cogno-release-bot" } });

  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}.`);
  }

  return createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex");
}

/**
 * The `.exe`, which installs for the current user without administrator
 * rights. Updating ends a running Cogno with everything in it, so
 * `winget upgrade --all` leaves it out and Cogno updates itself.
 */
function createWingetManifests({ nsis, version }) {
  // A path in a repository, the same on Windows.
  const directoryPath = `manifests/c/Cogno/Cogno/${version}`;
  const document = (type, lines) =>
    [
      `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.${wingetManifestVersion}.schema.json`,
      "",
      `PackageIdentifier: ${wingetIdentifier}`,
      `PackageVersion: ${version}`,
      ...lines,
      `ManifestType: ${type}`,
      `ManifestVersion: ${wingetManifestVersion}`,
      "",
    ].join("\n");

  return {
    [`${directoryPath}/${wingetIdentifier}.yaml`]: document("version", [
      "DefaultLocale: en-US",
    ]),
    [`${directoryPath}/${wingetIdentifier}.installer.yaml`]: document("installer", [
      "InstallerType: nullsoft",
      "Scope: user",
      "InstallModes:",
      "- interactive",
      "- silent",
      "- silentWithProgress",
      "InstallerSwitches:",
      "  SilentWithProgress: /P",
      "UpgradeBehavior: install",
      "RequireExplicitUpgrade: true",
      "ProductCode: Cogno",
      "Installers:",
      "- Architecture: x64",
      `  InstallerUrl: ${nsis.url}`,
      `  InstallerSha256: ${nsis.sha256.toUpperCase()}`,
    ]),
    [`${directoryPath}/${wingetIdentifier}.locale.en-US.yaml`]: document("defaultLocale", [
      "PackageLocale: en-US",
      "Publisher: Cogno",
      `PublisherUrl: ${homepage}`,
      `PublisherSupportUrl: ${repositoryUrl}/issues`,
      `PrivacyUrl: ${homepage}/privacy`,
      "PackageName: Cogno",
      `PackageUrl: ${homepage}`,
      "License: MPL-2.0",
      `LicenseUrl: ${repositoryUrl}/blob/main/LICENSE`,
      `ShortDescription: ${summary}`,
      "Moniker: cogno",
      "Tags:",
      "- bash",
      "- coding-agent",
      "- powershell",
      "- terminal",
      "- terminal-emulator",
      `ReleaseNotesUrl: ${homepage}/docs/changes/`,
    ]),
  };
}

/**
 * `auto_updates`: Cogno updates itself. `brew upgrade` still replaces an older one, but does not
 * end it: without `uninstall quit:` the shells in a running Cogno go on.
 * `zap` names the LaunchAgent too, which "start at login" writes.
 */
function createHomebrewCask({ dmg, version }) {
  return `cask "cogno" do
  version "${version}"
  sha256 "${dmg.sha256}"

  url "${dmg.url.replaceAll(version, "#{version}")}"
  name "Cogno"
  desc "${summary}"
  homepage "${homepage}/"

  auto_updates true
  depends_on arch: :arm64
  depends_on :macos

  app "Cogno.app"

  zap trash: [
    "~/.cogno",
    "~/Library/Application Support/rocks.cogno",
    "~/Library/Caches/rocks.cogno",
    "~/Library/LaunchAgents/Cogno.plist",
    "~/Library/Logs/rocks.cogno",
    "~/Library/Preferences/rocks.cogno.plist",
    "~/Library/WebKit/rocks.cogno",
  ]
end
`;
}
