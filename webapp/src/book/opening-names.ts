// Opening names (from the Lichess opening list, public/opening-names.json, built by
// tools/opening-names.ts): looked up by position, loaded when the book explorer opens.

export const OPENING_NAMES_FORMAT = "dark-c-helmet-opening-names";

export interface OpeningName {
  eco: string;
  /** Full name, e.g. "Sicilian Defense: Alapin Variation, Barmen Defense". */
  name: string;
  /** The name's levels: ["Sicilian Defense", "Alapin Variation", "Barmen Defense"]. */
  parts: string[];
}

/** Splits a Lichess name into its levels (family: variation, subvariation, ...). */
export function nameParts(name: string): string[] {
  const i = name.indexOf(":");
  if (i < 0) return [name.trim()];
  return [name.slice(0, i).trim(), ...name.slice(i + 1).split(",").map((s) => s.trim()).filter(Boolean)];
}

export function parseOpening(value: string): OpeningName {
  const i = value.indexOf("|");
  const name = value.slice(i + 1);
  return { eco: value.slice(0, i), name, parts: nameParts(name) };
}

/** What a name adds to the name before it in the line: the levels that differ, or the whole
 *  name when the family changes. Null when nothing is new. */
export function newNamePart(before: OpeningName | null, now: OpeningName): string | null {
  if (!before || before.parts[0] !== now.parts[0]) return now.name;
  let i = 0;
  while (i < before.parts.length && i < now.parts.length && before.parts[i] === now.parts[i]) i++;
  if (i === now.parts.length) return i === before.parts.length ? null : now.parts.slice(0, i).join(", ");
  return now.parts.slice(i).join(", ");
}

let loading: Promise<Map<string, OpeningName>> | null = null;

/** All names by book key (empty if the file cannot be loaded). */
export function openingNames(): Promise<Map<string, OpeningName>> {
  loading ??= fetch(new URL("opening-names.json", new URL(import.meta.env.BASE_URL, location.href)))
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((f: { format: string; names: Record<string, string> }) => {
      if (f.format !== OPENING_NAMES_FORMAT) throw new Error("not an opening names file");
      return new Map(Object.entries(f.names).map(([k, v]) => [k, parseOpening(v)]));
    })
    .catch((err) => {
      console.warn("opening names:", err);
      loading = null;
      return new Map();
    });
  return loading;
}
