import { HostError } from "@cogno/platform";

/** Why a pane of another machine shows no terminal (yet). */
export type WaitingPaneState =
  /** The machine is being connected. */
  | { readonly status: "connecting" }
  /** The machine is asked for the pane's shell. */
  | { readonly status: "lookingForShell" }
  /** The machine could not be connected, or the user hung up on it meanwhile. */
  | { readonly status: "connectFailed"; readonly failure: HostError }
  /** The machine is connected but did not say whether the shell runs. */
  | { readonly status: "noAnswer"; readonly message: string }
  /** The machine answered: the pane's shell does not run there any more. */
  | { readonly status: "shellGone" };

/** Whether the user hung up on the machine: asked for, so nothing went wrong. */
export function wasHungUp(failure: HostError): boolean {
  return failure.code === "hungUp";
}

/** Why the pane shows no terminal, in a line that names its machine. */
export function waitingTitle(state: WaitingPaneState, host: string): string {
  switch (state.status) {
    case "connecting":
      return `Connecting to ${host}`;
    case "lookingForShell":
      return `Looking for the shell on ${host}`;
    case "connectFailed":
      if (wasHungUp(state.failure)) return `Not connected to ${host}`;
      if (state.failure.code === "notPaired") return `Not paired with ${host} any more`;
      return `Could not connect to ${host}`;
    case "noAnswer":
      return `${host} did not say whether the shell runs`;
    case "shellGone":
      return `The shell no longer runs on ${host}`;
  }
}
