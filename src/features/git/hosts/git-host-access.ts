import {
  GitAccessOption,
  GitAccessPlatform,
  GitAccessSituation,
  GitAccessStep,
  GitHostCli,
  gitHost,
  knownGitHost,
  tokenPage,
} from "./git-hosts";

/**
 * The ways in for one situation, the one to recommend first, built from the
 * provider's definition and what git already has on this machine. This is
 * the only place that composes them; a provider only says what differs.
 */
export function accessOptions(situation: GitAccessSituation): ReadonlyArray<GitAccessOption> {
  const definition = gitHost(situation.provider);
  if (situation.ssh) {
    return [sshKeyOption(definition.sshKeyRegistration(situation.host), situation.host)];
  }
  const cli = definition.cli;
  if (cli && cliAmongHelpers(situation.helpers) === cli.name) {
    return [signInOption(cli, situation.host)];
  }
  // First what needs nothing installed and no terminal.
  const options: GitAccessOption[] = [typedOption(situation)];
  if (cli) options.push(cliOption(cli, definition.label, situation.host, situation.platform));
  if (definition.manager(situation.host)) {
    options.push(
      managerOption(definition.id === "other" ? null : definition.label, situation.platform),
    );
  }
  return options;
}

/** What the situation comes down to, above the options. */
export function accessSummary(situation: GitAccessSituation): string {
  if (situation.ssh) {
    return `This remote uses SSH: git signs in to ${situation.host} with a key, not with a password.`;
  }
  const cli = cliAmongHelpers(situation.helpers);
  if (cli) {
    return `Git signs in to ${situation.host} through ${cli}, but ${cli} is not signed in there.`;
  }
  return `To fetch and push, git has to sign in to ${situation.host}.`;
}

// The provider's CLI

/** The CLI among git's helpers for the host, if one is: signed in it serves git, signed out it says nothing. */
function cliAmongHelpers(helpers: ReadonlyArray<string>): "gh" | "glab" | null {
  if (helpers.some((helper) => /\bgh auth git-credential\b/.test(helper))) return "gh";
  if (helpers.some((helper) => /\bglab auth git-credential\b/.test(helper))) return "glab";
  return null;
}

function hostFlag(cli: GitHostCli, host: string): string {
  return host === cli.home ? "" : ` --hostname ${host}`;
}

/** The CLI is already git's helper: only the sign-in is missing. */
function signInOption(cli: GitHostCli, host: string): GitAccessOption {
  return {
    title: `Sign in with ${cli.name}`,
    detail: `${cli.name} is already git's credential helper for ${host}. Sign in once; git and Cogno use it from then on.`,
    steps: [signInStep(cli, host)],
  };
}

/** Install the CLI, sign in, make it git's helper. */
function cliOption(
  cli: GitHostCli,
  label: string,
  host: string,
  platform: GitAccessPlatform,
): GitAccessOption {
  return {
    title: `${label} CLI (${cli.name})`,
    detail: `Sign in once; ${cli.name} then serves git in the terminal and in Cogno alike.`,
    steps: [
      installStep(cli, platform),
      signInStep(cli, host),
      {
        title: "Make it git's credential helper",
        detail: `Git asks ${cli.name} for ${host} from now on.`,
        commands: [cli.setupHelper(host)],
      },
    ],
  };
}

function signInStep(cli: GitHostCli, host: string): GitAccessStep {
  // A self-managed GitLab takes glab's browser sign-in only with an app registered on it.
  const needsToken = cli.name === "glab" && host !== cli.home;
  return {
    title: "Sign in",
    detail: needsToken
      ? "Choose to sign in with a token when glab asks."
      : "Opens the browser; the token stays with the CLI.",
    commands: [`${cli.name} auth login${hostFlag(cli, host)}`],
  };
}

function installStep(cli: GitHostCli, platform: GitAccessPlatform): GitAccessStep {
  const title = `Install ${cli.name}`;
  const detail = "Skip this if it is already there.";
  if (platform === "macos") return { title, detail, commands: [`brew install ${cli.name}`] };
  return {
    title,
    detail,
    commands: [],
    link: { label: "Open install page", url: cli.installLink },
  };
}

// The Git Credential Manager

/**
 * The Git Credential Manager: signs in on the next push and keeps the result in
 * the system's keychain. In the browser only where it knows the provider (`label`).
 */
function managerOption(label: string | null, platform: GitAccessPlatform): GitAccessOption {
  return {
    title: "Git Credential Manager",
    detail: label
      ? `Signs in to ${label} in the browser on the next push and keeps the token in your system's keychain.`
      : "Asks for your username and password or token once, on the next push, and keeps them in your system's keychain.",
    steps: [managerStep(platform)],
  };
}

function managerStep(platform: GitAccessPlatform): GitAccessStep {
  switch (platform) {
    case "macos":
      return {
        title: "Install Git Credential Manager",
        detail: "Registers itself as git's helper.",
        commands: ["brew install --cask git-credential-manager"],
      };
    case "windows":
      return {
        title: "Use the manager Git for Windows ships",
        detail: "Registers it as git's helper if the installer did not.",
        commands: ["git credential-manager configure"],
      };
    case "wsl":
      return {
        title: "Use the manager of Git for Windows from WSL",
        detail: "The Windows manager serves git inside the distro.",
        commands: [
          'git config --global credential.helper "/mnt/c/Program\\ Files/Git/mingw64/bin/git-credential-manager.exe"',
        ],
      };
    case "linux":
      return {
        title: "Install Git Credential Manager",
        detail: "Download the package for your distribution, then register it.",
        commands: ["git credential-manager configure"],
        link: {
          label: "Open download page",
          url: "https://github.com/git-ecosystem/git-credential-manager/releases",
        },
      };
  }
}

// Typed into Cogno

/** Name and password or token, in the dialog Cogno shows when git needs them. */
function typedOption(situation: GitAccessSituation): GitAccessOption {
  const definition = gitHost(situation.provider);
  const page = tokenPage(definition, situation.origin);
  const tokenOnly = knownGitHost(situation.host) !== null;
  return {
    title: tokenOnly ? "Access token" : "Password or access token",
    detail: "Nothing to install. Cogno can remember it in your system's keychain.",
    steps: [
      {
        title: tokenOnly ? "Create a token" : "Create a token, if the server takes no password",
        detail:
          definition.id === "other"
            ? "Usually in your account settings there."
            : `${definition.token}.`,
        commands: [],
        ...(page ? { link: { label: "Create a token", url: page } } : {}),
      },
      {
        title: "Sign in",
        detail: "Cogno asks as soon as git needs it, for example on a fetch.",
        commands: [],
        signsIn: true,
      },
    ],
  };
}

// An ssh key

/** Create a key, register it with the host, check. */
function sshKeyOption(registration: GitAccessStep, host: string): GitAccessOption {
  return {
    title: "SSH key",
    detail: "Git uses the ssh of your shell. A key that works in the terminal works in Cogno.",
    steps: [
      {
        title: "Create a key",
        detail: "Skip this if you have one.",
        commands: ['ssh-keygen -t ed25519 -C "your@email"'],
      },
      registration,
      {
        title: "Check",
        detail: "Ssh greets you with your account name.",
        commands: [`ssh -T git@${host}`],
      },
    ],
  };
}
