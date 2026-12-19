// The analysis tree of the grid view and its layout: columns are plies from the root, rows
// are lines. A node's first child continues its row; every other child starts a new row
// below, beginning in the next column (like a subway map).
import type { GameState } from "../chess/rules.ts";

/** From White's point of view: centipawns, or mate in N moves (positive: White mates). */
export type Score = { cp: number } | { mate: number };

export type Origin = "seed" | "user" | "engine";

/** The player's mark for the move that led to a position. */
export const MOVE_MARKS = ["!!", "!", "!?", "?!", "?", "??"] as const;
export type MoveMark = (typeof MOVE_MARKS)[number];
export const MOVE_MARK_NAG: Record<MoveMark, number> = { "!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6 };
export const MOVE_MARK_TITLE: Record<MoveMark, string> = {
  "!!": "brilliant move", "!": "good move", "!?": "interesting move", "?!": "dubious move", "?": "mistake", "??": "blunder",
};

/** The player's assessment of a position, from White's point of view. */
export const POS_MARKS = ["++", "+", "+/-", "0", "-/+", "-", "--", "∞"] as const;
export type PosMark = (typeof POS_MARKS)[number];
export const POS_MARK_NAG: Record<PosMark, number> = {
  "++": 18, "+": 16, "+/-": 14, "0": 10, "-/+": 15, "-": 17, "--": 19, "∞": 13,
};
export const POS_MARK_TITLE: Record<PosMark, string> = {
  "++": "White is winning", "+": "White is clearly better", "+/-": "White is slightly better", "0": "equal",
  "-/+": "Black is slightly better", "-": "Black is clearly better", "--": "Black is winning", "∞": "unclear",
};
/** Bar length for the player's own assessment (when the engine is off). */
export const POS_MARK_BAR: Record<PosMark, number> = {
  "++": 1, "+": 0.66, "+/-": 0.33, "0": 0, "-/+": -0.33, "-": -0.66, "--": -1, "∞": 0,
};
/** Order of the marks for backing them up (higher is better for White); "unclear" has none. */
const POS_MARK_ORDER: Partial<Record<PosMark, number>> = { "++": 3, "+": 2, "+/-": 1, "0": 0, "-/+": -1, "-": -2, "--": -3 };

/** An engine line added with a suggestion, still folded: only its final position is drawn
 *  (faded, dashed). It keeps the line it was added with and unfolds only on request. */
export interface Ghost {
  ucis: string[];
  /** The moves in SAN with numbers, for the tooltip. */
  text: string;
  /** The final position. */
  fen: string;
  san: string;
  moveNo: string;
  lastMove: [number, number] | null;
  state: GameState;
  /** The engine's evaluation when the line was added. */
  score: Score | null;
  /** The search depth behind the line's first move (one less per move after it); 0 unknown. */
  depth: number;
}

export interface GNode {
  id: number;
  /** The move that led here (null for the root). */
  uci: string | null;
  san: string;
  /** e.g. "5." or "5…" */
  moveNo: string;
  fen: string;
  /** Column: plies from the root. */
  ply: number;
  parent: GNode | null;
  children: GNode[];
  state: GameState;
  lastMove: [number, number] | null;
  score: Score | null;
  /** 0 not analysed, 1 quick look, 2 deep. */
  analysed: 0 | 1 | 2;
  depth: number;
  origin: Origin;
  /** Marked by the player: this position needs attention (a coloured border). With the
   *  engine on, it also gets a deep search. */
  attention: boolean;
  comment: string;
  moveMark: MoveMark | null;
  posMark: PosMark | null;
  /** Alternatives (children after the first) shown as rows. */
  expanded: boolean;
  /** A folded engine line after this position. */
  ghost: Ghost | null;
  /** What the opponent threatens (engine, null move): undefined not looked at yet, null none. */
  threat?: Threat | null;
  /** Hidden by the player: this position and everything after it are drawn as one small
   *  board, the end of its line. */
  hidden?: boolean;
  /** Marked "not needed" by the player (a cutoff by hand): the move is not worth analysing,
   *  because another move already settles the position. The marks before it leave it out. */
  cut?: boolean;
  /** The review's mark for a move played in the game (kept apart from the player's). */
  engineMark?: MoveMark | null;
  /** Added by the review: the better move instead of a mistake ("Clear review" removes it). */
  review?: boolean;
  /** What the review saw at a move it marked: the evaluations before and after it, and the
   *  engine's line from the position before (its first move is the better move). */
  engineReview?: EngineReview;
}

export interface EngineReview {
  before: Score | null;
  after: Score | null;
  /** The engine's line from the position before the move (uci). */
  line: string[];
  depth: number;
}

export interface Threat {
  from: number;
  to: number;
  /** The threatened line in SAN, with move numbers. */
  text: string;
  /** Mate in N for the opponent, or null. */
  mate: number | null;
  /** What the threatened line wins, in words ("wins a rook and a pawn"); null for a mate. */
  win: string | null;
}

export interface Cell {
  node: GNode;
  row: number;
  col: number;
  /** This cell is `node`'s ghost (its folded engine line), not the node. */
  ghost?: true;
  /** `node` is hidden: this cell stands for it and everything after it. */
  folded?: true;
}

/** Alternatives shown by a node's badge: other children, and a ghost beside real children
 *  (when ghosts are shown). */
export function alternatives(n: GNode, ghosts = true): number {
  return Math.max(0, n.children.length - 1) + (ghosts && n.ghost && n.children.length ? 1 : 0);
}

export interface Row {
  row: number;
  startCol: number;
  /** The board this row branches from (null for the first row). */
  from: Cell | null;
}

export interface Layout {
  cells: Cell[];
  rows: Row[];
  cols: number;
}

/** `ghosts`: false leaves folded engine lines out (a locked analysis). */
export function layout(root: GNode, ghosts = true): Layout {
  const cells: Cell[] = [];
  const rows: Row[] = [];
  let cols = 0;
  const emit = (start: GNode, from: Cell | null) => {
    const row = rows.length;
    rows.push({ row, startCol: start.ply, from });
    const line: Cell[] = [];
    for (let n: GNode = start; ; n = n.children[0]) {
      if (n.hidden) {
        // A hidden line ends the row: one small board for all of it.
        cells.push({ node: n, row, col: n.ply, folded: true });
        cols = Math.max(cols, n.ply + 1);
        break;
      }
      const c = { node: n, row, col: n.ply };
      cells.push(c);
      line.push(c);
      cols = Math.max(cols, n.ply + 1);
      if (!n.children.length) {
        // A ghost at the end of a row continues it.
        if (ghosts && n.ghost) {
          cells.push({ node: n, row, col: n.ply + 1, ghost: true });
          cols = Math.max(cols, n.ply + 2);
        }
        break;
      }
    }
    // Branches nearest the end of the row first: their connectors never cross other rows.
    for (let i = line.length - 1; i >= 0; i--) {
      const c = line[i];
      if (!c.node.expanded) continue;
      // A ghost beside real children gets a row of its own, like an alternative.
      if (ghosts && c.node.ghost && c.node.children.length) {
        const r = rows.length;
        rows.push({ row: r, startCol: c.node.ply + 1, from: c });
        cells.push({ node: c.node, row: r, col: c.node.ply + 1, ghost: true });
        cols = Math.max(cols, c.node.ply + 2);
      }
      for (const alt of c.node.children.slice(1)) emit(alt, c);
    }
  };
  emit(root, null);
  return { cells, rows, cols };
}

/** What a hidden line holds: its end (along the first moves), how many moves lead there, and
 *  how many lines branch off on the way (the "+N" of every board on it, added up). */
export function hiddenLine(n: GNode, ghosts = true): { end: GNode; plies: number; branches: number } {
  let end = n;
  let plies = 1;
  let branches = alternatives(n, ghosts);
  while (end.children.length) {
    end = end.children[0];
    plies++;
    branches += alternatives(end, ghosts);
  }
  return { end, plies, branches };
}

/** The board that "make main line" moves up for `n`: the nearest one on the way back from
 *  `n` (itself included) that is not its parent's first child, i.e. where `n`'s line branches
 *  off. Null when `n` is on the main line from the start. */
export function branchPoint(n: GNode): GNode | null {
  for (let p = n; p.parent; p = p.parent) if (p.parent.children[0] !== p) return p;
  return null;
}

/** Makes sure `n` has a board in the grid: the lines on the way to it are no longer hidden, and
 *  the alternatives are shown where its line branches off. Other collapsed lines stay so.
 *  True when something changed. */
export function showInGrid(n: GNode): boolean {
  let changed = false;
  for (let p: GNode | null = n; p; p = p.parent) {
    if (p.hidden) {
      p.hidden = false;
      changed = true;
    }
    if (p.parent && !p.parent.expanded && p.parent.children[0] !== p) {
      p.parent.expanded = true;
      changed = true;
    }
  }
  return changed;
}

export function walk(n: GNode, f: (n: GNode) => void): void {
  f(n);
  for (const c of n.children) walk(c, f);
}

/** The position without the move counters: pieces, side to move, castling rights and the
 *  en-passant square (the rules module writes it only when a capture there is possible). */
export function positionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

/** Transpositions: for each board, the other boards in the tree with the same position, in
 *  tree order. A board earlier or later on its own line (a repetition) does not count. */
export function transpositions(root: GNode): Map<GNode, GNode[]> {
  const byKey = new Map<string, GNode[]>();
  walk(root, (n) => {
    const k = positionKey(n.fen);
    const list = byKey.get(k);
    if (list) list.push(n);
    else byKey.set(k, [n]);
  });
  const out = new Map<GNode, GNode[]>();
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    for (const n of list) {
      const twins = list.filter((m) => m !== n && !onLine(m, n) && !onLine(n, m));
      if (twins.length) out.set(n, twins);
    }
  }
  return out;
}

/** Evaluation that fills the bar completely (pawns). */
export const BAR_FULL = 8;

/** Bar position from -1 (all black) through 0 (half white, half black) to 1 (all white):
 *  linear, ±8 pawns or a mate fill it. */
export function barFraction(score: Score | null, state: GameState, whiteToMove: boolean): number {
  if (state === "checkmate") return whiteToMove ? -1 : 1;
  if (state !== "ongoing") return 0;
  if (!score) return 0;
  if ("mate" in score) return score.mate > 0 ? 1 : -1;
  return Math.max(-1, Math.min(1, score.cp / (BAR_FULL * 100)));
}

export function scoreText(score: Score | null, state: GameState): string {
  if (state === "checkmate") return "#";
  if (state !== "ongoing") return "½";
  if (!score) return "";
  if ("mate" in score) return (score.mate > 0 ? "+M" : "−M") + Math.abs(score.mate);
  const v = score.cp / 100;
  return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);
}

/** White's point of view from a score of the side to move. */
export function whiteScore(s: { cp: number } | { mate: number }, whiteToMove: boolean): Score {
  const sign = whiteToMove ? 1 : -1;
  return "mate" in s ? { mate: sign * s.mate } : { cp: sign * s.cp };
}

/** For sorting: higher is better for White. */
export function scoreValue(s: Score | null): number {
  if (!s) return 0;
  if ("mate" in s) return s.mate > 0 ? 100000 - s.mate : -100000 - s.mate;
  return s.cp;
}

/** A position's assessment as it follows from the player's marks. */
export interface Assessment {
  /** What the position is worth: the player's own mark, or else the one that follows. */
  mark: PosMark | null;
  /** `mark` is the player's own. */
  own: boolean;
  /** What follows from the lines after it (or from the game's end), whatever the own mark
   *  says; null while some line is open. */
  derived: PosMark | null;
  /** The children the derived value comes from: the best for the side to move (all of them
   *  on a tie). Empty when nothing is derived. */
  best: GNode[];
  /** A board with no moves after it that takes its value from the lines after the same
   *  position elsewhere (a transposition): that board. */
  twin?: GNode;
}

/** Backs up the player's position marks by minimax. A position counts as settled with its
 *  own mark, or when every line after it (folded engine lines and moves marked "not needed"
 *  aside) is settled: then it is worth the best of them for the side to move. Checkmate and stalemate settle themselves. A
 *  position marked "needs attention", or marked unclear, settles nothing above it. */
export function assess(root: GNode): Map<GNode, Assessment> {
  const out = new Map<GNode, Assessment>();
  // Boards by position, for a board with no moves after it: the same position elsewhere may
  // have lines after it, and what follows from them holds here too.
  const byKey = new Map<string, GNode[]>();
  walk(root, (n) => {
    const k = positionKey(n.fen);
    const list = byKey.get(k);
    if (list) list.push(n);
    else byKey.set(k, [n]);
  });
  const busy = new Set<GNode>(); // being worked out: a loop through twins gives nothing
  /** The value passed up: the mark as a number, or null (open). */
  const visit = (n: GNode): number | null => {
    if (out.has(n)) return passUp(n, out.get(n)!);
    busy.add(n);
    const all = n.children.map(visit); // every child, also below an open one
    // Moves marked "not needed" are left out.
    const kids = n.children.filter((c) => !c.cut);
    const values = all.filter((_, i) => !n.children[i].cut);
    let derived: PosMark | null = null;
    let best: GNode[] = [];
    let twin: GNode | undefined;
    if (n.state === "checkmate") derived = n.fen.split(" ")[1] === "w" ? "--" : "++";
    else if (n.state !== "ongoing") derived = "0";
    else if (values.length && values.every((v) => v !== null)) {
      const white = n.fen.split(" ")[1] === "w";
      const v = (white ? Math.max : Math.min)(...(values as number[]));
      best = kids.filter((_, i) => values[i] === v);
      derived = markOf(v);
    } else if (!n.children.length) {
      // No moves after it: the lines after the same position elsewhere.
      for (const t of byKey.get(positionKey(n.fen))!) {
        if (t === n || !t.children.length || busy.has(t) || onLine(t, n) || onLine(n, t)) continue;
        visit(t);
        const d = out.get(t)!.derived;
        if (d) {
          derived = d;
          twin = t;
          break;
        }
      }
    }
    busy.delete(n);
    const mark = n.posMark ?? derived;
    const a: Assessment = { mark, own: !!n.posMark, derived, best, ...(twin ? { twin } : {}) };
    out.set(n, a);
    return passUp(n, a);
  };
  const passUp = (n: GNode, a: Assessment): number | null => (n.attention || !a.mark ? null : POS_MARK_ORDER[a.mark] ?? null);
  visit(root);
  return out;
}

/** `b` is `a` or comes after it on the same line. */
function onLine(a: GNode, b: GNode): boolean {
  for (let p: GNode | null = b; p; p = p.parent) if (p === a) return true;
  return false;
}

/** The other boards with the same position as `n` (not on its own line), in tree order. */
export function twinsOf(root: GNode, n: GNode): GNode[] {
  const k = positionKey(n.fen);
  const out: GNode[] = [];
  walk(root, (m) => {
    if (m !== n && positionKey(m.fen) === k && !onLine(m, n) && !onLine(n, m)) out.push(m);
  });
  return out;
}

/** Sorts the moves from every position whose moves all have a mark (their own, or one that
 *  follows from the lines after them): the best for the side to move first, equal ones in the
 *  order they had. Moves marked "not needed" go last. A position with an open move stays as it
 *  is, and the moves of `fixed` (played in the game) stay first. Returns how many positions
 *  changed; with `dry` nothing is moved. */
export function sortByMarks(root: GNode, fixed: ReadonlySet<GNode>, dry = false): number {
  const marks = assess(root);
  const value = (n: GNode): number | undefined => {
    const m = marks.get(n)!.mark;
    return n.attention || !m ? undefined : POS_MARK_ORDER[m];
  };
  let changed = 0;
  walk(root, (n) => {
    const moves = n.children.filter((c) => !c.cut);
    if (n.children.length < 2 || moves.some((c) => value(c) === undefined)) return;
    const sign = n.fen.split(" ")[1] === "w" ? 1 : -1;
    const rank = (c: GNode) => (fixed.has(c) ? 0 : c.cut ? 2 : 1);
    const sorted = [...n.children].sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? sign * (value(b)! - value(a)!) : 0));
    if (sorted.every((c, i) => c === n.children[i])) return;
    changed++;
    if (!dry) n.children = sorted;
  });
  return changed;
}

/** The positions on the line the marks choose, by the move that leads to them: from the top of
 *  each settled part of the tree (a settled position whose parent is open) along the best
 *  moves. Lines the marks refute are left out. */
export function chosenLine(root: GNode, marks: Map<GNode, Assessment>): Set<GNode> {
  const out = new Set<GNode>();
  const follow = (n: GNode) => {
    for (const c of marks.get(n)!.best) {
      out.add(c);
      follow(c);
    }
  };
  walk(root, (n) => {
    if (marks.get(n)!.best.length && !(n.parent && marks.get(n.parent)!.best.length)) follow(n);
  });
  return out;
}

function markOf(v: number): PosMark {
  return (Object.keys(POS_MARK_ORDER) as PosMark[]).find((m) => POS_MARK_ORDER[m] === v)!;
}
