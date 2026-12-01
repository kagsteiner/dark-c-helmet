// The opening book as a graph for the book explorer (Book screen): positions reachable from a
// start position through book moves. The book stores moves per position, so one position can
// be reached by several move orders (a transposition); the graph keeps it once. Without
// storage or rules (tested in Node): the caller gives the entries and a way to play a move.
import { bookCandidates, bookKey, moveNumber, type BookEntry, type OpeningStyle } from "./book-logic.ts";
import type { OpeningName } from "./opening-names.ts";
import type { Sharpness } from "./sharpness.ts";

/** Moves this much worse than the book's best are marked dubious. */
export const DUBIOUS_CP = 100;

/** "all", or only the moves the engine may play in that style. */
export type MoveFilter = "all" | OpeningStyle;

export interface BookMove {
  entry: BookEntry;
  /** FEN after the move. */
  fen: string;
  /** Book key after the move. */
  key: string;
  /** Score from White's side (centipawns; mates as ±(10000 - moves)). */
  white: number;
  /** The engine's choice in each style ("varied" also holds the "strongest" ones). */
  strongest: boolean;
  varied: boolean;
  sharp: boolean;
  dubious: boolean;
  /** Sharpness of the position after the move (the opponent's choice there), if measured. */
  sharpness?: Sharpness;
}

export interface BookPosition {
  key: string;
  fen: string;
  /** Book moves, best first (for the side to move). */
  moves: BookMove[];
  /** Breadth-first discovery: the move that first reached this position (null at the start). */
  parent: { key: string; move: string } | null;
  ply: number;
  /** The opening family (first part of the name) of this position or the last named one
   *  before it on its line, e.g. "Sicilian Defense". */
  family?: string;
}

export interface GraphDeps {
  /** Book entries by key. */
  entries: Map<string, BookEntry[]>;
  /** FEN after playing a book move (king takes own rook for castling), or null if illegal. */
  play(fen: string, move: string): string | null;
  sharpness(key: string): Sharpness | undefined;
  names: Map<string, OpeningName>;
}

export class BookGraph {
  readonly root: string;
  private positions = new Map<string, BookPosition>();
  private queue: string[] = [];
  private below = new Map<string, number>();
  private namedBelow = new Map<string, boolean>();

  private deps: GraphDeps;

  constructor(startFen: string, deps: GraphDeps) {
    this.deps = deps;
    this.root = bookKey(startFen);
    this.positions.set(this.root, { key: this.root, fen: startFen, moves: [], parent: null, ply: 0 });
    this.queue.push(this.root);
    this.expand(this.root);
  }

  /** A known position (reached so far). */
  get(key: string): BookPosition | undefined {
    const p = this.positions.get(key);
    if (p) this.expand(key);
    return p;
  }

  name(key: string): OpeningName | undefined {
    return this.deps.names.get(key);
  }

  /** True once every reachable position is known. */
  get complete(): boolean {
    return this.queue.length === 0;
  }

  /** Discovers up to `budget` more positions (breadth first). Returns true when complete. */
  grow(budget: number): boolean {
    while (this.queue.length && budget-- > 0) this.expand(this.queue.shift()!);
    return this.complete;
  }

  /** Every known position. */
  all(): IterableIterator<BookPosition> {
    return this.positions.values();
  }

  /** The book's moves of a position (computed once). */
  private expanded = new Set<string>();

  private expand(key: string): BookMove[] {
    const p = this.positions.get(key)!;
    if (this.expanded.has(key)) return p.moves;
    this.expanded.add(key);
    if (!this.deps.entries.has(key)) return p.moves;
    const entries = this.deps.entries.get(key)!;
    const white = p.fen.split(" ")[1] === "w";
    const moveNo = moveNumber(p.fen);
    const after = new Map<string, { fen: string; key: string }>();
    for (const e of entries) {
      const fen = this.deps.play(p.fen, e.move);
      if (fen) after.set(e.id, { fen, key: bookKey(fen) });
    }
    const legal = entries.filter((e) => after.has(e.id));
    const sharpOf = (e: BookEntry) => this.deps.sharpness(after.get(e.id)!.key);
    const set = (style: OpeningStyle) => new Set(bookCandidates(legal, moveNo, style, sharpOf));
    const strongest = set("strongest");
    const varied = set("varied");
    const sharp = set("sharp");
    const best = Math.max(...legal.map((e) => e.score));
    p.moves = legal
      .map((e) => ({
        entry: e,
        ...after.get(e.id)!,
        white: white ? e.score : -e.score,
        strongest: strongest.has(e),
        varied: varied.has(e),
        sharp: sharp.has(e),
        dubious: e.score < best - DUBIOUS_CP,
        sharpness: sharpOf(e),
      }))
      .sort((a, b) => b.entry.score - a.entry.score || b.entry.nodes - a.entry.nodes);
    for (const m of p.moves) {
      const known = this.positions.get(m.key);
      const family = this.deps.names.get(m.key)?.parts[0];
      if (!known) {
        this.positions.set(m.key, { key: m.key, fen: m.fen, moves: [], parent: { key, move: m.entry.move }, ply: p.ply + 1, family: family ?? p.family });
        this.queue.push(m.key);
      } else if (family && known.ply === p.ply + 1 && p.family === family && this.positions.get(known.parent!.key)?.family !== family) {
        // Equally short, and within the opening it is named after: the usual move order
        // (1. e4 c5 2. Nf3 rather than 1. Nf3 c5 2. e4 for a Sicilian).
        known.parent = { key, move: m.entry.move };
      }
    }
    return p.moves;
  }

  /** Book moves of a position that pass the filter (best first). */
  movesOf(key: string, filter: MoveFilter): BookMove[] {
    const moves = this.get(key)?.moves ?? [];
    return filter === "all" ? moves : moves.filter((m) => m[filter]);
  }

  /** Distinct book positions after this one (all of them reachable through book moves).
   *  Exact once the graph is complete. */
  countBelow(key: string): number {
    const known = this.below.get(key);
    if (known !== undefined) return known;
    const seen = new Set<string>([key]);
    const stack = [key];
    while (stack.length) {
      for (const m of this.get(stack.pop()!)?.moves ?? []) {
        if (!seen.has(m.key)) {
          seen.add(m.key);
          stack.push(m.key);
        }
      }
    }
    const n = seen.size - 1;
    if (this.complete) this.below.set(key, n);
    return n;
  }

  /** Is this position named, or does a named one follow in the book? */
  inTheory(key: string): boolean {
    const known = this.namedBelow.get(key);
    if (known !== undefined) return known;
    // Depth first with an explicit stack; a position is decided when its moves are.
    const stack: [string, number][] = [[key, 0]];
    const onStack = new Set<string>([key]);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [k, i] = top;
      if (this.deps.names.has(k)) {
        this.namedBelow.set(k, true);
        stack.pop();
        onStack.delete(k);
        continue;
      }
      const moves = this.get(k)?.moves ?? [];
      if (i < moves.length) {
        top[1]++;
        const next = moves[i].key;
        if (!this.namedBelow.has(next) && !onStack.has(next)) {
          stack.push([next, 0]);
          onStack.add(next);
        }
        continue;
      }
      this.namedBelow.set(k, moves.some((m) => this.namedBelow.get(m.key) === true));
      stack.pop();
      onStack.delete(k);
    }
    return this.namedBelow.get(key)!;
  }

  /** Does this move leave named opening theory (a name before it, none after it)? */
  leavesTheory(from: string, m: BookMove): boolean {
    return this.deps.names.size > 0 && this.inTheory(from) && !this.inTheory(m.key);
  }

  /** The moves from the start to a known position (breadth first: a shortest line). */
  lineTo(key: string): string[] {
    const line: string[] = [];
    for (let p = this.positions.get(key); p?.parent; p = this.positions.get(p.parent.key)) line.unshift(p.parent.move);
    return line;
  }
}

/** The position after each move of a line from the start: [start, after 1st, ...]. Stops at a
 *  move the book does not have from there. */
export function walk(graph: BookGraph, line: string[]): BookPosition[] {
  const out: BookPosition[] = [graph.get(graph.root)!];
  for (const move of line) {
    const m = out[out.length - 1].moves.find((x) => x.entry.move === move);
    const next = m && graph.get(m.key);
    if (!next) break;
    out.push(next);
  }
  return out;
}

export interface Surprise {
  /** Line from the start up to and including the move. */
  line: string[];
  from: BookPosition;
  move: BookMove;
}

/** Moves that leave named theory but hold (the engine may play them in the varied style) or
 *  are its sharp choice: earliest first, then the most deeply searched. Needs a complete graph. */
export function surprises(graph: BookGraph, limit = 40): Surprise[] {
  const out: Surprise[] = [];
  for (const p of graph.all()) {
    for (const m of p.moves) {
      if ((m.varied || m.sharp) && !m.strongest && graph.leavesTheory(p.key, m)) {
        out.push({ line: [...graph.lineTo(p.key), m.entry.move], from: p, move: m });
      }
    }
  }
  return out.sort((a, b) => a.from.ply - b.from.ply || b.move.entry.nodes - a.move.entry.nodes).slice(0, limit);
}

/** Score for display from White's side: "+0.35", "−1.20", "#3", "−#5". */
export function formatWhiteScore(s: number): string {
  if (Math.abs(s) > 9000) return `${s < 0 ? "−" : ""}#${10000 - Math.abs(s)}`;
  return (s < 0 ? "−" : "+") + (Math.abs(s) / 100).toFixed(2);
}

/** Search effort as a share of the bar: log scale from 100 thousand to 1 billion nodes. */
export function effortShare(nodes: number): number {
  return Math.max(0, Math.min(1, (Math.log10(Math.max(nodes, 1)) - 5) / 4));
}
