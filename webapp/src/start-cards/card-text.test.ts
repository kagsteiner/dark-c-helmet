import assert from "node:assert/strict";
import { test } from "node:test";
import { blockersText, cardPoints, castlingText, pawns, slowPieces, type StartCard } from "./card-text.ts";

function card(over: Partial<StartCard> = {}): StartCard {
  return {
    n: 0,
    code: "BBQNNRKR",
    fen: "bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w KQkq - 0 1",
    version: 1,
    engine: "test",
    made: "2026-12-06",
    first: [{ san: "Ne3", uci: "d1e3", cp: 14, line: "1. Ne3 b6" }],
    loosePawns: ["e2"],
    castleBlockers: { short: ["f1"], long: ["c1", "d1", "e1"] },
    games: 32,
    results: { white: 4, draw: 22, black: 6 },
    avgMoves: 60,
    castle: {
      white: { short: 20, long: 2, none: 10, avgMove: 12 },
      black: { short: 20, long: 2, none: 10, avgMove: 13 },
    },
    pieces: [
      { square: "b1", color: "w", piece: "B", avgMove: 19, latePct: 60 },
      { square: "a1", color: "w", piece: "B", avgMove: 13, latePct: 35 },
      { square: "f1", color: "w", piece: "R", avgMove: 10, latePct: 90 },
      { square: "b8", color: "b", piece: "B", avgMove: 19, latePct: 70 },
    ],
    ...over,
  };
}

test("a king already on g1 only needs the rook moved for short castling", () => {
  assert.equal(
    blockersText(card()),
    "The king already stands on g1: short castling only moves the rook, once the rook on f1 is out of the way. " +
      "Long castling has to wait for the queen on c1, the knight on d1 and the knight on e1.",
  );
});

test("castling patterns", () => {
  assert.match(castlingText(card()), /castled both ways: short 63%, long 6%, not at all 31%/);
  const allShort = card({ castle: { white: { short: 32, long: 0, none: 0, avgMove: 5 }, black: { short: 31, long: 0, none: 1, avgMove: 6 } } });
  assert.equal(castlingText(allShort), "In the engine's games both sides nearly always castled short, around move 6.");
  const kingsStay = card({ castle: { white: { short: 10, long: 5, none: 17, avgMove: 9 }, black: { short: 10, long: 5, none: 17, avgMove: 9 } } });
  assert.match(castlingText(kingsStay), /Often nobody castled/);
});

test("slow pieces: White only, no rooks, slowest first", () => {
  assert.deepEqual(slowPieces(card()).map((p) => p.square), ["b1"]);
});

test("the points name the slow piece, the loose pawn and a clear result", () => {
  const points = cardPoints(card({ results: { white: 2, draw: 20, black: 10 } }));
  assert.ok(points.includes("The bishop on b1 is slow to get out: still at home after move 15 in 60% of games."));
  assert.ok(points.includes("The e2 pawn has no defender at the start."));
  assert.ok(points.includes("Black won more often: 10 games to 2."));
  assert.ok(!points.some((p) => /quiet|sharp/.test(p)));
  assert.ok(cardPoints(card({ results: { white: 1, draw: 30, black: 1 } })).some((p) => p.startsWith("A quiet position: 30 of 32")));
});

test("evaluations in pawns", () => {
  assert.equal(pawns(14), "+0.1");
  assert.equal(pawns(-26), "-0.3");
  assert.equal(pawns(-4), "0.0");
});
