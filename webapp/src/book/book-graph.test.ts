import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { START_FEN } from "../chess/game.ts";
import { Rules } from "../chess/rules.ts";
import { BookGraph, effortShare, formatWhiteScore, surprises, walk } from "./book-graph.ts";
import { bookKey, type BookEntry } from "./book-logic.ts";
import { newNamePart, nameParts, parseOpening, type OpeningName } from "./opening-names.ts";
import type { Sharpness } from "./sharpness.ts";

const rules = await Rules.load(pathToFileURL("public/engine/").href, readFileSync("public/engine/dh-rules.wasm"));
const play = (fen: string, move: string) => (rules.setFen(fen, true) && rules.play(move) ? rules.fen() : null);
const fenAfter = (line: string[]) => line.reduce((f, m) => play(f, m)!, START_FEN);
const keyAfter = (line: string[]) => bookKey(fenAfter(line));

// A small book: scores are for the side to move, as the book stores them.
function book(spec: [string[], string, number, number?][]): Map<string, BookEntry[]> {
  const map = new Map<string, BookEntry[]>();
  for (const [line, move, score, nodes = 1e7] of spec) {
    const key = keyAfter(line);
    const e: BookEntry = { id: key + " " + move, key, move, nodes, depth: 20, score, net: "v12", build: "t", source: "seed", date: 0 };
    map.set(key, [...(map.get(key) ?? []), e]);
  }
  return map;
}

const entries = book([
  [[], "e2e4", 30],
  [[], "d2d4", 25, 5e6],
  [[], "h2h4", -80],
  [["e2e4"], "e7e6", -30],
  [["e2e4"], "c7c5", -35],
  [["e2e4", "e7e6"], "d2d4", 30],
  [["d2d4"], "e7e6", -20],
  [["d2d4", "e7e6"], "e2e4", 30], // transposes to 1.e4 e6 2.d4
  [["e2e4", "e7e6", "d2d4"], "d7d5", -30],
  [["e2e4", "e7e6", "d2d4", "d7d5"], "b1c3", 30],
  [["e2e4", "e7e6", "d2d4", "d7d5"], "e4e5", 25, 5e7],
]);

const name = (s: string): OpeningName => parseOpening("C00|" + s);
const names = new Map<string, OpeningName>([
  [keyAfter(["e2e4"]), name("King's Pawn Game")],
  [keyAfter(["e2e4", "e7e6"]), name("French Defense")],
  [keyAfter(["e2e4", "e7e6", "d2d4", "d7d5"]), name("French Defense: Normal Variation")],
  [keyAfter(["e2e4", "e7e6", "d2d4", "d7d5", "b1c3"]), name("French Defense: Paulsen Variation")],
]);

function graph(sharp: Map<string, Sharpness> = new Map()): BookGraph {
  const g = new BookGraph(START_FEN, { entries, play, sharpness: (k) => sharp.get(k), names });
  while (!g.grow(100));
  return g;
}

test("book graph: moves best first, with the engine's styles as in a game", () => {
  const g = graph();
  const moves = g.movesOf(g.root, "all");
  assert.deepEqual(moves.map((m) => m.entry.move), ["e2e4", "d2d4", "h2h4"]);
  assert.deepEqual(moves.map((m) => [m.strongest, m.varied, m.dubious]), [[true, true, false], [false, true, false], [false, false, true]]);
  assert.deepEqual(g.movesOf(g.root, "varied").map((m) => m.entry.move), ["e2e4", "d2d4"]);
  assert.deepEqual(g.movesOf(g.root, "strongest").map((m) => m.entry.move), ["e2e4"]);
  // Without any sharpness all moves count as robust: the sharp style keeps all near-best ones.
  assert.deepEqual(g.movesOf(g.root, "sharp").map((m) => m.entry.move), ["e2e4", "d2d4"]);
  // Black's moves: scores shown from White's side.
  assert.deepEqual(g.movesOf(keyAfter(["e2e4"]), "all").map((m) => m.white), [30, 35]);
});

test("book graph: the sharp style picks the move leaving the narrowest path", () => {
  const g = graph(new Map([[keyAfter(["d2d4"]), { n: 1, gap: 120, legal: 20 }]]));
  assert.deepEqual(g.movesOf(g.root, "sharp").map((m) => m.entry.move), ["d2d4"]);
  assert.equal(g.movesOf(g.root, "all")[1].sharpness?.n, 1);
});

test("book graph: later than move 5 only moves within 0.1 pawns are varied", () => {
  const g = graph();
  const french = keyAfter(["e2e4", "e7e6", "d2d4", "d7d5"]);
  // Move 3: still the wide opening spread, so both moves are varied.
  assert.deepEqual(g.movesOf(french, "varied").map((m) => m.entry.move), ["b1c3", "e4e5"]);
});

test("book graph: a transposition is one position", () => {
  const g = graph();
  assert.equal(keyAfter(["d2d4", "e7e6", "e2e4"]), keyAfter(["e2e4", "e7e6", "d2d4"]));
  // e4, d4, h4, e4 e6, e4 c5, d4 e6, French after 2.d4 (once), 2... d5, Nc3, e5.
  assert.equal(g.countBelow(g.root), 10);
  assert.equal(g.countBelow(keyAfter(["d2d4"])), 5);
});

test("book graph: lines, walking a line, leaving named theory, surprises", () => {
  const g = graph();
  const french = keyAfter(["e2e4", "e7e6", "d2d4", "d7d5"]);
  assert.deepEqual(g.lineTo(french), ["e2e4", "e7e6", "d2d4", "d7d5"]);
  assert.equal(walk(g, ["e2e4", "e7e6", "x"]).length, 3);
  const [nc3, e5] = g.movesOf(french, "all");
  assert.equal(g.leavesTheory(french, nc3), false);
  assert.equal(g.leavesTheory(french, e5), true);
  assert.equal(g.inTheory(keyAfter(["d2d4"])), true); // the French follows by transposition
  assert.equal(g.inTheory(keyAfter(["e2e4", "c7c5"])), false);
  // Both hold (within the spread, not the best) and leave theory; the earlier one first.
  const s = surprises(g).map((x) => x.line.join(" "));
  assert.deepEqual(s, ["e2e4 c7c5", "e2e4 e7e6 d2d4 d7d5 e4e5"]);
});

test("opening names: levels and what a name adds", () => {
  assert.deepEqual(nameParts("Sicilian Defense: Alapin Variation, Barmen Defense"), ["Sicilian Defense", "Alapin Variation", "Barmen Defense"]);
  assert.deepEqual(nameParts("Sicilian Defense"), ["Sicilian Defense"]);
  const a = parseOpening("B22|Sicilian Defense: Alapin Variation");
  assert.equal(a.eco, "B22");
  assert.equal(newNamePart(null, a), "Sicilian Defense: Alapin Variation");
  assert.equal(newNamePart(name("Sicilian Defense"), a), "Alapin Variation");
  assert.equal(newNamePart(a, parseOpening("B22|Sicilian Defense: Alapin Variation, Barmen Defense")), "Barmen Defense");
  assert.equal(newNamePart(a, a), null);
  assert.equal(newNamePart(a, name("French Defense")), "French Defense");
  assert.equal(newNamePart(a, name("Sicilian Defense: Smith-Morra Gambit")), "Smith-Morra Gambit");
});

test("score and effort for display", () => {
  assert.equal(formatWhiteScore(35), "+0.35");
  assert.equal(formatWhiteScore(-120), "−1.20");
  assert.equal(formatWhiteScore(9997), "#3");
  assert.equal(effortShare(1e5), 0);
  assert.equal(effortShare(1e9), 1);
  assert.equal(effortShare(1e7), 0.5);
});

test("book graph: a named position's line keeps to its opening's move order", () => {
  // 1. d4 e6 2. e4 is found first (d4 before e4 in a book where d4 scores higher) ...
  const e = book([
    [[], "d2d4", 40],
    [[], "e2e4", 30],
    [["d2d4"], "e7e6", -20],
    [["e2e4"], "e7e6", -30],
    [["d2d4", "e7e6"], "e2e4", 30],
    [["e2e4", "e7e6"], "d2d4", 30],
  ]);
  const nm = new Map<string, OpeningName>([
    [keyAfter(["d2d4"]), name("Queen's Pawn Game")],
    [keyAfter(["e2e4", "e7e6"]), name("French Defense")],
    [keyAfter(["e2e4", "e7e6", "d2d4"]), name("French Defense: Normal Variation")],
  ]);
  const g = new BookGraph(START_FEN, { entries: e, play, sharpness: () => undefined, names: nm });
  while (!g.grow(100));
  // ... but the French is reached the French way.
  assert.deepEqual(g.lineTo(keyAfter(["e2e4", "e7e6", "d2d4"])), ["e2e4", "e7e6", "d2d4"]);
});
