// Start position cards: the data of one Chess960 start position (made by
// tools/start-cards/run.py, served as public/start-cards/<n>.json) and the short texts the
// card shows. The texts are made here, from the numbers, so they can be reworded without
// analysing the positions again.

export interface CastleStats {
  short: number;
  long: number;
  none: number;
  /** Average move number of castling, null if nobody castled. */
  avgMove: number | null;
}

export interface PieceStats {
  /** Start square, e.g. "b1" (White) or "b8" (Black). */
  square: string;
  color: "w" | "b";
  piece: "Q" | "R" | "B" | "N";
  /** Average move number of its first move, null if it never moved. */
  avgMove: number | null;
  /** Games in which it was still at home after move 15 (%). */
  latePct: number;
}

export interface StartCard {
  n: number;
  /** White's back rank, a to h, e.g. "BBQNNRKR". */
  code: string;
  fen: string;
  version: number;
  engine: string;
  made: string;
  /** The engine's best three first moves for White; cp from White's view. */
  first: { san: string; uci: string; cp: number; line: string }[];
  /** White's pawns with no defender in the start position. */
  loosePawns: string[];
  /** White's pieces in the way of castling (squares). */
  castleBlockers: { short: string[]; long: string[] };
  games: number;
  results: { white: number; draw: number; black: number };
  avgMoves: number | null;
  castle: { white: CastleStats; black: CastleStats };
  pieces: PieceStats[];
}

const PIECE_NAME = { Q: "queen", R: "rook", B: "bishop", N: "knight", K: "king" } as const;

const pct = (n: number, of: number) => (of ? Math.round((100 * n) / of) : 0);

/** "a", "a and b", "a, b and c" */
function list(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The piece on a White back-rank square, e.g. "the queen on g1". */
function pieceOn(card: StartCard, square: string): string {
  const p = card.code[square.charCodeAt(0) - 97] as keyof typeof PIECE_NAME;
  return `the ${PIECE_NAME[p]} on ${square}`;
}

/** White pieces (not rooks: they always come out late) that are often still at home after
 *  move 15, slowest first. */
export function slowPieces(card: StartCard, minPct = 40): PieceStats[] {
  return card.pieces
    .filter((p) => p.color === "w" && p.piece !== "R" && p.latePct >= minPct)
    .sort((a, b) => b.latePct - a.latePct)
    .slice(0, 2);
}

/** The castling sentence: how the engines castled in their games. */
export function castlingText(card: StartCard): string {
  const both = (k: "short" | "long" | "none") => card.castle.white[k] + card.castle.black[k];
  const all = 2 * card.games;
  const short = pct(both("short"), all);
  const long = pct(both("long"), all);
  const none = pct(both("none"), all);
  const moves = [card.castle.white.avgMove, card.castle.black.avgMove].filter((m): m is number => m !== null);
  const when = moves.length ? `, around move ${Math.round(moves.reduce((a, b) => a + b, 0) / moves.length)}` : "";
  if (short >= 80) return `In the engine's games both sides nearly always castled short${when}.`;
  if (long >= 80) return `In the engine's games both sides nearly always castled long${when}.`;
  if (none >= 40) return `Often nobody castled (${none}% of the time).`;
  return `The engines castled both ways: short ${short}%, long ${long}%, not at all ${none}%.`;
}

/** What stands in the way of castling (from the start position). */
export function blockersText(card: StartCard): string {
  const k = card.code.indexOf("K");
  const sideText = (side: "short" | "long") => {
    const target = side === "short" ? 6 : 2;
    const blockers = card.castleBlockers[side];
    const named = list(blockers.map((s) => pieceOn(card, s)));
    if (k === target)
      return `The king already stands on ${"abcdefgh"[k]}1: ${side} castling only moves the rook` +
        (blockers.length ? `, once ${named} is out of the way.` : ".");
    if (!blockers.length) return `${side === "short" ? "Short" : "Long"} castling is possible at once.`;
    return `${side === "short" ? "Short" : "Long"} castling has to wait for ${named}.`;
  };
  return `${sideText("short")} ${sideText("long")}`;
}

/** The short points of the card, most telling first. */
export function cardPoints(card: StartCard): string[] {
  const points: string[] = [];
  points.push(`${blockersText(card)} ${castlingText(card)}`);
  for (const p of slowPieces(card)) {
    points.push(
      `${pieceOn(card, p.square).replace(/^t/, "T")} is slow to get out: still at home after move 15 in ${p.latePct}% of games.`,
    );
  }
  if (card.loosePawns.length === 1) points.push(`The ${card.loosePawns[0]} pawn has no defender at the start.`);
  else if (card.loosePawns.length > 1) points.push(`The ${list(card.loosePawns)} pawns have no defenders at the start.`);
  const { white, draw, black } = card.results;
  const drawPct = pct(draw, card.games);
  if (drawPct >= 80) points.push(`A quiet position: ${draw} of ${card.games} engine games were drawn.`);
  else if (drawPct <= 55) points.push(`A sharp position: only ${draw} of ${card.games} engine games were drawn.`);
  if (Math.abs(white - black) >= Math.max(4, Math.round(card.games * 0.15))) {
    points.push(`${white > black ? "White" : "Black"} won more often: ${Math.max(white, black)} games to ${Math.min(white, black)}.`);
  }
  return points;
}

/** An evaluation in pawns, e.g. "+0.1". */
export function pawns(cp: number): string {
  const v = Math.round(cp / 10) / 10;
  return v > 0 ? `+${v.toFixed(1)}` : v < 0 ? v.toFixed(1) : "0.0";
}
