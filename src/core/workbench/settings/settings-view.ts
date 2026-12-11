import { UNLIMITED } from "@cogno/core/api/contributions/limit-setting";
import {
  defaultOn,
  SettingControl,
  SettingDescriptor,
  SettingGroup,
  valueAt,
} from "@cogno/core/infrastructure/config/config-schema-walker";

/**
 * What the settings panel shows, computed from the schema's descriptors, the
 * loaded config and the keys the user's file sets. Pure: the component only
 * renders this and writes through the config service.
 */

export type SettingRow = {
  readonly key: string;
  readonly section: string;
  /** Headings above the row, outermost first; the panel prints those that changed since the previous row. */
  readonly groups: ReadonlyArray<SettingGroup>;
  readonly description: string;
  /** The description cut at its backticks, so the panel can set `code` apart instead of printing the ticks. */
  readonly descriptionParts: ReadonlyArray<DescriptionPart>;
  readonly control: SettingControl;
  /** The effective value as the file would spell it; "" when there is none. */
  readonly value: string;
  /** The default on this platform, as the file spells it. */
  readonly default: string | undefined;
  /** The user's file sets this key to something other than the default. */
  readonly modified: boolean;
  /** Key, description, section and group descriptions, lowercased once for the search. */
  readonly searchText: string;
};

type DescriptionPart = { readonly text: string; readonly code: boolean };

/**
 * Rows that stand together: those of the innermost named group they share, or
 * the rows that stand in no named group.
 */
type SettingBlock = {
  /** The key of its first row. */
  readonly key: string;
  /** Above the block: the section while searching, then each group of groups it opens. */
  readonly headings: ReadonlyArray<SettingHeading>;
  /** The rows share a named group; the panel draws them as one surface. */
  readonly grouped: boolean;
  /** The group's name; absent when the group already stands above as a heading. */
  readonly title?: string;
  readonly description?: string;
  readonly rows: ReadonlyArray<SettingRow>;
};

export type SettingsView = {
  readonly sections: ReadonlyArray<{ readonly title: string; readonly count: number }>;
  readonly blocks: ReadonlyArray<SettingBlock>;
  /** A query is set: the rows come from every section, each headed by its section. */
  readonly searching: boolean;
  /** The query's words, lowercased: what the panel marks in the rows it shows. */
  readonly terms: ReadonlyArray<string>;
};

type TextPiece = { readonly text: string; readonly hit: boolean };

type SettingHeading = {
  readonly key: string;
  readonly title: string;
  readonly description?: string;
  /** 0 is a section (only while searching), 1 the outermost group inside it, and so on. */
  readonly level: number;
};

export type SettingRowsInput = {
  readonly descriptors: ReadonlyArray<SettingDescriptor>;
  readonly configuration: Readonly<Record<string, unknown>> | undefined;
  readonly userKeys: ReadonlySet<string>;
  readonly platform: string;
  /** What the chosen theme sets, by key: the default of those settings instead of Cogno's own. */
  readonly themeDefaults: Readonly<Record<string, string>>;
};

export type SettingsViewFilter = {
  /** The section shown; ignored while `query` is set. */
  readonly section: string;
  readonly query: string;
};

/** The section a top-level key's settings stand in (`notification` -> "Notification"); undefined when no setting has that key. */
export function sectionOfKey(
  descriptors: ReadonlyArray<SettingDescriptor>,
  key: string,
): string | undefined {
  return descriptors.find(
    (descriptor) => descriptor.key === key || descriptor.key.startsWith(`${key}.`),
  )?.section;
}

/** Every row with its value; changes only when the config or the user's keys do. */
export function buildSettingRows(input: SettingRowsInput): SettingRow[] {
  return collapseRecords(input.descriptors).map((descriptor) => toRow(descriptor, input));
}

/** The query's words, lowercased. */
function queryTerms(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** The rows whose key, description or groups hold every word of `query`; all of them for none. */
export function rowsMatching(
  rows: ReadonlyArray<SettingRow>,
  query: string,
): ReadonlyArray<SettingRow> {
  const terms = queryTerms(query);
  return rows.filter((row) => terms.every((term) => row.searchText.includes(term)));
}

/** What the panel shows for a section or a query, headings included. */
export function buildSettingsView(
  rows: ReadonlyArray<SettingRow>,
  filter: SettingsViewFilter,
): SettingsView {
  const terms = queryTerms(filter.query);
  const searching = terms.length > 0;
  const matching = rowsMatching(rows, filter.query);
  // Sections in the order the rows come in, which is the schema's.
  const counts = new Map<string, number>();
  for (const row of matching) counts.set(row.section, (counts.get(row.section) ?? 0) + 1);
  const sections = [...counts].map(([title, count]) => ({ title, count }));
  const shown = searching ? matching : matching.filter((row) => row.section === filter.section);
  return { sections, blocks: toBlocks(shown, searching), searching, terms };
}

/** A text cut where it holds one of the lowercased terms, whatever its own case. */
export function markHits(text: string, terms: ReadonlyArray<string>): TextPiece[] {
  const lower = text.toLowerCase();
  const hit = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + term.length)) {
      hit.fill(true, at, at + term.length);
    }
  }
  const pieces: TextPiece[] = [];
  let start = 0;
  for (let index = 1; index <= text.length; index++) {
    if (index < text.length && hit[index] === hit[start]) continue;
    pieces.push({ text: text.slice(start, index), hit: hit[start] === true });
    start = index;
  }
  return pieces;
}

/**
 * A map of user-named entries (`shell.profiles.<name>.*`) is one row the panel
 * cannot edit, in place of all the rows inside it: there is no entry to put a
 * value on until the person names one, and that happens in the file.
 */
function collapseRecords(descriptors: ReadonlyArray<SettingDescriptor>): SettingDescriptor[] {
  const out: SettingDescriptor[] = [];
  const seenRecords = new Set<string>();
  for (const descriptor of descriptors) {
    if (!descriptor.record) {
      out.push(descriptor);
      continue;
    }
    if (seenRecords.has(descriptor.record)) continue;
    seenRecords.add(descriptor.record);
    const recordGroup = descriptor.groups.find((group) => group.key === descriptor.record);
    out.push({
      key: descriptor.record,
      section: descriptor.section,
      groups: descriptor.groups.filter((group) => group.key !== descriptor.record),
      description: recordGroup?.description ?? descriptor.description,
      control: { kind: "file-only", type: "map" },
      default: { perOs: {} },
    });
  }
  return out;
}

function toRow(descriptor: SettingDescriptor, input: SettingRowsInput): SettingRow {
  const value = renderValue(valueAt(input.configuration, descriptor.key));
  const fallback = input.themeDefaults[descriptor.key] ?? defaultOn(descriptor, input.platform);
  return {
    key: descriptor.key,
    section: descriptor.section,
    groups: descriptor.groups,
    description: descriptor.description,
    descriptionParts: splitAtBackticks(descriptor.description),
    control: descriptor.control,
    value,
    default: fallback,
    // A line that merely repeats the default is not a change. The file's
    // presence still counts, because some effective values (a font family
    // with its fallbacks appended) never equal their default verbatim.
    modified: input.userKeys.has(descriptor.key) && !sameSpelling(value, fallback),
    searchText: [
      descriptor.key,
      descriptor.description,
      descriptor.section,
      ...descriptor.groups.map((group) => group.description),
    ]
      .join(" ")
      .toLowerCase(),
  };
}

/** "Use `a` or `b`" -> text, code, text, code. An unpaired backtick stays text. */
export function splitAtBackticks(text: string): DescriptionPart[] {
  const parts: DescriptionPart[] = [];
  let last = 0;
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), code: false });
    parts.push({ text: match[1], code: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), code: false });
  return parts;
}

/** Whether a value and a default mean the same thing; a list reads `[a,b]` in the defaults. */
function sameSpelling(value: string, fallback: string | undefined): boolean {
  if (fallback === undefined) return false;
  return (
    value.trim() ===
    fallback
      .trim()
      .replace(/^\[(.*)\]$/, "$1")
      .replace(/,\s+/g, ",")
  );
}

/**
 * The rows as blocks. A group inside the section is named when it has more
 * than one shown setting - a single setting says it all. The innermost named
 * group of a row is its block; a named group that holds another one is a
 * heading above its blocks instead, and the rows directly in it form a block
 * without a title, so they never read as part of the block before them.
 */
function toBlocks(rows: ReadonlyArray<SettingRow>, searching: boolean): SettingBlock[] {
  const settingsPerGroup = new Map<string, number>();
  for (const row of rows) {
    for (const group of row.groups) {
      settingsPerGroup.set(group.key, (settingsPerGroup.get(group.key) ?? 0) + 1);
    }
  }
  // The outermost group is the section itself; its name is already on the left.
  const namedGroups = (row: SettingRow) =>
    row.groups.filter((group, depth) => depth > 0 && (settingsPerGroup.get(group.key) ?? 0) >= 2);
  const parents = new Set<string>();
  for (const row of rows) {
    for (const group of namedGroups(row).slice(0, -1)) parents.add(group.key);
  }

  const blocks: Array<SettingBlock & { readonly groupKey?: string; readonly rows: SettingRow[] }> =
    [];
  rows.forEach((row, index) => {
    const previous = rows[index - 1];
    const newSection = row.section !== previous?.section;
    const named = namedGroups(row);
    const innermost = named.at(-1);
    const last = blocks.at(-1);
    if (last && !newSection && last.groupKey === innermost?.key) {
      last.rows.push(row);
      return;
    }
    const headings: SettingHeading[] = [];
    if (searching && newSection) headings.push({ key: "", title: row.section, level: 0 });
    const previousKeys = new Set(newSection ? [] : previous?.groups.map((group) => group.key));
    for (const group of named) {
      if (!parents.has(group.key) || previousKeys.has(group.key)) continue;
      headings.push({
        key: group.key,
        title: group.title,
        ...(group.description ? { description: group.description } : {}),
        level: row.groups.indexOf(group),
      });
    }
    const titled = innermost && !parents.has(innermost.key) ? innermost : undefined;
    blocks.push({
      key: row.key,
      headings,
      grouped: innermost !== undefined,
      ...(innermost ? { groupKey: innermost.key } : {}),
      ...(titled ? { title: titled.title } : {}),
      ...(titled?.description ? { description: titled.description } : {}),
      rows: [row],
    });
  });
  return blocks;
}

/** A value the way the file spells it: `true`, `14`, `a,b` for a list. */
export function renderValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map((item) => String(item)).join(",");
  if (typeof value === "object") return "";
  return String(value);
}

/**
 * What the person typed, as the value `update` expects for the control; a
 * message instead when it cannot be read. The schema still has the last word.
 */
export function parseInput(
  control: SettingControl,
  text: string,
): { readonly value: unknown } | { readonly error: string } {
  const trimmed = text.trim();
  switch (control.kind) {
    case "boolean":
      if (trimmed === "true" || trimmed === "false") return { value: trimmed === "true" };
      return { error: "true or false" };
    case "enum":
      return control.values.includes(trimmed)
        ? { value: trimmed }
        : { error: `One of ${control.values.join(", ")}` };
    case "number": {
      const number = Number(trimmed);
      if (trimmed === "" || Number.isNaN(number)) return { error: "A number" };
      if (control.integer && !Number.isInteger(number)) return { error: "A whole number" };
      return { value: number };
    }
    case "limit": {
      if (trimmed === UNLIMITED) return { value: UNLIMITED };
      const number = Number(trimmed);
      if (trimmed === "" || !Number.isInteger(number))
        return { error: "A whole number or unlimited" };
      return { value: number };
    }
    case "string":
      return { value: trimmed };
    case "list": {
      const items = trimmed
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const parsed = items.map((item) => parseInput(control.item, item));
      const failed = parsed.find((item) => "error" in item);
      if (failed && "error" in failed) return { error: `Each entry: ${failed.error}` };
      return { value: parsed.map((item) => ("value" in item ? item.value : undefined)) };
    }
    case "file-only":
      return { error: "Edit this in the settings file" };
  }
}

/**
 * Where a feature's settings block stands: below the last block of the view
 * that shows one of its settings, keyed by that block's key. A feature none
 * of whose settings is in view is left out, as its settings are.
 */
export function placeSettingsBlocks<T extends { readonly configPath: string }>(
  blocks: ReadonlyArray<SettingBlock>,
  settingsBlocks: ReadonlyArray<T>,
): ReadonlyMap<string, ReadonlyArray<T>> {
  const placed = new Map<string, T[]>();
  for (const extra of settingsBlocks) {
    const prefix = `${extra.configPath}.`;
    const last = blocks
      .filter((block) => block.rows.some((row) => row.key.startsWith(prefix)))
      .at(-1);
    if (!last) continue;
    placed.set(last.key, [...(placed.get(last.key) ?? []), extra]);
  }
  return placed;
}
