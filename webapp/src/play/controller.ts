// A game against the engine: whose turn it is, engine moves, clocks, undo, hint, evaluation,
// the star, resignation and saving. Lives as long as the app; the Play screen renders it.
import { moveNumber } from "../book/book-logic.ts";
import { bookMove, record } from "../book/book.ts";
import { Game, START_FEN } from "../chess/game.ts";
import type { GameState, Rules } from "../chess/rules.ts";
import { san } from "../chess/san.ts";
import type { Engine, SearchInfo, SearchLimits } from "../engine/engine.ts";
import { load, save } from "../storage.ts";
import { movesBetween } from "../ui/move-input.ts";
import { Clocks, type ClockState, type Side, type TimeControl } from "./clocks.ts";
import { newGameId, outcomeOf, saveRecord, type GameRecord, type Star } from "./history.ts";
import { makeReport, type EvalPoint, type Foresight, type Report } from "./report.ts";

export interface GameSetup {
  startFen: string;
  chess960: boolean;
  /** Chess960 starting position number, if the game started from one. */
  position960?: number;
  /** Chess 960²: Black's starting position number (position960 is White's). */
  black960?: number;
  human: Side;
  tc: TimeControl;
  /** Extra seconds for the player's first move (Chess960 with a clock). */
  firstMoveExtra?: number;
  /** The engine always plays the strongest book move instead of varying (standard chess). */
  strongestOpenings?: boolean;
  /** The engine picks the book move that leaves the human the narrowest path (standard chess). */
  sharpOpenings?: boolean;
  /** The opponent: Dark C. Helmet (default) or a human-like player of a rating band ("1300"),
   *  which uses its whole move time and the book only for its first moves (HUMAN_BOOK_PLIES). */
  humanProfile?: string;
  /** A game with odds (time control "odds"): takebacks that keep the star. */
  takebacks?: number;
}

/** Name shown for the opponent of a game. */
/** The strength the human-like profiles actually play at (calibration, human/README.md). */
const HUMAN_RATING: Record<string, string> = { "1300": "1300", "1600": "1600" };

/** How far into the game a human-like player still plays book moves (half moves from the
 *  start, both sides counted): a 1600 player knows the first moves of common openings. */
const HUMAN_BOOK_PLIES: Record<string, number> = { "1600": 8 };

export function opponentName(setup: GameSetup): string {
  return setup.humanProfile ? `${HUMAN_RATING[setup.humanProfile] ?? setup.humanProfile} Elo player` : "Dark C. Helmet";
}

export type StarLoss = "undo" | "hint" | "evaluation" | "analysis" | "time";

/** Gold: no help and within the time. Silver: over the time, but no help. */
export function starOf(loss: StarLoss | null): Star {
  return loss === null ? "gold" : loss === "time" ? "silver" : null;
}

interface Saved {
  /** Key of the game's record in the history (missing in games saved before it existed). */
  id?: string;
  started?: number;
  setup: GameSetup;
  moves: string[];
  clocks?: ClockState;
  star: StarLoss | null;
  result: string | null;
  lowScores: number;
  /** Takebacks used (games with odds). */
  takebacksUsed?: number;
  engineEval?: { cp: number } | { mate: number } | null;
  evals?: EvalPoint[];
  foresight?: Record<number, Foresight>;
  expected?: Record<number, string>;
  found?: Record<number, boolean>;
}

const SAVE_KEY = "current-game";
const HELP_TIME_MS = 2000; // search time for hint and evaluation
const RESIGN_CP = -1000; // the engine resigns at -10 pawns or worse ...
const RESIGN_MOVES = 4; // ... on this many of its moves in a row
const BOOK_DELAY_MS = 300; // a book move is played after this pause, so both moves can be seen

export const DEFAULT_SETUP: GameSetup = {
  startFen: START_FEN,
  chess960: false,
  human: "w",
  tc: { kind: "game", minutes: 5, increment: 0 },
};

const DRAW_TEXT: Partial<Record<GameState, string>> = {
  stalemate: "Draw by stalemate.",
  threefold: "Draw by threefold repetition.",
  fifty: "Draw by the fifty-move rule.",
  material: "Draw by insufficient material.",
};

/** Score text from White's point of view: "+0.35", "-1.20", "#3", "-#2". */
export function formatScore(info: SearchInfo, whiteToMove: boolean): string {
  const sign = whiteToMove ? 1 : -1;
  if ("mate" in info.score) {
    const m = info.score.mate * sign;
    return (m < 0 ? "-#" : "#") + Math.abs(m);
  }
  const cp = info.score.cp * sign;
  return (cp > 0 ? "+" : cp < 0 ? "-" : "") + (Math.abs(cp) / 100).toFixed(2);
}

export class PlayController {
  private id = newGameId();
  private started = Date.now();
  private recorded = false; // the game is in the history
  setup: GameSetup = DEFAULT_SETUP;
  game: Game;
  clocks: Clocks | null = null;
  star: StarLoss | null = null;
  result: string | null = null;
  thinking = false;
  hint: { from: number; to: number; san: string } | null = null;
  evaluation: string | null = null;
  helping: "hint" | "evaluation" | null = null;
  premove: [number, number] | null = null;
  /** Takebacks used in this game (with odds, the first `setup.takebacks` keep the star). */
  takebacksUsed = 0;
  /** The engine's evaluation after its last search, from the player's point of view. */
  engineEval: { cp: number } | { mate: number } | null = null;
  /** The engine's evaluation after each of its moves, from the player's point of view. */
  evals: EvalPoint[] = [];
  /** Per engine move (ply): whether the player's analysis in the grid foresaw it. */
  foresight: Record<number, Foresight> = {};
  /** Per player move (ply): the move the engine expected as best for the player (the second
   *  move of its line), and whether the player played it. */
  expected: Record<number, string> = {};
  found: Record<number, boolean> = {};
  /** The engine's last move came from the opening book. */
  bookMove = false;
  /** The book knew the engine's last position, but too shallowly for this time control. */
  bookTooShallow = false;
  engine: Engine | null = null;
  /** Starts the human-like opponent of a profile (set by main.ts; loaded when first needed). */
  humanLoader: ((profile: string) => Promise<Engine>) | null = null;
  private human: { profile: string; engine: Promise<Engine> } | null = null;
  private rules: Rules;
  private lowScores = 0;
  private active = false;
  private token = 0; // invalidates results of searches started before the latest change
  private listeners = new Set<() => void>();

  constructor(rules: Rules) {
    this.rules = rules;
    this.game = new Game(rules);
  }

  /** Restores the saved game, if any. */
  async restore(): Promise<void> {
    const saved = await load<Saved>(SAVE_KEY);
    if (!saved) {
      this.start(DEFAULT_SETUP);
      return;
    }
    this.id = saved.id ?? newGameId();
    this.started = saved.started ?? Date.now();
    this.setup = saved.setup;
    this.game = new Game(this.rules, saved.setup.startFen, saved.setup.chess960);
    for (const m of saved.moves) this.game.play(m);
    this.recorded = !!saved.id && (this.game.moves.length >= this.firstHumanPly() || !!saved.result);
    this.clocks = saved.setup.tc.kind === "move" ? null : new Clocks(saved.setup.tc, saved.clocks);
    this.star = saved.star;
    this.result = saved.result;
    this.lowScores = saved.lowScores;
    this.takebacksUsed = saved.takebacksUsed ?? 0;
    this.engineEval = saved.engineEval ?? null;
    this.evals = saved.evals ?? [];
    this.foresight = saved.foresight ?? {};
    this.expected = saved.expected ?? {};
    this.found = saved.found ?? {};
    this.emit();
  }

  /** The key of this game (in the history; a grid analysis made for it refers to it). */
  get gameId(): string {
    return this.id;
  }

  /** The grid judged whether the player's analysis foresaw the engine's move at `ply` (once
   *  per move). */
  noteForesight(ply: number, kind: Foresight): void {
    if (!this.game.moves[ply] || this.foresight[ply]) return;
    this.foresight[ply] = kind;
    this.persist();
    this.emit();
  }

  /** The report card of this game so far. */
  get report(): Report {
    const takebacks = this.odds ? { used: this.takebacksUsed, of: this.setup.takebacks ?? 0 } : null;
    return makeReport(this.game.moves.length, this.evals, this.foresight, takebacks, this.found);
  }

  /** When this game was started (ms since 1970). */
  get startedAt(): number {
    return this.started;
  }

  /** A game with odds against the engine. */
  get odds(): boolean {
    return this.setup.tc.kind === "odds";
  }

  /** Takebacks left that keep the star (games with odds), else null. */
  get takebacksLeft(): number | null {
    return this.odds ? Math.max(0, (this.setup.takebacks ?? 0) - this.takebacksUsed) : null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Re-renders views (for state kept outside the controller, e.g. engine loading). */
  refresh(): void {
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  private persist(): void {
    this.recordGame();
    save(SAVE_KEY, {
      id: this.id,
      started: this.started,
      setup: this.setup,
      moves: this.game.moves.map((m) => m.uci),
      clocks: this.clocks?.snapshot(),
      star: this.star,
      result: this.result,
      lowScores: this.lowScores,
      takebacksUsed: this.takebacksUsed,
      engineEval: this.engineEval,
      evals: this.evals,
      foresight: this.foresight,
      expected: this.expected,
      found: this.found,
    } satisfies Saved);
  }

  /** Writes the game to the history once the player has made a move. A game taken back to
   *  before the player's first move keeps its record (it was played). */
  private recordGame(): void {
    const plies = this.game.moves.length;
    if (!this.recorded && plies < this.firstHumanPly() && !this.result) return;
    this.recorded = true;
    saveRecord(this.record);
  }

  /** This game as a record of the history. */
  get record(): GameRecord {
    const plies = this.game.moves.length;
    return {
      id: this.id,
      started: this.started,
      chess960: this.setup.chess960,
      position960: this.setup.position960,
      black960: this.setup.black960,
      human: this.setup.human,
      opponent: this.setup.humanProfile ?? "engine",
      tc: this.setup.tc,
      outcome: outcomeOf(this.result),
      star: starOf(this.star),
      plies,
      ...(this.engineEval ? { engineEval: this.engineEval } : {}),
      ...(this.evals.length ? { evals: this.evals } : {}),
      ...(Object.keys(this.foresight).length ? { foresight: this.foresight } : {}),
      ...(Object.keys(this.found).length ? { found: this.found } : {}),
      ...(this.setup.tc.kind === "odds"
        ? {
            odds: {
              engineSeconds: this.setup.tc.engineSeconds,
              humanMinutes: this.setup.tc.humanMinutes,
              takebacks: this.setup.takebacks ?? 0,
              used: this.takebacksUsed,
            },
          }
        : {}),
    };
  }

  /** Number of moves in the game once the player has made their first one. */
  private firstHumanPly(): number {
    return this.game.startFen.split(" ")[1] === this.setup.human ? 1 : 2;
  }

  get humanToMove(): boolean {
    return this.game.turn() === this.setup.human;
  }

  get engineSide(): Side {
    return this.setup.human === "w" ? "b" : "w";
  }

  attachEngine(engine: Engine): void {
    this.engine = engine;
    if (this.active) this.continueGame();
    this.emit();
  }

  /** The Play screen is shown: clocks run, the engine thinks when it is its turn. */
  activate(): void {
    this.active = true;
    this.continueGame();
  }

  /** The Play screen is left: clocks stop, a running search is abandoned. */
  deactivate(): void {
    this.active = false;
    this.clocks?.pause();
    this.abandonSearch();
    this.persist();
  }

  /** Opening Analysis during a game costs the star. */
  analysisOpened(): void {
    if (!this.result) this.loseStar("analysis");
  }

  start(setup: GameSetup): void {
    this.abandonSearch();
    this.id = newGameId();
    this.started = Date.now();
    this.recorded = false;
    this.setup = setup;
    this.game = new Game(this.rules, setup.startFen, setup.chess960);
    const extra = setup.firstMoveExtra ? { side: setup.human, ms: setup.firstMoveExtra * 1000 } : undefined;
    this.clocks = setup.tc.kind === "move" ? null : new Clocks(setup.tc, undefined, undefined, extra);
    this.star = null;
    this.result = null;
    this.lowScores = 0;
    this.takebacksUsed = 0;
    this.engineEval = null;
    this.evals = [];
    this.foresight = {};
    this.expected = {};
    this.found = {};
    this.premove = null;
    this.bookMove = false;
    this.bookTooShallow = false;
    this.clearHelp();
    this.engine?.newGame();
    this.persist();
    this.emit();
    if (this.active) this.continueGame();
  }

  private continueGame(): void {
    if (this.result) return;
    const turn = this.game.turn();
    this.clocks?.start(turn);
    if (turn === this.engineSide) this.engineMove();
    this.emit();
  }

  private abandonSearch(): void {
    this.token++;
    this.thinking = false;
    this.helping = null;
    this.engine?.stop();
    this.human?.engine.then((e) => e.stop());
  }

  /** The engine that plays the opponent's moves in this game. */
  private opponent(): Promise<Engine> | null {
    const profile = this.setup.humanProfile;
    if (!profile) return this.engine ? Promise.resolve(this.engine) : null;
    if (!this.humanLoader) return null;
    if (this.human?.profile !== profile) {
      // One human-like engine at a time: each keeps its own worker and memory.
      this.human?.engine.then((e) => e.close(), () => {});
      this.human = { profile, engine: this.humanLoader(profile) };
    }
    return this.human.engine;
  }

  private clearHelp(): void {
    this.hint = null;
    this.evaluation = null;
  }

  /** Undo, hints, evaluation and analysis put the star out. Running out of time turns it into
   *  a silver star; help used before or after that still puts it out. */
  private loseStar(reason: StarLoss): void {
    if (this.star && (this.star !== "time" || reason === "time")) return;
    this.star = reason;
    this.persist();
    this.emit();
  }

  /** Called regularly by the screen: notices when the player's time has run out. */
  tick(): void {
    const c = this.clocks;
    if (c && !this.result && c.remaining(this.setup.human) < 0) this.loseStar("time");
  }

  humanMove(uci: string): boolean {
    if (this.result || !this.humanToMove) return false;
    const ply = this.game.moves.length;
    const played = this.game.play(uci);
    if (!played) return false;
    // Was it the move the engine expected as best? (Only where its search said so.)
    if (this.expected[ply]) this.found[ply] = this.expected[ply] === uci;
    this.token++; // a hint or evaluation still running is no longer wanted
    this.helping = null;
    this.clearHelp();
    this.bookMove = false;
    this.bookTooShallow = false;
    this.clocks?.moveMade(this.setup.human);
    this.checkEnd();
    this.persist();
    this.emit();
    if (!this.result && this.active) this.engineMove();
    return true;
  }

  setPremove(premove: [number, number] | null): void {
    this.premove = premove;
  }

  private async engineMove(): Promise<void> {
    const pending = this.opponent();
    if (!pending) return; // starts when the engine has loaded (attachEngine)
    const token = ++this.token;
    this.thinking = true;
    this.bookMove = false;
    this.bookTooShallow = false;
    this.emit();
    const started = performance.now();
    let engine: Engine;
    try {
      engine = await pending;
    } catch (err) {
      console.error(err);
      if (token === this.token) this.thinking = false;
      this.emit();
      return;
    }
    if (token !== this.token) return;
    const humanLike = !!this.setup.humanProfile;
    // The book's move is used if it was searched at least as deeply as this search would be.
    // A human-like player uses it only for its first plies, any book move in the varied style
    // (the depth of the entry does not matter to it: the book is stronger than it is anyway).
    const ply = 2 * (moveNumber(this.game.fen()) - 1) + (this.game.turn() === "b" ? 1 : 0);
    const humanBook = humanLike && ply < (HUMAN_BOOK_PLIES[this.setup.humanProfile!] ?? 0);
    const book = humanBook
      ? await bookMove(this.game, 0)
      : !humanLike && engine.nps
        ? await bookMove(this.game, (engine.nps * this.budgetMs()) / 1000, this.setup.strongestOpenings, this.setup.sharpOpenings)
        : null;
    const fromBook = book?.uci ?? null;
    if (token !== this.token) return;
    let uci: string | null;
    let info: SearchInfo | null = null;
    if (fromBook) {
      await new Promise((r) => setTimeout(r, BOOK_DELAY_MS));
      if (token !== this.token) return;
      uci = fromBook;
    } else {
      const budget = this.budgetMs(); // before the search: the clock keeps running
      const result = await engine.search(this.position(), this.limits());
      if (token !== this.token) return;
      if (humanLike) {
        // A person uses the time the move deserves (varied by +-25%, like bin/humanplayer).
        const wait = budget * (0.75 + Math.random() * 0.5) - (performance.now() - started);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (token !== this.token) return;
      } else {
        record(this.game, result, engine, "game");
      }
      uci = result.bestmove;
      info = result.info;
    }
    this.thinking = false;
    if (!uci || !this.game.play(uci)) {
      this.emit();
      return;
    }
    this.bookMove = !!fromBook;
    this.bookTooShallow = !fromBook && !!book?.shallow;
    // A book move costs the engine no thinking time: the lookup and the pause that lets the
    // player see both moves are given back (with a second for the whole game, they would use
    // it up within a few moves).
    if (fromBook) this.clocks?.refund(this.engineSide, performance.now() - started);
    this.clocks?.moveMade(this.engineSide);
    if (info) {
      // The engine's score is its own (the side that moved): the player's is the opposite.
      this.engineEval = "mate" in info.score ? { mate: -info.score.mate } : { cp: -info.score.cp };
      this.evals.push({ ply: this.game.moves.length - 1, e: this.engineEval });
      // The engine's line goes on with the reply it expects from the player: the best move.
      if (info.pv[0] === uci && info.pv[1]) this.expected[this.game.moves.length] = info.pv[1];
      const lost = "mate" in info.score ? info.score.mate < 0 : info.score.cp <= RESIGN_CP;
      this.lowScores = lost ? this.lowScores + 1 : 0;
    }
    this.checkEnd();
    // Players of that level play on to the end; the human-like player never resigns.
    if (!this.result && !humanLike && this.lowScores >= RESIGN_MOVES) this.finish("The engine resigns. You win.");
    this.persist();
    this.emit();
    this.playPremove();
  }

  /** The time the engine will plan for this move (its own formula, see init_time in search.c). */
  private budgetMs(): number {
    const tc = this.setup.tc;
    if (tc.kind === "move" || !this.clocks) return tc.kind === "move" ? tc.seconds * 1000 : 1000;
    const c = this.clocks;
    const avail = Math.max(1, c.remaining(this.engineSide));
    const mtg = c.movesToGo(this.engineSide);
    return (mtg ? avail / (mtg + 1) : avail / 25) + (c.increment * 3) / 4;
  }

  private playPremove(): void {
    const pm = this.premove;
    this.premove = null;
    if (!pm || this.result) return;
    const moves = movesBetween(this.game.legalMoves(), pm[0], pm[1]);
    const move = moves.find((m) => !m.promo || m.promo === "q");
    if (move) this.humanMove(move.uci);
    else this.emit();
  }

  private position() {
    return { startFen: this.setup.startFen, moves: this.game.moves.map((m) => m.uci), chess960: this.setup.chess960 };
  }

  private limits(): SearchLimits {
    const tc = this.setup.tc;
    if (tc.kind === "move" || !this.clocks) return { movetime: tc.kind === "move" ? tc.seconds * 1000 : 1000 };
    const c = this.clocks;
    return {
      wtime: Math.max(1, c.remaining("w")),
      btime: Math.max(1, c.remaining("b")),
      winc: c.increment,
      binc: c.increment,
      movestogo: c.movesToGo(this.engineSide),
    };
  }

  private checkEnd(): void {
    const state = this.game.state();
    if (state === "ongoing") return;
    if (state === "checkmate") {
      const loser = this.game.turn();
      this.finish(loser === this.setup.human ? "Checkmate. The engine wins." : "Checkmate. You win.");
    } else this.finish(DRAW_TEXT[state]!);
  }

  private finish(text: string): void {
    this.result = text;
    this.clocks?.pause();
    this.premove = null;
  }

  /** Can the player take back a move? */
  get canUndo(): boolean {
    const humanStarts = this.game.startFen.split(" ")[1] === this.setup.human;
    return this.game.moves.length > (humanStarts ? 0 : 1);
  }

  /** Takes back moves until it is the player's turn again, with at least one of their moves undone. */
  undo(): void {
    if (!this.canUndo) return;
    this.abandonSearch();
    let humanUndone = false;
    while (this.game.moves.length && (!humanUndone || !this.humanToMove)) {
      this.game.undo();
      if (this.humanToMove) humanUndone = true;
    }
    this.result = null;
    this.lowScores = 0;
    this.premove = null;
    this.bookMove = false;
    this.bookTooShallow = false;
    this.clearHelp();
    // What belonged to the moves taken back goes with them.
    const plies = this.game.moves.length;
    this.evals = this.evals.filter((p) => p.ply < plies);
    for (const map of [this.foresight, this.expected, this.found] as Record<number, unknown>[]) {
      for (const k of Object.keys(map)) if (Number(k) >= plies) delete map[Number(k)];
    }
    // With odds, the first takebacks are part of the deal and keep the star.
    this.takebacksUsed++;
    if (this.takebacksLeft === null || this.takebacksUsed > (this.setup.takebacks ?? 0)) this.loseStar("undo");
    if (this.active) this.clocks?.start(this.setup.human);
    this.persist();
    this.emit();
  }

  /** Best move for the player, shown as an arrow. */
  requestHint(): void {
    this.help("hint");
  }

  /** Engine evaluation of the current position. */
  requestEvaluation(): void {
    this.help("evaluation");
  }

  private async help(kind: "hint" | "evaluation"): Promise<void> {
    const engine = this.engine;
    if (!engine || this.result || !this.humanToMove || this.helping) return;
    this.loseStar(kind);
    const token = ++this.token;
    this.clearHelp(); // a new request replaces the previous hint or evaluation
    this.helping = kind;
    this.emit();
    const result = await engine.search(this.position(), { movetime: HELP_TIME_MS });
    if (token !== this.token) return;
    record(this.game, result, engine, "game");
    this.helping = null;
    if (kind === "hint" && result.bestmove) {
      const legal = this.game.legalMoves();
      const move = legal.find((m) => m.uci === result.bestmove);
      if (move) this.hint = { from: move.from, to: move.castle ? move.rook : move.to, san: san(move, legal) };
    } else if (kind === "evaluation" && result.info) {
      this.evaluation = `${formatScore(result.info, this.game.turn() === "w")}, depth ${result.info.depth}`;
    }
    this.emit();
  }
}
