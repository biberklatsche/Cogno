/**
 * What a pane's header says about the other Cognos at its shell: who types in
 * it while it is only read here, or who reads along what is typed here.
 */
export type PaneTag = {
  readonly kind: "typing" | "reading";
  readonly text: string;
  /** The machines the text is about; the header does not name them twice. */
  readonly machines: readonly string[];
};

const UNNAMED = "Another Cogno";

/** Another Cogno types, and the shell is read along here. */
export function typingTag(by: string | undefined): PaneTag {
  const name = by || UNNAMED;
  return { kind: "typing", text: `${name} is typing`, machines: [name] };
}

/** Others read along what is typed here; none when nobody does. */
export function readingTag(readers: readonly (string | undefined)[]): PaneTag | undefined {
  const machines = [...new Set(readers.map((name) => name || UNNAMED))];
  if (machines.length === 0) return undefined;
  return { kind: "reading", text: readersText(machines), machines };
}

function readersText(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} reads along`;
  if (names.length === 2) return `${names[0]} and ${names[1]} read along`;
  return `${names[0]} and ${names.length - 1} others read along`;
}
