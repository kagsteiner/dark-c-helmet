import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewCp, reviewMarks, wantsCorrection } from "./game-review.ts";

test("review: positions as White's centipawns, ends of the game included", () => {
  assert.equal(reviewCp("ongoing", true, { cp: 35 }), 35);
  assert.equal(reviewCp("ongoing", false, { cp: -120 }), -120); // already White's view
  assert.ok(reviewCp("ongoing", true, { mate: 3 })! > 9000);
  assert.equal(reviewCp("checkmate", true, null), -10000); // White is mated
  assert.equal(reviewCp("checkmate", false, null), 10000);
  assert.equal(reviewCp("stalemate", true, null), 0);
  assert.equal(reviewCp("ongoing", true, null), null);
});

test("review: a move that throws away a won position is a blunder, for either side", () => {
  // White to move at 0, Black at 1, White at 2.
  const marks = reviewMarks([30, 40, 600, -400], [true, false, true]);
  assert.deepEqual(marks, [null, "??", "??"]);
});

test("review: small losses get no mark, unknown positions none at all", () => {
  assert.deepEqual(reviewMarks([20, 0, null, 50], [true, false, true]), [null, null, null]);
});

test("review: corrections for mistakes and blunders only", () => {
  assert.equal(wantsCorrection("??"), true);
  assert.equal(wantsCorrection("?"), true);
  assert.equal(wantsCorrection("?!"), false);
  assert.equal(wantsCorrection(null), false);
});
