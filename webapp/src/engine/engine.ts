// UCI client on top of an EngineTransport: one search at a time, "info" parsing, stop.
// The single-threaded WebAssembly build cannot see "stop" during a search; there, stopping
// restarts the engine (losing the hash table, which is acceptable for the fallback).
import { load, save } from "../storage.ts";
import { WasmEngineTransport, threadsAvailable, type EngineTransport, type ProgressHandler } from "./transport.ts";

const NPS_KEY = "engine-nps";
const HANDSHAKE_MS = 10_000;
const WARMUP_MS = 15_000; // a 1.5 s search
/** A search limited by time or nodes that has not answered this long after it should have is
 *  taken as stuck: the engine is restarted and the search run once more. */
const STALL_GRACE_MS = 10_000;

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)));
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export interface SearchInfo {
  depth: number;
  seldepth: number;
  /** Centipawns from the side to move, or mate in N moves (negative: getting mated). */
  score: { cp: number } | { mate: number };
  nodes: number;
  nps: number;
  time: number;
  pv: string[];
}

export interface SearchLimits {
  wtime?: number;
  btime?: number;
  winc?: number;
  binc?: number;
  movestogo?: number;
  movetime?: number;
  depth?: number;
  nodes?: number;
  infinite?: boolean;
}

export interface EnginePosition {
  startFen: string;
  moves: string[];
  chess960: boolean;
}

export interface SearchResult {
  /** null if the search was stopped before it produced a move (single-threaded restart). */
  bestmove: string | null;
  /** The last complete "info" line. */
  info: SearchInfo | null;
  /** Nodes and milliseconds of the whole search (the engine's final "info nodes ... time"
   *  line); the last info line only counts completed iterations. */
  nodes: number;
  time: number;
}

export interface EngineOptions {
  threads: number;
  hashMb: number;
}

/** Default resources: phones and tablets get 2 threads and 64 MB, desktops cores - 1 (max 16). */
export function defaultEngineOptions(): EngineOptions {
  const touch = matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints > 0;
  const cores = navigator.hardwareConcurrency || 2;
  if (!threadsAvailable()) return { threads: 1, hashMb: touch ? 64 : 128 };
  return touch ? { threads: 2, hashMb: 64 } : { threads: Math.max(1, Math.min(16, cores - 1)), hashMb: 256 };
}

export function parseInfo(line: string): SearchInfo | null {
  const t = line.split(/\s+/);
  if (t[0] !== "info" || !t.includes("pv") || !t.includes("score")) return null;
  const num = (key: string) => Number(t[t.indexOf(key) + 1]);
  const s = t.indexOf("score");
  const score = t[s + 1] === "mate" ? { mate: Number(t[s + 2]) } : { cp: Number(t[s + 2]) };
  return {
    depth: num("depth"),
    seldepth: t.includes("seldepth") ? num("seldepth") : 0,
    score,
    nodes: t.includes("nodes") ? num("nodes") : 0,
    nps: t.includes("nps") ? num("nps") : 0,
    time: t.includes("time") ? num("time") : 0,
    pv: t.slice(t.indexOf("pv") + 1),
  };
}

interface Running {
  measure: boolean;
  resolve: (r: SearchResult) => void;
  info: SearchInfo | null;
  totals: { nodes: number; time: number } | null;
  onInfo?: (info: SearchInfo) => void;
  done: Promise<SearchResult>;
  /** Watchdog of a limited search (see STALL_GRACE_MS). */
  watchdog?: ReturnType<typeof setTimeout>;
}

/** How long a search with these limits may take at most, or null (no limit: infinite, clock
 *  times, depth). `nps`: the engine's speed estimate (0: unknown). */
export function searchDeadline(limits: SearchLimits, nps: number, threads: number): number | null {
  if (limits.infinite) return null;
  if (limits.movetime !== undefined) return limits.movetime + STALL_GRACE_MS;
  if (limits.nodes !== undefined) {
    // "go nodes" counts the main thread's nodes; nps counts all threads.
    const ms = (limits.nodes * Math.max(1, threads) * 1000) / (nps > 0 ? nps : 100_000);
    return 3 * ms + STALL_GRACE_MS;
  }
  return null;
}

export class Engine {
  name = "";
  net = "";
  /** Nodes per second on this device with the current settings (moving average of searches
   *  of at least a second; remembered between visits). Turns a time budget into nodes. */
  nps = 0;
  private transport: EngineTransport;
  private options: EngineOptions;
  private onProgress?: ProgressHandler;
  private module?: string;
  private running: Running | null = null;
  private waiters: { prefix: string; resolve: (line: string) => void }[] = [];
  /** Options of another module (the human player's profile), sent again after a restart. */
  private moduleSetup: string[] = [];

  private constructor(transport: EngineTransport, options: EngineOptions, onProgress?: ProgressHandler, module?: string) {
    this.transport = transport;
    this.options = options;
    this.onProgress = onProgress;
    this.module = module;
  }

  /** `threaded`: false forces the single-threaded build (the fallback when the threaded one
   *  does not start). Fails if the engine does not answer within a few seconds. */
  static async start(options = defaultEngineOptions(), onProgress?: ProgressHandler, threaded = threadsAvailable()): Promise<Engine> {
    const transport = await WasmEngineTransport.create(threaded, onProgress);
    const engine = new Engine(transport, options, onProgress);
    try {
      await withTimeout(engine.handshake(), HANDSHAKE_MS, "the engine did not answer");
    } catch (err) {
      engine.close();
      throw err;
    }
    const saved = await load<{ threads: number; nps: number }>(NPS_KEY);
    if (saved && saved.threads === options.threads) engine.nps = saved.nps;
    return engine;
  }

  /** The human-like opponent (human/ in the project, public/engine/dh-human.*): single-threaded,
   *  answers "go" at once, with the given profile ("1300"). */
  static async startHuman(profile: string): Promise<Engine> {
    const transport = await WasmEngineTransport.create(false, undefined, "dh-human");
    const engine = new Engine(transport, { threads: 1, hashMb: 1 }, undefined, "dh-human");
    try {
      await withTimeout(engine.handshake(), HANDSHAKE_MS, "the engine did not answer");
    } catch (err) {
      engine.close();
      throw err;
    }
    engine.moduleSetup = [`setoption name Profile value ${profile}`, `setoption name Seed value ${Math.floor(Math.random() * 2 ** 31)}`];
    for (const line of engine.moduleSetup) engine.transport.send(line);
    return engine;
  }

  get currentOptions(): EngineOptions {
    return { ...this.options };
  }

  /** Changes threads and hash size (stops a running search). */
  async setOptions(options: EngineOptions): Promise<void> {
    await this.stop();
    const threadsChanged = options.threads !== this.options.threads;
    this.options = options;
    this.transport.send(`setoption name Threads value ${options.threads}`);
    this.transport.send(`setoption name Hash value ${options.hashMb}`);
    this.transport.send("isready");
    await this.waitFor("readyok");
    if (threadsChanged) {
      // The speed estimate belongs to the old thread count.
      const saved = await load<{ threads: number; nps: number }>(NPS_KEY);
      this.nps = saved && saved.threads === options.threads ? saved.nps : 0;
    }
  }

  get canStop(): boolean {
    return this.transport.canStop;
  }

  get busy(): boolean {
    return this.running !== null;
  }

  private async handshake(): Promise<void> {
    this.transport.onLine((line) => this.onLine(line));
    this.transport.send("uci");
    await this.waitFor("uciok");
    this.transport.send(`setoption name Threads value ${this.options.threads}`);
    this.transport.send(`setoption name Hash value ${this.options.hashMb}`);
    this.transport.send("isready");
    await this.waitFor("readyok");
  }

  private waitFor(prefix: string): Promise<string> {
    return new Promise((resolve) => this.waiters.push({ prefix, resolve }));
  }

  private onLine(line: string): void {
    if (line.startsWith("id name ")) this.name = line.slice(8);
    else if (line.startsWith("info string net ")) this.net = line.slice(16);
    else if (line.startsWith("info nodes ") && this.running) {
      const t = line.split(/\s+/);
      this.running.totals = { nodes: Number(t[2]), time: Number(t[4]) };
    } else if (line.startsWith("info ") && this.running) {
      const info = parseInfo(line);
      if (info) {
        this.running.info = info;
        this.running.onInfo?.(info);
      }
    } else if (line.startsWith("bestmove") && this.running) {
      const r = this.running;
      this.running = null;
      clearTimeout(r.watchdog);
      const move = line.split(/\s+/)[1];
      const nodes = r.totals?.nodes ?? r.info?.nodes ?? 0;
      const time = r.totals?.time ?? r.info?.time ?? 0;
      if (r.measure && time >= 500 && nodes > 0) {
        const nps = Math.round((nodes * 1000) / time);
        this.nps = this.nps ? Math.round(this.nps * 0.5 + nps * 0.5) : nps;
        save(NPS_KEY, { threads: this.options.threads, nps: this.nps });
      }
      r.resolve({ bestmove: move && move !== "0000" ? move : null, info: r.info, nodes, time });
    }
    const i = this.waiters.findIndex((w) => line.startsWith(w.prefix));
    if (i >= 0) this.waiters.splice(i, 1)[0].resolve(line);
  }

  /** Starts a search. A search still running is stopped first. `measure`: count its speed
   *  towards the nodes-per-second estimate. */
  async search(
    pos: EnginePosition,
    limits: SearchLimits,
    onInfo?: (info: SearchInfo) => void,
    measure = true,
  ): Promise<SearchResult> {
    const first = await this.searchOnce(pos, limits, onInfo, measure);
    if (first !== "stalled") return first;
    console.warn("engine: a search did not finish, restarting the engine");
    await this.restart();
    const second = await this.searchOnce(pos, limits, onInfo, measure);
    if (second !== "stalled") return second;
    console.warn("engine: the search did not finish again, giving up on it");
    await this.restart();
    return { bestmove: null, info: null, nodes: 0, time: 0 };
  }

  private async searchOnce(
    pos: EnginePosition,
    limits: SearchLimits,
    onInfo: ((info: SearchInfo) => void) | undefined,
    measure: boolean,
  ): Promise<SearchResult | "stalled"> {
    await this.stop();
    this.transport.send(`setoption name UCI_Chess960 value ${pos.chess960}`);
    const moves = pos.moves.length ? " moves " + pos.moves.join(" ") : "";
    this.transport.send(`position fen ${pos.startFen}${moves}`);
    const go = Object.entries(limits)
      .filter(([, v]) => v !== undefined && v !== false)
      .map(([k, v]) => (v === true ? k : `${k} ${Math.max(0, Math.round(v as number))}`))
      .join(" ");
    let resolve!: (r: SearchResult) => void;
    const done = new Promise<SearchResult>((r) => (resolve = r));
    let stalled!: () => void;
    const stall = new Promise<"stalled">((r) => (stalled = () => r("stalled")));
    const running: Running = { measure, resolve, info: null, totals: null, onInfo, done };
    this.running = running;
    const deadline = searchDeadline(limits, this.nps, this.options.threads);
    if (deadline !== null) {
      let left = deadline;
      let last = performance.now();
      const check = () => {
        // Time with the page hidden does not count: the browser may pause the worker then.
        const now = performance.now();
        if (document.visibilityState === "visible") left -= now - last;
        last = now;
        if (this.running !== running) return;
        if (left > 0) running.watchdog = setTimeout(check, Math.min(left, 1000));
        else stalled();
      };
      running.watchdog = setTimeout(check, Math.min(left, 1000));
    }
    this.transport.onFail = () => {
      if (this.running === running) stalled();
    };
    this.transport.send(`go ${go}`);
    return Promise.race([done, stall]);
  }

  /** A new engine in place of the current one (stuck or crashed): the running search, if any,
   *  is dropped without an answer; the hash table is lost. */
  private async restart(): Promise<void> {
    const r = this.running;
    if (r) clearTimeout(r.watchdog);
    this.running = null;
    const threaded = this.transport.canStop;
    this.transport.close();
    this.waiters = [];
    this.transport = await WasmEngineTransport.create(threaded, this.onProgress, this.module);
    await withTimeout(this.handshake(), HANDSHAKE_MS, "the engine did not answer");
    if (this.module) for (const line of this.moduleSetup) this.transport.send(line);
  }

  /** Stops the running search (if any) and waits until the engine is idle. */
  async stop(): Promise<void> {
    const r = this.running;
    if (!r) return;
    if (this.canStop) {
      this.transport.send("stop");
      // A stuck engine does not answer "stop" either: then a new one.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const answered = await Promise.race([
        r.done.then(() => true),
        new Promise<boolean>((res) => (timer = setTimeout(() => res(false), STALL_GRACE_MS))),
      ]);
      clearTimeout(timer);
      if (!answered && this.running === r) {
        console.warn("engine: no answer to stop, restarting the engine");
        await this.restart();
        r.resolve({ bestmove: null, info: r.info, nodes: r.info?.nodes ?? 0, time: r.info?.time ?? 0 });
      }
      return;
    }
    // Single-threaded: restart the engine.
    await this.restart();
    r.resolve({ bestmove: null, info: r.info, nodes: r.info?.nodes ?? 0, time: r.info?.time ?? 0 });
  }

  close(): void {
    if (this.running) clearTimeout(this.running.watchdog);
    this.running = null;
    this.waiters = [];
    this.transport.close();
  }

  newGame(): void {
    if (!this.running) this.transport.send("ucinewgame");
  }

  /** A short search so the browser optimises the engine code before the first real move.
   *  It runs slower than later searches, so it does not count for the speed estimate. */
  async warmUp(): Promise<void> {
    const start = { startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", moves: [], chess960: false };
    await withTimeout(this.search(start, { movetime: 1500 }, undefined, false), WARMUP_MS, "the engine did not finish its first search");
    this.newGame();
  }
}
