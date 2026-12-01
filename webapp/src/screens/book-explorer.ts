// The opening explorer on the Book screen: the local book as a tree of moves (with evaluation,
// search effort, how much the book knows below, the engine's styles and opening names) and a
// board. On phones: the board, the line so far and the moves from here. See DESIGN.md,
// "Book explorer".
import { allEntries } from "../book/book.ts";
import { BookGraph, effortShare, formatWhiteScore, surprises, walk, type BookMove, type BookPosition, type MoveFilter } from "../book/book-graph.ts";
import { bookMoveName, type BookEntry } from "../book/book-logic.ts";
import { newNamePart, openingNames, type OpeningName } from "../book/opening-names.ts";
import { allSharpness } from "../book/sharpness-store.ts";
import { chess960Fen } from "../chess/chess960.ts";
import { placementFromFen } from "../chess/fen.ts";
import { Game, START_FEN } from "../chess/game.ts";
import type { Rules } from "../chess/rules.ts";
import { san } from "../chess/san.ts";
import type { PlayController } from "../play/controller.ts";
import { chooseNewGame } from "../play/new-game.ts";
import { Board, type Arrow } from "../ui/board.ts";
import { icons } from "../ui/icons.ts";
import { scrollIntoContainer } from "../ui/scroll.ts";
import "../styles/book-explorer.css";

const STANDARD = 518;
const MAX_ARROWS = 8;
const SEARCH_RESULTS = 30;
const PHONE = "(max-width: 767px)";

/** Kept while the app runs, so coming back to the Book screen shows the same place. */
const state = {
  start: STANDARD,
  filter: "all" as MoveFilter,
  line: [] as string[],
  expanded: new Set<string>(),
  after: false,
  flipped: false,
};

const FILTERS: [MoveFilter, string, string][] = [
  ["all", "All", "Every move in the book"],
  ["varied", "Varied", "The moves the engine may play with “Varied” openings: within 0.3 pawns of the best up to move 5, within 0.1 later"],
  ["sharp", "Sharp", "The engine's choice with “Sharp” openings: among the moves within 0.3 pawns of the best, the one that leaves the opponent the narrowest path"],
  ["strongest", "Strongest", "The engine's choice with “Strongest” openings: the best-scored move"],
];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function formatCount(n: number): string {
  return n >= 1e4 ? Math.round(n / 1e3) + "k" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
}

function formatNodes(n: number): string {
  return n >= 1e9 ? (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? Math.round(n / 1e6) + "M" : Math.round(n / 1e3) + "k";
}

/** The position after the move leaves the opponent at most 3 good replies. */
const narrow = (m: BookMove) => !!m.sharpness && m.sharpness.legal > 1 && m.sharpness.n <= 3;

function replies(s: { n: number; legal: number }): string {
  return s.legal <= 1 ? "no choice" : s.n === 1 ? "1 good reply" : `${s.n} good replies`;
}

export function mountBookExplorer(root: HTMLElement, rules: Rules, controller: PlayController): () => void {
  root.innerHTML = `
    <div class="bx">
      <div class="bx-bar">
        <label class="bx-start">
          <span class="field-label">Start position</span>
          <span class="bx-start-row"><input type="number" name="start" min="0" max="959" inputmode="numeric" value="${state.start}">
            <span class="small muted bx-start-name"></span></span>
        </label>
        <div class="bx-filter-wrap">
          <span class="field-label">Show</span>
          <div class="segmented bx-filter" role="radiogroup">${FILTERS.map(
            ([v, label, title]) => `<label title="${esc(title)}"><input type="radio" name="filter" value="${v}"${v === state.filter ? " checked" : ""}>${label}</label>`,
          ).join("")}</div>
        </div>
        <label class="bx-search">
          <span class="field-label">Opening</span>
          <input type="search" name="search" placeholder="Sicilian, Najdorf, B22 …" autocomplete="off">
        </label>
      </div>
      <ul class="bx-results" hidden></ul>
      <p class="bx-status small muted" aria-live="polite"></p>
      <div class="bx-main">
        <div class="bx-tree" role="tree" tabindex="0" aria-label="Book moves"></div>
        <div class="bx-side">
          <div class="bx-name"></div>
          <div class="bx-board-wrap"></div>
          <div class="bx-board-tools">
            <label class="check bx-after"><input type="checkbox" name="after"${state.after ? " checked" : ""}> Position after the move</label>
            <button class="btn-icon" data-action="flip" title="Flip board" aria-label="Flip board">${icons.flip}</button>
          </div>
          <div class="bx-phone-line"></div>
          <div class="bx-card"></div>
          <ul class="bx-next" aria-label="Moves from here"></ul>
          <div class="bx-actions">
            <button class="btn-secondary" data-action="play">Play from here</button>
            <button class="btn-secondary" data-action="explore">Explore from here</button>
          </div>
        </div>
      </div>
      <section class="bx-surprises" hidden>
        <h2 class="section-title">Surprises</h2>
        <p class="small muted">Moves that leave named opening theory and still hold: the engine may play them with
          “Varied” openings, or they are its “Sharp” choice. Earliest first.</p>
        <ul class="bx-surprise-list"></ul>
      </section>
      <p class="small muted">Opening names: the <a href="https://github.com/lichess-org/chess-openings" target="_blank" rel="noopener">Lichess
        opening list</a> (public domain).</p>
    </div>`;

  const $ = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
  const tree = $<HTMLElement>(".bx-tree");
  const board = new Board();
  $(".bx-board-wrap").append(board.el);
  board.setOrientation(state.flipped ? "black" : "white");
  const phone = matchMedia(PHONE);

  let graph: BookGraph | null = null;
  let names = new Map<string, OpeningName>();
  let entries = new Map<string, BookEntry[]>();
  let sharp = new Map<string, { n: number; gap: number; legal: number }>();
  let left = false;
  let timer = 0;
  let hover: string | null = null;

  // --- moves as text and squares ---------------------------------------------------------
  const moveCache = new Map<string, { san: string; from: number; to: number }>();
  const moveInfo = (fen: string, move: string) => {
    const k = fen + "|" + move;
    let m = moveCache.get(k);
    if (!m) {
      rules.setFen(fen, true);
      const legal = rules.moves();
      const lm = legal.find((x) => x.uci === move);
      m = lm ? { san: san(lm, legal), from: lm.from, to: lm.to } : { san: move, from: 0, to: 0 };
      moveCache.set(k, m);
    }
    return m;
  };
  const moveText = (fen: string, move: string, numbered = true) => {
    const [, side, , , , full] = fen.split(" ");
    const s = moveInfo(fen, move).san;
    return numbered ? `${full}${side === "w" ? "." : "…"} ${s}` : s;
  };
  /** A line as text: "1. e4 c5 2. c3". */
  const lineText = (line: string[]) => {
    if (!graph) return "";
    const ps = walk(graph, line);
    return line
      .slice(0, ps.length - 1)
      .map((m, i) => {
        const fen = ps[i].fen;
        return fen.split(" ")[1] === "w" || i === 0 ? moveText(fen, m) : moveText(fen, m, false);
      })
      .join(" ");
  };

  // --- loading ---------------------------------------------------------------------------
  const status = (s: string) => ($(".bx-status").textContent = s);
  // As the rules module writes it (and the book stores it): castling as KQkq, not Shredder-FEN.
  const startFen = () => {
    if (state.start === STANDARD) return START_FEN;
    rules.setFen(chess960Fen(state.start), true);
    return rules.fen();
  };

  const build = () => {
    clearTimeout(timer);
    graph = new BookGraph(startFen(), {
      entries,
      play: (fen, move) => (rules.setFen(fen, true) && rules.play(move) ? rules.fen() : null),
      sharpness: (k) => sharp.get(k),
      names: state.start === STANDARD ? names : new Map(),
    });
    // Positions not in this book's tree (another start, or a line the book no longer has).
    state.line = walk(graph, state.line).slice(1).map((p) => p.parent!.move);
    $(".bx-start-name").textContent = state.start === STANDARD ? "Standard chess" : `Chess960 #${state.start}`;
    $<HTMLInputElement>('[name="search"]').disabled = state.start !== STANDARD;
    const grow = () => {
      if (left || !graph) return;
      if (!graph.grow(400)) {
        timer = window.setTimeout(grow, 0);
        return;
      }
      draw();
      drawSurprises();
      search();
    };
    grow();
    draw();
  };

  const load = async () => {
    status("Reading the book…");
    const [list, sh, nm] = await Promise.all([allEntries().catch(() => [] as BookEntry[]), allSharpness(), openingNames()]);
    if (left) return;
    entries = new Map();
    for (const e of list) {
      const l = entries.get(e.key);
      if (l) l.push(e);
      else entries.set(e.key, [e]);
    }
    sharp = sh;
    names = nm;
    status(list.length ? "" : "The book on this device is empty. Merge the master book under Manage.");
    build();
  };

  // --- the tree --------------------------------------------------------------------------
  /** Marks of a move: [symbol, class, explanation]. */
  const marks = (from: BookPosition, m: BookMove, rowLine: string): [string, string, string][] => {
    const out: [string, string, string][] = [];
    if (m.strongest) out.push(["★", "best", "The engine's strongest move (“Strongest” openings)"]);
    else if (m.varied) out.push(["◆", "playable", "Playable: the engine may play it with “Varied” openings"]);
    // ⚡ only where the opponent's path really is narrow; the Sharp filter shows the choice anyway.
    if (m.sharp && from.moves.length > 1 && narrow(m))
      out.push(["⚡", "sharp", `The engine's “Sharp” choice: leaves ${replies(m.sharpness!)}`]);
    if (m.dubious) out.push(["?!", "dubious", "More than a pawn worse than the book's best move"]);
    if (graph!.leavesTheory(from.key, m)) out.push(["new", "new", "Leaves named opening theory"]);
    if (graph!.lineTo(m.key).join(" ") !== rowLine) out.push(["⇄", "transposes", "Transposes: this position is also reached by another move order"]);
    return out;
  };

  const rowHtml = (from: BookPosition, m: BookMove, line: string[], depth: number, lastName: OpeningName | null, tree: boolean) => {
    const rowLine = [...line, m.entry.move].join(" ");
    const pos = graph!.get(m.key);
    const hasMoves = !!pos && pos.moves.length > 0;
    const open = tree && hasMoves && state.expanded.has(rowLine);
    const selected = state.line.join(" ") === rowLine;
    const nm = names.size && state.start === STANDARD ? graph!.name(m.key) : undefined;
    const label = nm ? newNamePart(lastName, nm) : null;
    const e = m.entry;
    const count = graph!.complete && hasMoves ? formatCount(graph!.countBelow(m.key)) : "";
    const toggle = tree
      ? hasMoves
        ? `<button class="bx-toggle" tabindex="-1" aria-label="${open ? "Collapse" : "Expand"}">${open ? "▾" : "▸"}</button>`
        : `<span class="bx-toggle"></span>`
      : "";
    return `<li role="treeitem" aria-level="${depth + 1}"${hasMoves && tree ? ` aria-expanded="${open}"` : ""} aria-selected="${selected}">
      <div class="bx-row${selected ? " selected" : ""}" data-line="${rowLine}" style="--depth:${depth}">
      <span class="bx-head">${toggle}<span class="bx-move">${moveText(from.fen, e.move)}</span></span>
      <span class="bx-eval numeric">${formatWhiteScore(m.white)}</span>
      <span class="bx-effort" title="Depth ${e.depth}, ${formatNodes(e.nodes)} nodes, net ${esc(e.net)}"><span style="width:${Math.round(effortShare(e.nodes) * 100)}%"></span></span>
      <span class="bx-count numeric" title="${count ? count + " book positions follow" : ""}">${count}</span>
      <span class="bx-marks">${marks(from, m, rowLine)
        .map(([s, c, t]) => `<span class="bx-mark ${c}" title="${esc(t)}">${s}</span>`)
        .join("")}</span>
      <span class="bx-label" title="${nm ? esc(nm.eco + " " + nm.name) : ""}">${label ? esc(label) : ""}</span>
      </div>`;
  };

  /** Moves shown for a position: those passing the filter. */
  const shownMoves = (p: BookPosition) => graph!.movesOf(p.key, state.filter);

  /** The part of a line whose every move passes the filter. */
  const filteredPrefix = (line: string[]) => {
    const ps = walk(graph!, line);
    let n = 0;
    while (n < ps.length - 1 && shownMoves(ps[n]).some((m) => m.entry.move === line[n])) n++;
    return line.slice(0, n);
  };

  const drawTree = () => {
    const out: string[] = [];
    let deepest = 0;
    const visit = (p: BookPosition, line: string[], depth: number, lastName: OpeningName | null) => {
      if (depth > 60) return;
      deepest = Math.max(deepest, depth);
      const moves = shownMoves(p);
      if (!moves.length) return;
      out.push(`<ul role="group">`);
      for (const m of moves) {
        out.push(rowHtml(p, m, line, depth, lastName, true));
        const next = [...line, m.entry.move];
        const child = graph!.get(m.key);
        if (child && state.expanded.has(next.join(" "))) visit(child, next, depth + 1, graph!.name(m.key) ?? lastName);
        out.push("</li>");
      }
      out.push(`</ul>`);
    };
    const r = graph!.get(graph!.root)!;
    visit(r, [], 0, null);
    // rowHtml leaves its <li> open for the moves below; the </li> after them closes it.
    tree.style.setProperty("--deepest", String(deepest)); // the numbers line up at every depth
    tree.innerHTML = out.join("") || `<p class="small muted">No book moves${state.filter === "all" ? "" : " with this filter"}.</p>`;
    const sel = tree.querySelector(".bx-row.selected");
    if (sel) scrollIntoContainer(sel);
  };

  // --- the board, name and card ----------------------------------------------------------
  const positions = () => walk(graph!, state.line);

  const nameOf = (ps: BookPosition[]) => {
    let at = -1;
    for (let i = ps.length - 1; i >= 0; i--)
      if (graph!.name(ps[i].key)) {
        at = i;
        break;
      }
    return at < 0 ? null : { at, name: graph!.name(ps[at].key)! };
  };

  const drawName = (ps: BookPosition[]) => {
    const el = $(".bx-name");
    if (state.start !== STANDARD || !names.size) {
      el.innerHTML = state.start === STANDARD ? "" : `<span class="bx-crumbs">Chess960 #${state.start}</span>`;
      return;
    }
    const n = nameOf(ps);
    if (!n) {
      el.innerHTML = `<span class="muted">${ps.length > 1 ? "No named opening" : "Start position"}</span>`;
      return;
    }
    // Each level jumps to the first position on the line that has it.
    const crumbs = n.name.parts.map((part, j) => {
      const prefix = n.name.parts.slice(0, j + 1).join("|");
      const at = ps.findIndex((p) => {
        const pn = graph!.name(p.key);
        return pn && pn.parts.slice(0, j + 1).join("|") === prefix;
      });
      return `<button class="bx-crumb" data-goto="${Math.max(at, 0)}">${esc(part)}</button>`;
    });
    const past = ps.length - 1 - n.at;
    const leftAt = past > 0 ? moveText(ps[n.at].fen, state.line[n.at]) : "";
    el.innerHTML = `<span class="bx-eco numeric">${n.name.eco}</span><span class="bx-crumbs">${crumbs.join('<span class="bx-sep">›</span>')}</span>
      ${past ? `<span class="small muted bx-past">Left named theory with ${leftAt}</span>` : ""}`;
  };

  const drawBoard = (ps: BookPosition[]) => {
    const afterMode = state.after || phone.matches || !state.line.length;
    // Before: the position before the selected move, that move solid and the others faint.
    // After: the position after the line, its moves from here faint.
    let shown: BookPosition;
    let solid: string | null = null;
    if (hover && !phone.matches) {
      const hl = hover.split(" ");
      const hp = walk(graph!, hl.slice(0, -1));
      shown = hp[hp.length - 1];
      solid = hl[hl.length - 1];
    } else if (afterMode) shown = ps[ps.length - 1];
    else {
      shown = ps[ps.length - 2];
      solid = state.line[state.line.length - 1];
    }
    board.setPlacement(placementFromFen(shown.fen));
    const arrows: Arrow[] = [];
    for (const m of graph!.movesOf(shown.key, state.filter).slice(0, MAX_ARROWS)) {
      if (m.entry.move === solid) continue;
      const i = moveInfo(shown.fen, m.entry.move);
      arrows.push({ from: i.from, to: i.to, faint: true });
    }
    if (solid) {
      const i = moveInfo(shown.fen, solid);
      arrows.push({ from: i.from, to: i.to });
    }
    board.setArrows(arrows);
    const last = afterMode && !hover && state.line.length ? moveInfo(ps[ps.length - 2].fen, state.line[state.line.length - 1]) : null;
    board.setHighlights(last ? { lastMove: [last.from, last.to] } : {});
  };

  const drawCard = (ps: BookPosition[]) => {
    const card = $(".bx-card");
    const here = ps[ps.length - 1];
    const parts: string[] = [];
    if (state.line.length) {
      const from = ps[ps.length - 2];
      const m = from.moves.find((x) => x.entry.move === state.line[state.line.length - 1])!;
      const e = m.entry;
      const date = new Date(e.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
      parts.push(`<p><strong>${moveText(from.fen, e.move)}</strong> <span class="numeric">${formatWhiteScore(m.white)}</span>
        <span class="small muted">· depth ${e.depth} · ${formatNodes(e.nodes)} nodes · net ${esc(e.net)}${e.date ? " · " + date : ""}</span></p>`);
      const notes: string[] = [];
      const best = from.moves[0];
      if (m.strongest) notes.push("The engine's strongest move here.");
      else if (m.varied) notes.push(`Playable: ${((best.entry.score - e.score) / 100).toFixed(2)} behind the best, the engine may play it with “Varied” openings.`);
      else notes.push(`${((best.entry.score - e.score) / 100).toFixed(2)} behind the best move (${moveText(from.fen, best.entry.move, false)}); the engine does not play it.`);
      if (m.sharp && from.moves.length > 1) notes.push("The engine's choice with “Sharp” openings.");
      if (m.sharpness) notes.push(`After it the opponent has ${replies(m.sharpness)} (of ${m.sharpness.legal}).`);
      if (graph!.leavesTheory(from.key, m)) notes.push("Leaves named opening theory.");
      const canonical = graph!.lineTo(m.key);
      if (canonical.join(" ") !== state.line.join(" ")) notes.push(`Transposes: also reached by <button class="link" data-line="${canonical.join(" ")}">${lineText(canonical)}</button>.`);
      parts.push(`<ul class="bx-notes small">${notes.map((n) => `<li>${n}</li>`).join("")}</ul>`);
    }
    const pick = (f: MoveFilter) => graph!.movesOf(here.key, f).map((m) => moveText(here.fen, m.entry.move, false)).join(", ");
    if (here.moves.length) {
      parts.push(`<p class="small muted">The engine plays here: Varied ${pick("varied")} · Sharp ${pick("sharp")} · Strongest ${pick("strongest")}</p>`);
    } else if (graph!.complete) {
      parts.push(`<p class="small muted">The book has no moves after this position.</p>`);
    }
    if (state.start !== STANDARD && graph!.complete && graph!.countBelow(graph!.root) === graph!.get(graph!.root)!.moves.length) {
      parts.push(`<p class="small muted">The book knows only the first moves from this start position.</p>`);
    }
    card.innerHTML = parts.join("");
  };

  /** Phones: the line so far (tap a move to go back) and the moves from here. */
  const drawPhone = (ps: BookPosition[]) => {
    const line = $(".bx-phone-line");
    line.innerHTML = state.line.length
      ? `<button class="btn-icon" data-action="back" aria-label="Back">${icons.prev}</button><span class="bx-line-moves">${state.line
          .map((m, i) => `<button class="bx-line-move${i === state.line.length - 1 ? " current" : ""}" data-goto="${i + 1}">${moveText(ps[i].fen, m, i === 0 || ps[i].fen.split(" ")[1] === "w")}</button>`)
          .join(" ")}</span>`
      : "";
    const here = ps[ps.length - 1];
    let lastName: OpeningName | null = null;
    for (const p of ps) lastName = graph!.name(p.key) ?? lastName;
    const moves = graph!.movesOf(here.key, state.filter);
    $(".bx-next").innerHTML = moves.map((m) => rowHtml(here, m, state.line, 0, lastName, false) + "</li>").join("");
  };

  const draw = () => {
    if (!graph) return;
    const ps = positions();
    if (!phone.matches) drawTree();
    drawName(ps);
    drawBoard(ps);
    drawCard(ps);
    if (phone.matches) drawPhone(ps);
    else $(".bx-next").innerHTML = "";
  };

  const drawSurprises = () => {
    const list = graph && state.start === STANDARD ? surprises(graph) : [];
    $<HTMLElement>(".bx-surprises").hidden = !list.length;
    $(".bx-surprise-list").innerHTML = list
      .map((s) => {
        const before = nameOf(walk(graph!, s.line.slice(0, -1)));
        return `<li><button class="bx-surprise" data-line="${s.line.join(" ")}">
            <span class="bx-surprise-name small muted">${before ? esc(before.name.name) : ""}</span>
            <span>${lineText(s.line)}</span>
            <span class="numeric">${formatWhiteScore(s.move.white)}</span>
            <span class="small muted">${formatNodes(s.move.entry.nodes)} nodes${s.move.sharp && narrow(s.move) ? " · ⚡ leaves " + replies(s.move.sharpness!) : ""}</span>
          </button></li>`;
      })
      .join("");
  };

  // --- search ----------------------------------------------------------------------------
  const search = () => {
    const input = $<HTMLInputElement>('[name="search"]');
    const results = $<HTMLUListElement>(".bx-results");
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length || !graph || state.start !== STANDARD) {
      results.hidden = true;
      return;
    }
    results.hidden = false;
    if (!graph.complete) {
      results.innerHTML = `<li class="small muted">Reading the book…</li>`;
      return;
    }
    const found: BookPosition[] = [];
    for (const p of graph.all()) {
      const n = graph.name(p.key);
      if (n && words.every((w) => (n.eco + " " + n.name).toLowerCase().includes(w))) found.push(p);
    }
    found.sort((a, b) => a.ply - b.ply);
    results.innerHTML = found.length
      ? found
          .slice(0, SEARCH_RESULTS)
          .map((p) => {
            const n = graph!.name(p.key)!;
            const line = graph!.lineTo(p.key);
            return `<li><button class="bx-result" data-line="${line.join(" ")}"><span class="bx-eco numeric">${n.eco}</span>
              <span>${esc(n.name)}</span><span class="small muted">${lineText(line)}</span></button></li>`;
          })
          .join("") + (found.length > SEARCH_RESULTS ? `<li class="small muted">${found.length - SEARCH_RESULTS} more – type more of the name</li>` : "")
      : `<li class="small muted">No opening of that name in the book.</li>`;
  };

  // --- actions ---------------------------------------------------------------------------
  /** Selects a line and opens the tree along it. */
  const select = (line: string[], expand = true) => {
    // A line from search, Surprises or a transposition the filter hides: show all moves, so
    // that it does not look like one of the engine's choices.
    if (graph && filteredPrefix(line).length < line.length) {
      state.filter = "all";
      $<HTMLInputElement>('[name="filter"][value="all"]').checked = true;
    }
    state.line = line;
    for (let i = 1; i < line.length; i++) state.expanded.add(line.slice(0, i).join(" "));
    if (expand && line.length) state.expanded.add(line.join(" "));
    hover = null;
    draw();
  };

  const toggle = (line: string) => {
    if (state.expanded.has(line)) state.expanded.delete(line);
    else state.expanded.add(line);
    draw();
  };

  root.addEventListener("click", async (e) => {
    const t = e.target as HTMLElement;
    const action = t.closest<HTMLElement>("[data-action]")?.dataset.action;
    const goto = t.closest<HTMLElement>("[data-goto]");
    const jump = t.closest<HTMLElement>("[data-line]");
    if (action === "flip") {
      state.flipped = !state.flipped;
      board.setOrientation(state.flipped ? "black" : "white");
    } else if (action === "back") select(state.line.slice(0, -1), false);
    else if (action === "play" || action === "explore") {
      if (!graph) return;
      const ps = positions();
      const fen = ps[ps.length - 1].fen;
      const chess960 = state.start !== STANDARD;
      if (action === "explore") {
        if (chess960) location.hash = `#/grid?fen=${encodeURIComponent(fen)}&chess960=1`;
        else {
          // The whole line from the start: deep searches in the grid then teach the book.
          const game = new Game(rules, START_FEN, false);
          const ucis = state.line.map((move) => {
            const m = game.legalMoves().find((x) => bookMoveName(x) === move)!;
            game.play(m.uci);
            return m.uci;
          });
          const name = nameOf(ps)?.name.name;
          location.hash = `#/grid?${new URLSearchParams({ line: ucis.join(" "), ...(name ? { name } : {}) })}`;
        }
      }
      else {
        const setup = await chooseNewGame({ startFen: fen, chess960 });
        if (!setup) return;
        controller.start(setup);
        location.hash = "#/play";
      }
    } else if (goto) select(state.line.slice(0, Number(goto.dataset.goto)), false);
    else if (jump) {
      const line = jump.dataset.line!.split(" ").filter(Boolean);
      const row = jump.classList.contains("bx-row") && !!jump.closest(".bx-tree");
      if (row && t.closest(".bx-toggle")) toggle(line.join(" "));
      else if (row && !phone.matches && state.line.join(" ") === line.join(" ")) toggle(line.join(" "));
      else {
        if (jump.closest(".bx-results")) {
          $<HTMLInputElement>('[name="search"]').value = "";
          search();
        }
        select(line);
      }
    }
  });

  tree.addEventListener("pointerover", (e) => {
    if (e.pointerType !== "mouse") return;
    const row = (e.target as Element).closest<HTMLElement>(".bx-row");
    const line = row?.dataset.line ?? null;
    if (line === hover) return;
    hover = line;
    if (graph) drawBoard(positions());
  });
  tree.addEventListener("pointerleave", () => {
    hover = null;
    if (graph) drawBoard(positions());
  });

  // Keys in the tree: up/down between rows, left/right to close/open or go out/in.
  tree.addEventListener("keydown", (e) => {
    if (!graph) return;
    const rows = [...tree.querySelectorAll<HTMLElement>(".bx-row")];
    const at = rows.findIndex((r) => r.classList.contains("selected"));
    const line = state.line.join(" ");
    const lineOf = (r: HTMLElement | undefined) => (r ? r.dataset.line!.split(" ") : null);
    let next: string[] | null = null;
    if (e.key === "ArrowDown") next = lineOf(rows[at + 1] ?? rows[0]);
    else if (e.key === "ArrowUp") next = lineOf(rows[at - 1] ?? rows[0]);
    else if (e.key === "ArrowRight") {
      const pos = graph.get(positions().at(-1)!.key);
      if (!state.expanded.has(line) && pos?.moves.length && state.line.length) {
        state.expanded.add(line);
        draw();
      } else next = lineOf(rows[at + 1]);
    } else if (e.key === "ArrowLeft") {
      if (state.expanded.has(line)) {
        state.expanded.delete(line);
        draw();
      } else if (state.line.length > 1) next = state.line.slice(0, -1);
    } else return;
    e.preventDefault();
    if (next) select(next, false);
  });

  root.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === "filter") {
      state.filter = t.value as MoveFilter;
      // Moves the filter hides leave the selection, rather than looking like part of it.
      if (graph) state.line = filteredPrefix(state.line);
      draw();
    } else if (t.name === "after") {
      state.after = t.checked;
      draw();
    } else if (t.name === "start") {
      const n = Math.round(Number(t.value));
      if (!(n >= 0 && n <= 959) || t.value === "") {
        t.value = String(state.start);
        return;
      }
      if (n === state.start) return;
      state.start = n;
      state.line = [];
      state.expanded.clear();
      build();
      drawSurprises();
    }
  });
  // Enter takes the number (a change event comes only when the field loses focus).
  $<HTMLInputElement>('[name="start"]').addEventListener("keydown", (e) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).dispatchEvent(new Event("change", { bubbles: true }));
  });
  let searchTimer = 0;
  $<HTMLInputElement>('[name="search"]').addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(search, 150);
  });
  const onPhone = () => draw();
  phone.addEventListener("change", onPhone);
  const onBookChanged = () => load();
  window.addEventListener("book-changed", onBookChanged);

  load();
  return () => {
    left = true;
    clearTimeout(timer);
    clearTimeout(searchTimer);
    phone.removeEventListener("change", onPhone);
    window.removeEventListener("book-changed", onBookChanged);
  };
}
