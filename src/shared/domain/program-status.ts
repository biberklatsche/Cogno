/** What a program says it does (Program Status Protocol, OSC 7501). */
export type ProgramState = "idle" | "working" | "done" | "blocked" | "error";

/** What a blocked program waits for: a yes, an answer the user types, a login. */
type BlockedOn = "permission" | "question" | "auth";

/** What a program last reported under an id. */
export type ProgramRecord = {
  /** Segments joined by `/`, a record beneath another; empty for the root. */
  readonly id: string;
  readonly state: ProgramState;
  /** Only while blocked, and only if the program said. */
  readonly blockedOn?: BlockedOn;
  /** 0 to 100, while working or blocked; none when the program gave none. */
  readonly progress?: number;
  /** What the program calls itself, or the nearest record above it does. */
  readonly app?: string;
  /** A short label, and one line for the user: the program's own words. */
  readonly title?: string;
  readonly msg?: string;
};
