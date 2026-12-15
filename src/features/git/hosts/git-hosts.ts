import { SignInProvider } from "@cogno/platform";

/**
 * What the access dialog knows about a git host: one definition per provider,
 * read by the one engine in `git-host-access.ts`. A definition holds only what
 * differs between providers; the ways in are built there from shared pieces.
 */
export type GitHostId = "github" | "gitlab" | "codeberg" | "azure" | "other";

/** Where the commands run; WSL has its own recipe for the Windows helper. */
export type GitAccessPlatform = "macos" | "linux" | "windows" | "wsl";

export type GitAccessStep = {
  readonly title: string;
  readonly detail: string;
  /** Shell commands the person runs in the terminal, in order. */
  readonly commands: ReadonlyArray<string>;
  /** A page to open instead of a command (an installer, a token page). */
  readonly link?: { readonly label: string; readonly url: string };
  /** Done by running git: Cogno then asks for the name and the password or token. */
  readonly signsIn?: true;
};

export type GitAccessOption = {
  readonly title: string;
  readonly detail: string;
  readonly steps: ReadonlyArray<GitAccessStep>;
};

export type GitAccessSituation = {
  readonly host: string;
  /** The origin git asks credentials for at this remote; null where it asks for none, as over ssh. */
  readonly origin: string | null;
  readonly provider: GitHostId;
  readonly platform: GitAccessPlatform;
  /** The remote is reached over ssh, so credentials are not the question. */
  readonly ssh: boolean;
  /** The credential helpers git has for this host, from `git config --get-urlmatch`. */
  readonly helpers: ReadonlyArray<string>;
  /**
   * The other machine git runs on, as the person calls it; null on this one.
   * Git uses the logins that machine has, and nothing it asks reaches here.
   */
  readonly machine: string | null;
};

/** A provider's CLI that signs in once and then serves git as its credential helper. */
export type GitHostCli = {
  readonly name: "gh" | "glab";
  /** The host the CLI assumes without `--hostname`. */
  readonly home: string;
  /** What to do on `auth login` for `host`. */
  readonly signInDetail: (host: string) => string;
  readonly installLink: string;
  /** Makes the CLI git's credential helper for `host`. */
  readonly setupHelper: (host: string) => string;
};

type GitHostDefinition = {
  readonly id: GitHostId;
  readonly label: string;
  /** Whether this definition owns `host` without asking the person. */
  readonly owns: (host: string) => boolean;
  readonly cli?: GitHostCli;
  /** Whether the Git Credential Manager signs in to `host` in the browser. */
  readonly manager: (host: string) => boolean;
  /**
   * How Cogno signs in in the browser. An OAuth app is registered per
   * server, so only on the provider's own host (`home`), never on an
   * instance somebody runs themselves.
   */
  readonly signIn?: { readonly home: string; readonly provider: SignInProvider };
  /** Whether `host` takes the account password too, not only a token. */
  readonly takesPassword: (host: string) => boolean;
  /** Which token to create; one sentence, no trailing period. */
  readonly token: string;
  /** Where on the server that is done, below its origin; left out where the path is not known. */
  readonly tokenPath?: string;
  /** How the public key gets to the host, after `ssh-keygen`. */
  readonly sshKeyRegistration: (host: string) => GitAccessStep;
};

/**
 * How Cogno signs in to `host` at `origin` in the browser; null where it does
 * not. Over https only: the token goes along with every request, and over
 * http anybody on the way reads it (the backend refuses it as well). And
 * never without an origin, which a remote reached over ssh has none of.
 */
export function browserSignIn(
  definition: GitHostDefinition,
  host: string,
  origin: string | null,
): SignInProvider | null {
  if (!origin?.startsWith("https://")) return null;
  return definition.signIn?.home === host ? definition.signIn.provider : null;
}

/** The page of the server at `origin` that creates a token; null where it is not known. */
export function tokenPage(definition: GitHostDefinition, origin: string | null): string | null {
  return origin && definition.tokenPath ? `${origin}${definition.tokenPath}` : null;
}

/** A host Cogno signs in to in the browser. */
interface BrowserSignInHost {
  readonly label: string;
  /** `https://host`, as the backend spells an origin. */
  readonly origin: string;
  readonly provider: SignInProvider;
}

/** Every host Cogno signs in to in the browser, as the settings list them. */
export function browserSignInHosts(): ReadonlyArray<BrowserSignInHost> {
  return GIT_HOSTS.flatMap((definition) =>
    definition.signIn
      ? [
          {
            label: definition.label,
            origin: `https://${definition.signIn.home}`,
            provider: definition.signIn.provider,
          },
        ]
      : [],
  );
}

/**
 * The OAuth apps registered for Cogno, one per provider, each with the
 * redirect `http://127.0.0.1/`. They stand in the source because a desktop
 * app cannot keep them secret: it is a public client (RFC 6749, 2.1), and
 * GitHub's client secret, which GitHub demands even with PKCE, is public with
 * it. Use these apps for the desktop sign-in only.
 */
const GITHUB_CLIENT = {
  id: "Ov23lifwVrvPaz1sNTa1",
  secret: "1fda487eb9c0b7cef90deb8270c715e18a6ac787",
};
const GITLAB_CLIENT = {
  id: "52fa17ce970582500b1550a0f5896f55d8cd96c1939a2a3308cd2bae25dadcf3",
};
const CODEBERG_CLIENT = { id: "71b465da-7972-4b27-9557-5bf4848f32ec" };

/** The sign-in for the one host an app is registered on. */
function signInOn(
  home: string,
  client: { readonly id: string; readonly secret?: string },
  provider: Omit<SignInProvider, "clientId" | "clientSecret" | "username">,
): GitHostDefinition["signIn"] {
  return {
    home,
    provider: {
      ...provider,
      clientId: client.id,
      ...(client.secret ? { clientSecret: client.secret } : {}),
      // What the providers expect next to an OAuth token.
      username: "oauth2",
    },
  };
}

/** Shows the public key for pasting it where the host keeps keys. */
function pastePublicKeyStep(where: string): GitAccessStep {
  return {
    title: "Register the key",
    detail: `Paste the public key ${where}.`,
    commands: ["cat ~/.ssh/id_ed25519.pub"],
  };
}

/** What a CLI does on sign-in where it knows the server. */
const BROWSER_SIGN_IN = "Opens the browser; the token stays with the CLI.";

/** github.com and GitHub Enterprise Server, through `gh`. */
const GITHUB_HOST: GitHostDefinition = {
  id: "github",
  label: "GitHub",
  owns: (host) => host === "github.com",
  cli: {
    name: "gh",
    home: "github.com",
    signInDetail: () => BROWSER_SIGN_IN,
    installLink: "https://github.com/cli/cli#installation",
    setupHelper: (host) => `gh auth setup-git${host === "github.com" ? "" : ` --hostname ${host}`}`,
  },
  manager: () => true,
  // `workflow` lets a push change files under .github/workflows.
  signIn: signInOn("github.com", GITHUB_CLIENT, {
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    scopes: ["repo", "workflow"],
  }),
  takesPassword: () => false,
  token:
    "GitHub does not accept your account password. Create a personal access token with the repo scope",
  tokenPath: "/settings/tokens/new?description=Cogno&scopes=repo,workflow",
  sshKeyRegistration: () => ({
    title: "Register the key",
    detail: "With gh signed in; or paste the public key in the account settings.",
    commands: ["gh ssh-key add ~/.ssh/id_ed25519.pub"],
  }),
};

/**
 * gitlab.com and self-managed GitLab, through `glab`. The credential manager
 * signs in to gitlab.com only: a self-managed instance would first need an
 * OAuth application registered on the server.
 */
const GITLAB_HOST: GitHostDefinition = {
  id: "gitlab",
  label: "GitLab",
  owns: (host) => host === "gitlab.com",
  cli: {
    name: "glab",
    home: "gitlab.com",
    // A self-managed GitLab takes the browser sign-in only with an app registered on it.
    signInDetail: (host) =>
      host === "gitlab.com" ? BROWSER_SIGN_IN : "Choose to sign in with a token when glab asks.",
    installLink: "https://gitlab.com/gitlab-org/cli#installation",
    setupHelper: (host) =>
      `git config --global credential.https://${host}.helper '!glab auth git-credential'`,
  },
  manager: (host) => host === "gitlab.com",
  signIn: signInOn("gitlab.com", GITLAB_CLIENT, {
    authorizeUrl: "https://gitlab.com/oauth/authorize",
    tokenUrl: "https://gitlab.com/oauth/token",
    scopes: ["read_repository", "write_repository"],
  }),
  takesPassword: (host) => host !== "gitlab.com",
  token: "Create a personal access token with the write_repository scope",
  tokenPath: "/-/user_settings/personal_access_tokens?name=Cogno&scopes=write_repository",
  sshKeyRegistration: () => ({
    title: "Register the key",
    detail: "With glab signed in; or paste the public key in the account settings.",
    commands: ["glab ssh-key add ~/.ssh/id_ed25519.pub"],
  }),
};

/** codeberg.org (Forgejo). No CLI serves git there; a token or an ssh key does. */
const CODEBERG_HOST: GitHostDefinition = {
  id: "codeberg",
  label: "Codeberg",
  owns: (host) => host === "codeberg.org",
  manager: () => true,
  signIn: signInOn("codeberg.org", CODEBERG_CLIENT, {
    authorizeUrl: "https://codeberg.org/login/oauth/authorize",
    tokenUrl: "https://codeberg.org/login/oauth/access_token",
    scopes: ["write:repository"],
  }),
  takesPassword: (host) => host !== "codeberg.org",
  token: "Create an access token under Settings → Applications, with write access to repositories",
  tokenPath: "/user/settings/applications",
  sshKeyRegistration: () => pastePublicKeyStep("under Settings → SSH / GPG Keys"),
};

/** Azure DevOps, through the credential manager (Microsoft sign-in) or a PAT. */
const AZURE_HOST: GitHostDefinition = {
  id: "azure",
  label: "Azure DevOps",
  owns: (host) =>
    host === "dev.azure.com" || host === "ssh.dev.azure.com" || host.endsWith(".visualstudio.com"),
  manager: () => true,
  takesPassword: () => false,
  token: "Create a personal access token with Code read and write",
  sshKeyRegistration: () => pastePublicKeyStep("in the user settings' SSH public keys"),
};

/** A host nobody here knows: the credential manager asks for name and password, or a token. */
const OTHER_HOST: GitHostDefinition = {
  id: "other",
  label: "Other",
  owns: () => false,
  manager: () => true,
  takesPassword: () => true,
  token: "Usually in your account settings there",
  sshKeyRegistration: (host) => pastePublicKeyStep(`where ${host} keeps them`),
};

/** Every provider the access dialog knows, in the order it offers them; `other` last. */
export const GIT_HOSTS: ReadonlyArray<GitHostDefinition> = [
  GITHUB_HOST,
  GITLAB_HOST,
  CODEBERG_HOST,
  AZURE_HOST,
  OTHER_HOST,
];

export function gitHost(id: GitHostId): GitHostDefinition {
  return GIT_HOSTS.find((definition) => definition.id === id) ?? OTHER_HOST;
}

/** The provider that owns a host outright; null when the person has to say. */
export function knownGitHost(host: string): GitHostDefinition | null {
  return GIT_HOSTS.find((definition) => definition.owns(host)) ?? null;
}

/** What a self-managed server's name gives away (`gitlab.firma.de`); the person can correct it. */
function guessedGitHost(host: string): GitHostId {
  const labels = host.split(/[.-]/);
  if (labels.includes("gitlab")) return "gitlab";
  if (labels.includes("github")) return "github";
  return "other";
}

/**
 * The provider behind `host`: the one that owns it outright, else what the
 * person said it is (`remembered`, by host), else what its name suggests.
 */
export function gitHostFor(
  host: string,
  remembered: Readonly<Record<string, GitHostId>>,
): GitHostDefinition {
  return knownGitHost(host) ?? gitHost(remembered[host] ?? guessedGitHost(host));
}

export function isGitHostId(value: string): value is GitHostId {
  return GIT_HOSTS.some((definition) => definition.id === value);
}
