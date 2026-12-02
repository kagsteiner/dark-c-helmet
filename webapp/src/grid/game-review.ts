// The review of a finished correspondence game (tested in Node): the engine's marks for the
// moves played, from one evaluation per position of the game. They are kept apart from the
// player's own marks, which the review never changes.
import { classify, MARK_SYMBOL, whiteCp } from "../analysis/review.ts";
import type { GameState } from "../chess/rules.ts";
import type { MoveMark, Score } from "./tree.ts";

/** Seconds per position the review can take. */
export const REVIEW_SECONDS = [1, 3, 10, 30] as const;

/** A position of the game as White's centipawns: the engine's score, or the end of the game
 *  (mate: the side to move lost; any other end: a draw). Null: not known. */
export function reviewCp(state: GameState, whiteToMove: boolean, score: Score | null): number | null {
  if (state === "checkmate") return whiteToMove ? -10000 : 10000;
  if (state !== "ongoing") return 0;
  return score ? whiteCp(score, true) : null; // the grid's scores are White's already
}

/** The engine's mark for each move: marks[i] for the move from position i to i + 1. A move
 *  next to an unknown position gets none. */
export function reviewMarks(cps: (number | null)[], whiteToMove: boolean[]): (MoveMark | null)[] {
  const marks: (MoveMark | null)[] = [];
  for (let i = 0; i + 1 < cps.length; i++) {
    const before = cps[i];
    const after = cps[i + 1];
    const m = before === null || after === null ? null : classify(before, after, whiteToMove[i]);
    marks.push(m ? (MARK_SYMBOL[m] as MoveMark) : null);
  }
  return marks;
}

/** The marks for which the review adds the better move as a line of its own. */
export function wantsCorrection(m: MoveMark | null): boolean {
  return m === "?" || m === "??";
}
