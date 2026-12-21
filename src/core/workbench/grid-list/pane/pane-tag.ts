/**
 * What a pane's header says about the other Cognos at its shell: who types in
 * it while it is only read here, or who reads along what is typed here.
 */
export type PaneTag = {
  readonly kind: "typing" | "reading";
  /** The machines, in short. */
  readonly text: string;
  /** What they do, in words. */
  readonly hint: string;
  /** The machines the text is about; the header does not name them twice. */
  readonly machines: readonly string[];
};

const UNNAMED = "Another Cogno";

/** Another Cogno types, and the shell is read along here. */
export function typingTag(by: string | undefined): PaneTag {
  const name = by || UNNAMED;
  return { kind: "typing", text: name, hint: `${name} is typing`, machines: [name] };
}

/** Others read along what is typed here; none when nobody does. */
export function readingTag(readers: readonly (string | undefined)[]): PaneTag | undefined {
  const machines = [...new Set(readers.map((name) => name || UNNAMED))];
  if (machines.length === 0) return undefined;
  const others = machines.length - 1;
  return {
    kind: "reading",
    text: others > 0 ? `${machines[0]} +${others}` : machines[0],
    hint: others > 0 ? `${listOf(machines)} read along` : `${machines[0]} reads along`,
    machines,
  };
}

function listOf(names: readonly string[]): string {
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
