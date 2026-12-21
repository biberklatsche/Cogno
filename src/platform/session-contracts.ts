import { ShellTypeContract } from "@cogno/shared/domain";

/**
 * Shell profile as a host starts it (wire format, hence the snake_case
 * keys). Structurally identical to the app's configured profile.
 */
export type PtyShellProfileContract = {
  shell_type: ShellTypeContract;
  path?: string;
  args?: string[];
  env?: Record<string, string>;
  working_dir?: string;
  inject_cogno_cli: boolean;
  enable_shell_integration: boolean;
  load_user_rc: boolean;
};

export type TerminalSizeContract = { cols: number; rows: number };

/** A split a tab's pane lies behind. */
type PlacedSplitContract = {
  direction: "horizontal" | "vertical" | "unknown";
  /** The share of the first half. */
  ratio: number;
  /** Whether the pane lies in the second half. */
  second: boolean;
};

/** Where a shell sits in the Cogno it belongs to, in that Cogno's words. */
export type SessionPlacementContract = {
  /**
   * Told from others by its id; names may be alike. `position` is its place
   * among them, `color` what its colour is called, if its Cogno said.
   */
  workspace?: { id: string; name: string; position: number; color?: string | null } | null;
  /** Told from others by its id; titles may be alike. `position` is its place in the workspace. */
  tab?: { id: string; title: string; position: number } | null;
  /** The way from the tab to the shell's pane, split by split. */
  splits: PlacedSplitContract[];
  title?: string | null;
  directory?: string | null;
};

/**
 * Another Cogno at a shell: what it calls itself, when it said, and the id
 * its machine is paired under - none for the machine the shell runs on.
 */
export type OtherCognoContract = { name: string | null; machine: string | null };

/** Whether both are the same Cogno, as far as they said; none is only the same as one that said nothing. */
export function isSameCogno(
  a: OtherCognoContract | undefined,
  b: OtherCognoContract | undefined,
): boolean {
  return (
    (a?.name ?? undefined) === (b?.name ?? undefined) &&
    (a?.machine ?? undefined) === (b?.machine ?? undefined)
  );
}

/**
 * Which client shows a shell, as the asking one sees it. A client is one
 * Cogno with all its windows.
 */
export type AttachedContract =
  | { to: "nowhere" }
  /** The asking Cogno: one of its windows. */
  | { to: "thisClient" }
  /**
   * `by` is the Cogno that shows it; `owner` whether that is the one the
   * shell belongs to.
   */
  | { to: "otherClient"; by: OtherCognoContract; owner: boolean }
  /** What a later host says: somebody, as far as this Cogno can tell. */
  | { to: "unknown" };

/**
 * A shell that runs on a host, as it was started: its profile (whose
 * environment holds the session's token), its size, where it sits and who
 * shows it.
 */
export type SessionInfoContract = {
  terminalId: string;
  placement: SessionPlacementContract;
  profile: PtyShellProfileContract;
  size: TerminalSizeContract;
  attached: AttachedContract;
  /** Set for a shell a paired machine opened on its host. */
  openedBy: OpenedByContract | null;
  /** The version of its state this was (`SessionStateContract.version`). */
  version: number;
};

/** The paired machine a shell belongs to, by its id; `byYou`: this one. */
type OpenedByContract = { machine: string; byYou: boolean };

/** A shell that runs on a host, as this window sees it. */
export type SeenSessionContract = SessionInfoContract & {
  /**
   * Whether this window is the one that shows it: the app knows that, also
   * right after the window's webview was loaded again.
   */
  shownInThisWindow: boolean;
};

/** The environment variable that carries a session's token to its shell. */
export const SESSION_TOKEN_VARIABLE = "COGNO_SESSION_TOKEN";
