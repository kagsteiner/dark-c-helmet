// The analyses kept on this device: each one is saved under its own key as the player works,
// and the one last open comes back on the next visit.
import { load, loadAll, removeAll, save } from "../storage.ts";
import type { EngineReview, MoveMark, Origin, PosMark, Score } from "./tree.ts";

const PREFIX = "grid-analysis:";
const CURRENT = "grid-current";
/** The single tree of the first prototype, taken over once. */
const OLD_KEY = "analysis-grid";

export interface SavedNode {
  uci: string | null;
  score: Score | null;
  analysed: 0 | 1 | 2;
  depth: number;
  origin: Origin;
  attention?: boolean;
  comment?: string;
  moveMark?: MoveMark | null;
  posMark?: PosMark | null;
  expanded: boolean;
  children: SavedNode[];
  /** A folded engine line. */
  ghost?: { ucis: string[]; score: Score | null; depth?: number };
  /** Hidden by the player (drawn as the end of its line). */
  hidden?: boolean;
  /** Marked "not needed" (a cutoff by hand). */
  cut?: boolean;
  /** First prototype. */
  toCheck?: boolean;
  /** The review's mark for a move played in the game. */
  engineMark?: MoveMark;
  /** Added by the review. */
  review?: boolean;
  /** What the review saw at a move it marked. */
  engineReview?: EngineReview;
  /** First review version (2026-12-02): the better move only. */
  engineBest?: string;
}

export interface Analysis {
  id: string;
  name: string;
  /** ms since 1970 */
  updated: number;
  fen: string;
  chess960: boolean;
  tree: SavedNode;
  /** Number of boards, for the list. */
  boards: number;
  /** Shown with Black at the bottom. */
  flipped?: boolean;
  /** The engine is switched on for this analysis (missing: off). */
  engineOn?: boolean;
  /** The player's own analysis: no engine, no computed hints. Since document kinds: a game that
   *  goes on (kind "game", not over). */
  locked?: boolean;
  /** An opening study (the engine is a tool) or a correspondence game (its moves are the main
   *  line; no engine until the game is over). Missing: from before, see kindOf. */
  kind?: AnalysisKind;
  /** A game: plies of the main line that were played in it. */
  played?: number;
  /** A game: it is over, so the engine may review it. */
  over?: boolean;
  /** A game: the engine reviewed it (seconds per position, moves reviewed). */
  reviewed?: { seconds: number; plies: number };
  /** The game against the engine this analysis belongs to (correspondence with odds): the
   *  game's moves are its main line, and it stays locked while the game goes on. */
  game?: string;
}

export type AnalysisKind = "study" | "game";

/** The kind of an analysis, also of one saved before kinds: linked to a game or locked → a game
 *  (still going on if it was locked), otherwise a study. */
export function kindOf(a: Analysis): { kind: AnalysisKind; over: boolean } {
  const kind = a.kind ?? (a.game || a.locked ? "game" : "study");
  return { kind, over: kind === "game" && (a.over ?? !a.locked) };
}

export function newId(): string {
  return Date.now().toString(36).padStart(9, "0") + Math.random().toString(36).slice(2, 8).padEnd(6, "0");
}

export async function listAnalyses(): Promise<Analysis[]> {
  const all = await loadAll<Analysis>(PREFIX);
  return all.sort((a, b) => b.updated - a.updated);
}

export function saveAnalysis(a: Analysis): Promise<void> {
  return Promise.all([save(PREFIX + a.id, a), save(CURRENT, a.id)]).then(() => {});
}

export function deleteAnalysis(id: string): Promise<void> {
  return removeAll(PREFIX + id);
}

/** The analysis open last time (or the first prototype's tree), if any. */
export async function currentAnalysis(): Promise<Analysis | null> {
  const id = await load<string>(CURRENT);
  if (id) {
    const a = await load<Analysis>(PREFIX + id);
    if (a) return a;
  }
  const old = await load<{ fen: string; chess960: boolean; tree: SavedNode }>(OLD_KEY);
  if (old) {
    const a: Analysis = { id: newId(), name: "First analysis", updated: Date.now(), boards: 0, ...old };
    await saveAnalysis(a);
    await save(OLD_KEY, undefined);
    return a;
  }
  return null;
}
