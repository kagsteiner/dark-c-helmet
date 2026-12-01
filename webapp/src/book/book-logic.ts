// The opening book's rules, without storage (tested in Node).
//
// The book learns from the engine's own searches: for a position it keeps each move the
// engine found, with how many nodes the search took. When the engine is about to search a
// position for N nodes and the book has a move searched for at least N, that move is played
// instead (a random one among those within 10 cp of the best). See DESIGN.md, "Opening book".
import type { LegalMove } from "../chess/rules.ts";
import { squareName } from "../chess/san.ts";
import { compareNarrowness, type SharpLookup } from "./sharpness.ts";

export interface BookEntry {
  /** key + " " + move */
  id: string;
  /** Position: placement, side to move, castling rights, e.p. square (only if capturable). */
  key: string;
  /** UCI move; castling always written as king takes own rook (as in Chess960). */
  move: string;
  nodes: number;
  depth: number;
  /** Centipawns from the side to move; mates as ±(10000 - moves). */
  score: number;
  /** Net version, e.g. "v11". */
  net: string;
  build: string;
  source: "game" | "analysis" | "seed";
  /** ms since 1970 */
  date: number;
}

export const BOOK_MAX_MOVE = 20; // positions up to move 20
export const BOOK_SPREAD_CP = 10; // moves this close to the best are chosen at random ...
export const BOOK_SPREAD_OPENING_CP = 30; // ... and this close up to move 5, for varied openings
export const BOOK_SPREAD_OPENING_MOVES = 5;
// Entries count from half the planned nodes on: a book move is played at once, which saves the
// whole search for later moves, and twice the nodes rarely changes the move.
export const BOOK_NODE_TOLERANCE = 0.5;

/** A move as the book writes it: castling as king takes own rook in both variants. */
export function bookMoveName(m: LegalMove): string {
  return m.castle ? squareName(m.from) + squareName(m.rook) : m.uci;
}

export function bookKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/** Is this FEN a starting position (standard or Chess960) with White to move? */
export function isStartPosition(fen: string): boolean {
  const [placement, side, castling, ep, , full] = fen.split(" ");
  const rows = placement.split("/");
  if (rows.length !== 8 || side !== "w" || ep !== "-" || (full ?? "1") !== "1") return false;
  if (rows[1] !== "pppppppp" || rows[6] !== "PPPPPPPP" || rows.slice(2, 6).some((r) => r !== "8")) return false;
  const back = rows[7];
  if (rows[0] !== back.toLowerCase() || !/^[RNBQK]{8}$/.test(back)) return false;
  const count = (c: string) => back.split(c).length - 1;
  const bishops = [...back].flatMap((c, i) => (c === "B" ? [i % 2] : []));
  const k = back.indexOf("K");
  const rooks = [...back].flatMap((c, i) => (c === "R" ? [i] : []));
  return (
    count("K") === 1 &&
    count("Q") === 1 &&
    count("R") === 2 &&
    count("N") === 2 &&
    bishops.length === 2 &&
    bishops[0] !== bishops[1] &&
    rooks[0] < k &&
    k < rooks[1] &&
    castling.length === 4
  );
}

/** Fullmove number of a FEN. */
export function moveNumber(fen: string): number {
  return Number(fen.split(" ")[5] ?? 1);
}

/** How the engine picks among its book moves (the "Engine's openings" choice of a new game). */
export type OpeningStyle = "varied" | "sharp" | "strongest";

/** The book moves the engine may play in this style (it picks one of them at random).
 *  `varied`: the moves within BOOK_SPREAD_OPENING_CP of the best up to move
 *  BOOK_SPREAD_OPENING_MOVES, within BOOK_SPREAD_CP later. `strongest`: only the best-scored
 *  moves. `sharp`: among the moves within BOOK_SPREAD_OPENING_CP of the best (at every move),
 *  the ones that leave the opponent the narrowest path (positions without a sharpness count as
 *  robust). Used for games and for the book explorer alike. */
export function bookCandidates(entries: BookEntry[], move: number, style: OpeningStyle, sharp?: SharpLookup): BookEntry[] {
  if (!entries.length) return [];
  const best = Math.max(...entries.map((e) => e.score));
  if (style === "sharp" && sharp) {
    const near = entries.filter((e) => e.score >= best - BOOK_SPREAD_OPENING_CP);
    const narrowest = near.reduce((a, b) => (compareNarrowness(sharp(b), sharp(a)) < 0 ? b : a));
    return near.filter((e) => compareNarrowness(sharp(e), sharp(narrowest)) === 0);
  }
  const spread = style === "strongest" ? 0 : move <= BOOK_SPREAD_OPENING_MOVES ? BOOK_SPREAD_OPENING_CP : BOOK_SPREAD_CP;
  return entries.filter((e) => e.score >= best - spread);
}

/** Book move for a search of `budget` nodes at move `move`, or null. `random` in [0, 1).
 *  Only moves searched with at least BOOK_NODE_TOLERANCE of the budget count; among them
 *  `bookCandidates` decides (`sharp` given: the sharp style, else `strongest` or varied). */
export function chooseBookMove(
  entries: BookEntry[],
  budget: number,
  move = 1,
  random = Math.random(),
  strongest = false,
  sharp?: SharpLookup,
): BookEntry | null {
  const deep = entries.filter((e) => e.nodes >= budget * BOOK_NODE_TOLERANCE);
  const near = bookCandidates(deep, move, sharp ? "sharp" : strongest ? "strongest" : "varied", sharp);
  return near.length ? near[Math.floor(random * near.length)] : null;
}

/** The entry to store for a new search result, given the existing entry for the same move. */
export function shouldStore(existing: BookEntry | undefined, fresh: BookEntry): boolean {
  return !existing || fresh.nodes > existing.nodes;
}

/** Engine score (side to move) as stored in the book. */
export function bookScore(score: { cp: number } | { mate: number }): number {
  if ("mate" in score) return score.mate > 0 ? 10000 - score.mate : -10000 - score.mate;
  return score.cp;
}

/** Checks one entry read from a file. */
export function isBookEntry(x: unknown): x is BookEntry {
  const e = x as BookEntry;
  return (
    typeof e === "object" &&
    e !== null &&
    typeof e.key === "string" &&
    e.key.split(" ").length === 4 &&
    typeof e.move === "string" &&
    /^[a-h][1-8][a-h][1-8][nbrq]?$/.test(e.move) &&
    typeof e.nodes === "number" &&
    typeof e.score === "number" &&
    e.id === e.key + " " + e.move
  );
}

export const BOOK_FILE_FORMAT = "dark-c-helmet-book";
