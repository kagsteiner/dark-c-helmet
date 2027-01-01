// Draws the tree as a grid of small boards: one column per ply, one row per line. Each board
// has an evaluation bar on its left, as in broadcasts: black on top, white from the bottom,
// half and half at 0.0: the engine's, or with the engine off the player's own assessment
// (hatched).
// Analysis marks sit on the board itself; below it: the move with the player's mark, the
// assessment, the extra material and a comment sign.
import { placementFromFen, type Placement } from "../chess/fen.ts";
import { pieceUrl } from "../ui/board.ts";
import { features, type Features, type PieceType } from "./features.ts";
import { overMarks, squarePos, underMarks } from "./marks.ts";
import {
  alternatives, assess, barFraction, chosenLine, hiddenLine, layout, MOVE_MARK_TITLE, POS_MARK_BAR, POS_MARK_TITLE, positionKey, scoreText,
  transpositions, walk, type Assessment, type Cell, type GNode,
} from "./tree.ts";

export interface GridCallbacks {
  select(node: GNode): void;
  toggle(node: GNode): void;
  /** Turns a node's ghost into real boards: the whole line, or only its next move. */
  unfold(node: GNode, all: boolean): void;
  /** Squares of pieces lost in the exchange (rules module). */
  hanging(fen: string): number[];
  /** Shows a hidden line again. */
  show(node: GNode): void;
  /** The context menu (right click, or hold on a touch screen) for a board, a hidden line or a folded engine line. */
  menu(node: GNode, kind: "board" | "hidden" | "ghost", x: number, y: number): void;
  /** Goes to another board with the same position (a transposition). */
  jump(node: GNode): void;
}

/** Colours of the transposition badges: the boards of one position share one. */
const TWIN_COLOURS = 6;

const BAR = 7; // evaluation bar width
const BAR_GAP = 3;
const LABEL = 42; // move label and second line below the board
const GAP_X = 16;
const GAP_Y = 26; // room above each board for the alternatives badge
/** Below this board size only the king glow is drawn, not the pawn marks. */
const SMALL = 72;
/** A ghost board is this much smaller than a real one; the room on its left holds the
 *  "N moves" pill on the connector. */
const GHOST_SCALE = 0.72;

export class GridView {
  readonly el: HTMLElement;
  private inner: HTMLElement;
  private svg: SVGSVGElement;
  size = 96;
  engineOn = true;
  /** Black at the bottom (boards, marks and bars). */
  flipped = false;
  /** Computed hints: marks on the boards, extra material, folded engine lines. Off in a
   *  locked analysis (the player's own). */
  hints = true;
  /** The boards of the moves played in the game (a correspondence game). */
  played: Set<GNode> = new Set();
  private cb: GridCallbacks;
  private cache = new Map<string, { placement: Placement; fx: Features; hanging: number[] }>();
  /** For each board, the other boards with the same position (from the last drawing). */
  twins = new Map<GNode, GNode[]>();
  /** Tree order of the boards, for "the next twin". */
  private order = new Map<GNode, number>();
  /** Colour of each transposed position, in the order they first appear. */
  private twinColour = new Map<string, number>();

  constructor(cb: GridCallbacks) {
    this.cb = cb;
    this.el = document.createElement("div");
    this.el.className = "grid-scroll";
    this.inner = document.createElement("div");
    this.inner.className = "grid-inner";
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.setAttribute("class", "grid-lines");
    this.inner.append(this.svg);
    this.el.append(this.inner);
  }

  private get cellW(): number {
    return BAR + BAR_GAP + this.size + GAP_X;
  }

  private get cellH(): number {
    return this.size + LABEL + GAP_Y;
  }

  private analysis(fen: string): { placement: Placement; fx: Features; hanging: number[] } {
    // Separate entries with and without hints: a locked analysis computes no exchanges.
    const key = (this.hints ? "h " : "- ") + fen;
    let a = this.cache.get(key);
    if (!a) {
      const placement = placementFromFen(fen);
      a = { placement, fx: features(placement), hanging: this.hints ? this.cb.hanging(fen) : [] };
      this.cache.set(key, a);
    }
    return a;
  }

  render(root: GNode, selected: GNode): void {
    const { cells, rows, cols } = layout(root, this.hints);
    this.twins = transpositions(root);
    this.order.clear();
    walk(root, (n) => this.order.set(n, this.order.size));
    this.twinColour.clear();
    walk(root, (n) => {
      const k = positionKey(n.fen);
      if (this.meeting(n).length && !this.twinColour.has(k)) this.twinColour.set(k, this.twinColour.size % TWIN_COLOURS);
    });
    const W = this.cellW;
    const H = this.cellH;
    const S = this.size;
    const width = cols * W;
    const height = rows.length * H;
    this.inner.style.width = width + "px";
    this.inner.style.height = height + "px";
    this.inner.style.setProperty("--mb", S + "px");
    this.inner.classList.toggle("small", S < SMALL);

    const path = new Set<GNode>();
    for (let n: GNode | null = selected; n; n = n.parent) path.add(n);
    // The player's marks backed up: a thick line along the moves they choose.
    const marks = assess(root);
    const chosen = chosenLine(root, marks);
    const best = (from: GNode, to: GNode) => chosen.has(to) && marks.get(from)!.best.includes(to);
    const lineClass = (from: GNode, to: GNode) => [path.has(to) ? "on" : "", best(from, to) ? "best" : ""].join(" ").trim();

    // Lines first: within a row, and from a branch point down to the row it starts.
    const boardX = (col: number) => col * W + BAR + BAR_GAP;
    const lines: string[] = [];
    const gb = Math.round(S * GHOST_SCALE);
    const ghostX = (col: number) => col * W + S - gb; // left edge of a ghost's bar
    const at = new Map<GNode, Cell>();
    for (const c of cells) if (!c.ghost) at.set(c.node, c);
    for (const c of cells) {
      if (c.folded) continue;
      if (c.ghost) {
        // A ghost at the end of its node's row: a dashed line from the node.
        const from = at.get(c.node)!;
        if (from.row === c.row) {
          const y = c.row * H + S / 2;
          lines.push(`<line x1="${boardX(from.col) + S}" y1="${y}" x2="${ghostX(c.col)}" y2="${y}" class="ghost-line"/>`);
        }
        continue;
      }
      const next = c.node.children[0];
      const nc = next && at.get(next);
      if (nc && nc.row === c.row) {
        const y = c.row * H + S / 2;
        const x2 = nc.folded ? ghostX(nc.col) : nc.col * W;
        lines.push(`<line x1="${boardX(c.col) + S}" y1="${y}" x2="${x2}" y2="${y}" class="${lineClass(c.node, next)}"/>`);
      }
    }
    for (const r of rows) {
      if (!r.from) continue;
      const x = boardX(r.from.col) + S / 2;
      const y1 = r.from.row * H + S + LABEL - 4;
      const y2 = r.row * H + S / 2;
      const first = cells.find((c) => c.row === r.row)!;
      const end = first.ghost || first.folded ? ghostX(r.startCol) : r.startCol * W;
      const cls = first.ghost ? "ghost-line" : lineClass(r.from.node, first.node);
      lines.push(`<path d="M${x} ${y1} V${y2 - 6} Q${x} ${y2} ${x + 6} ${y2} H${end}" class="${cls}"/>`);
    }
    this.svg.setAttribute("width", String(width));
    this.svg.setAttribute("height", String(height));
    this.svg.innerHTML = lines.join("");

    const frag = document.createDocumentFragment();
    for (const c of cells) {
      if (c.ghost) frag.append(...this.ghostCell(c, gb));
      else if (c.folded) frag.append(...this.hiddenCell(c, gb, marks));
      else frag.append(this.cell(c, selected, path, marks.get(c.node)!));
    }
    this.inner.replaceChildren(this.svg, frag);
  }

  private cell(c: Cell, selected: GNode, path: Set<GNode>, a: Assessment): HTMLElement {
    const n = c.node;
    const { placement, fx, hanging } = this.analysis(n.fen);
    const el = document.createElement("div");
    el.className = "gc";
    el.dataset.id = String(n.id);
    el.style.left = c.col * this.cellW + "px";
    el.style.top = c.row * this.cellH + "px";
    if (n === selected) el.classList.add("selected");
    else if (path.has(n)) el.classList.add("on-path");
    if (n.attention) el.classList.add("attention");
    if (n.cut) el.classList.add("cut");
    if (this.played.has(n)) el.classList.add("played");

    el.append(this.bar(n, a));

    const board = this.miniBoard(n, placement, fx, hanging);
    board.addEventListener("click", () => this.cb.select(n));
    onMenu(el, (x, y) => this.cb.menu(n, "board", x, y));
    el.append(board);

    const alts = alternatives(n, this.hints);
    if (alts) {
      const badge = document.createElement("button");
      badge.className = "gc-badge" + (n.expanded ? " open" : "");
      badge.textContent = (n.expanded ? "−" : "+") + alts;
      badge.title = n.expanded ? "Hide the alternatives" : `Show ${alts} alternative${alts > 1 ? "s" : ""}`;
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        this.cb.toggle(n);
      });
      el.append(badge);
    }

    const twins = this.meeting(n);
    if (twins.length) {
      el.classList.add("tw-" + this.twinColour.get(positionKey(n.fen)));
      el.append(this.twinBadge(n, twins));
    }

    // Line 1, the player's: the move with its mark; the position mark.
    const label = document.createElement("div");
    label.className = "gc-label";
    const move = document.createElement("span");
    move.className = "gc-move" + (n.origin === "engine" ? " from-engine" : "");
    move.textContent = n.uci ? `${n.moveNo} ${n.san}` : "Start";
    if (n.moveMark) {
      const m = document.createElement("span");
      m.className = "gc-move-mark mm-" + markClass(n.moveMark);
      m.textContent = n.moveMark;
      m.title = MOVE_MARK_TITLE[n.moveMark];
      move.append(m);
    }
    if (n.engineMark && this.hints) {
      const m = document.createElement("span");
      m.className = "gc-engine-mark mm-" + markClass(n.engineMark);
      m.textContent = n.engineMark;
      m.title = "Review: " + MOVE_MARK_TITLE[n.engineMark];
      move.append(m);
    }
    label.append(move);
    if (a.mark) {
      const p = document.createElement("span");
      p.className = "gc-pos-mark" + (a.own ? "" : " derived");
      p.textContent = a.mark;
      p.title = a.own
        ? "Your assessment: " + POS_MARK_TITLE[a.mark] + (a.derived && a.derived !== a.mark ? `\nYour lines after it say: ${a.derived}` : "")
        : (n.state !== "ongoing" ? "The game is over: "
          : a.twin ? `Follows from your marks on the lines after the same position (${lineText(a.twin)}): `
          : "Follows from your marks on the lines after it: ") + POS_MARK_TITLE[a.mark];
      label.append(p);
    }
    el.append(label);

    el.append(this.second(n, fx));
    return el;
  }

  /** The engine's evaluation, or the player's assessment (hatched) when the engine is off or
   *  has not looked at this board yet. */
  private bar(n: GNode, a: Assessment): HTMLElement {
    const whiteToMove = n.fen.split(" ")[1] === "w";
    const bar = document.createElement("div");
    bar.className = "gc-bar";
    let f = 0;
    const engineKnows = this.engineOn && (n.analysed > 0 || n.state !== "ongoing");
    if (engineKnows || n.state !== "ongoing") f = barFraction(n.score, n.state, whiteToMove);
    else if (a.mark) {
      f = POS_MARK_BAR[a.mark];
      bar.classList.add("own");
      if (!a.own) bar.classList.add("derived");
      bar.title = (a.own ? "Your assessment: " : "Follows from your marks: ") + POS_MARK_TITLE[a.mark];
    } else bar.classList.add("pending");
    if (!bar.classList.contains("pending")) bar.append(whitePart(f, this.flipped));
    return bar;
  }

  private miniBoard(n: GNode, placement: Placement, fx: Features, hanging: number[]): HTMLElement {
    const b = document.createElement("div");
    b.className = "mb";
    const add = (cls: string, sq: number, img?: string) => {
      const d = document.createElement("div");
      d.className = cls;
      const { left, top } = squarePos(sq, this.flipped);
      d.style.left = left + "%";
      d.style.top = top + "%";
      if (img) d.style.backgroundImage = `url("${img}")`;
      b.append(d);
    };
    if (n.lastMove) {
      add("mb-mark", n.lastMove[0]);
      add("mb-mark", n.lastMove[1]);
    }
    if (this.hints) b.append(...underMarks(fx, this.flipped));
    placement.forEach((p, sq) => p && add("mb-p", sq, pieceUrl(p)));
    if (this.hints) b.append(...overMarks(fx, hanging, this.flipped));
    return b;
  }

  /** Line 2: mate or draw if that is what the position is about; else the extra material;
   *  and a comment sign. */
  private second(n: GNode, fx: Features): HTMLElement {
    const row = document.createElement("div");
    row.className = "gc-second";
    const mate =
      n.state === "checkmate" ? (n.fen.split(" ")[1] === "w" ? -1 : 1)
        : this.engineOn && n.score && "mate" in n.score ? n.score.mate : 0;
    if (mate) {
      const g = document.createElement("span");
      g.className = "gc-chip " + (mate > 0 ? "white" : "black");
      g.textContent = n.state === "checkmate" ? "Mate" : `Mate in ${Math.abs(mate)}`;
      g.title = n.state === "checkmate" ? "Checkmate" : `${mate > 0 ? "White" : "Black"} mates in ${Math.abs(mate)}`;
      row.append(g);
    } else if (n.state !== "ongoing") {
      const g = document.createElement("span");
      g.className = "gc-chip draw";
      g.textContent = "Draw";
      g.title = n.state;
      row.append(g);
    } else if (this.hints) {
      const mat = materialView(fx);
      if (mat) row.append(mat);
    }
    const right = document.createElement("span");
    right.className = "gc-right";
    if (this.engineOn && n.state === "ongoing" && !mate) {
      const ev = document.createElement("span");
      ev.className = "gc-eval numeric";
      ev.textContent = scoreText(n.score, n.state);
      ev.title = n.analysed === 2 ? `Engine, deep search (depth ${n.depth})` : n.analysed ? `Engine, quick look (depth ${n.depth})` : "";
      right.append(ev);
    }
    if (n.cut) {
      const c = document.createElement("span");
      c.className = "gc-cut";
      c.textContent = "✂";
      c.title = "Not needed: another move already settles the position before it";
      right.append(c);
    }
    if (n.comment.trim()) {
      const c = document.createElement("span");
      c.className = "gc-comment";
      c.title = n.comment;
      c.innerHTML = COMMENT_ICON;
      right.append(c);
    }
    row.append(right);
    return row;
  }

  /** A folded engine line: the pill on the connector ("N moves": unfold the next move) and
   *  the faded final position (unfold the whole line). */
  private ghostCell(c: Cell, gb: number): HTMLElement[] {
    const n = c.node;
    const g = n.ghost!;
    const S = this.size;
    const left = c.col * this.cellW;
    const top = c.row * this.cellH;

    const pill = document.createElement("button");
    pill.className = "gc-ghost-pill";
    pill.style.left = left - GAP_X + 2 + "px";
    pill.style.width = GAP_X + S - gb - 4 + "px";
    pill.style.top = top + S / 2 - 15 + "px";
    pill.innerHTML = `<strong>${g.ucis.length}</strong><span>${g.ucis.length === 1 ? "move" : "moves"}</span>`;
    pill.title = `Engine line: ${g.text}\nClick: unfold the next move`;
    pill.addEventListener("click", () => this.cb.unfold(n, false));

    const el = document.createElement("div");
    el.className = "gc ghost";
    el.style.left = left + S - gb + "px";
    el.style.top = top + (S - gb) / 2 + "px";
    el.style.setProperty("--mb", gb + "px");

    const bar = document.createElement("div");
    bar.className = "gc-bar";
    const f = this.engineOn ? barFraction(g.score, g.state, g.fen.split(" ")[1] === "w") : 0;
    if (!this.engineOn) bar.classList.add("pending");
    if (this.engineOn) bar.append(whitePart(f, this.flipped));
    el.append(bar);

    const { placement, fx, hanging } = this.analysis(g.fen);
    const board = this.miniBoard({ ...n, lastMove: g.lastMove }, placement, fx, hanging);
    board.title = `Engine line: ${g.text}\nClick: unfold the whole line`;
    board.addEventListener("click", () => this.cb.unfold(n, true));
    onMenu(el, (x, y) => this.cb.menu(n, "ghost", x, y));
    el.append(board);

    const label = document.createElement("div");
    label.className = "gc-label";
    const move = document.createElement("span");
    move.className = "gc-move from-engine";
    move.textContent = `${g.moveNo} ${g.san}`;
    label.append(move);
    if (this.engineOn) {
      const ev = document.createElement("span");
      ev.className = "gc-eval numeric";
      ev.textContent = scoreText(g.score, g.state);
      label.append(ev);
    }
    el.append(label);
    return [pill, el];
  }

  /** A line the player hid: the pill on the connector ("N moves") and the faded end of the
   *  line, with the lines branching off it added up ("+N"). A click shows it again. */
  private hiddenCell(c: Cell, gb: number, marks: Map<GNode, Assessment>): HTMLElement[] {
    const n = c.node;
    const { end, plies, branches } = hiddenLine(n, this.hints);
    const S = this.size;
    const left = c.col * this.cellW;
    const top = c.row * this.cellH;
    const what = `Hidden: ${n.moveNo} ${n.san} … ${end.moveNo} ${end.san}` +
      (branches ? `, ${branches} more line${branches > 1 ? "s" : ""} branching off` : "");

    const pill = document.createElement("button");
    pill.className = "gc-ghost-pill hidden-line";
    pill.style.left = left - GAP_X + 2 + "px";
    pill.style.width = GAP_X + S - gb - 4 + "px";
    pill.style.top = top + S / 2 - 15 + "px";
    pill.innerHTML = `<strong>${plies}</strong><span>${plies === 1 ? "move" : "moves"}</span>`;
    pill.title = `${what}\nClick: show it again`;
    pill.addEventListener("click", () => this.cb.show(n));

    const el = document.createElement("div");
    el.className = "gc ghost hidden-line";
    el.style.left = left + S - gb + "px";
    el.style.top = top + (S - gb) / 2 + "px";
    el.style.setProperty("--mb", gb + "px");
    el.append(this.bar(end, marks.get(end)!));

    const { placement, fx, hanging } = this.analysis(end.fen);
    const board = this.miniBoard(end, placement, fx, hanging);
    board.title = `${what}\nClick: show it again`;
    board.addEventListener("click", () => this.cb.show(n));
    onMenu(el, (x, y) => this.cb.menu(n, "hidden", x, y));
    el.append(board);

    if (branches) {
      const badge = document.createElement("button");
      badge.className = "gc-badge";
      badge.textContent = `+${branches}`;
      badge.title = `${branches} line${branches > 1 ? "s" : ""} branching off the hidden line\nClick: show it again`;
      badge.addEventListener("click", () => this.cb.show(n));
      el.append(badge);
    }

    const label = document.createElement("div");
    label.className = "gc-label";
    const move = document.createElement("span");
    move.className = "gc-move";
    move.textContent = end === n || !end.uci ? `${n.moveNo} ${n.san}` : `${end.moveNo} ${end.san}`;
    label.append(move);
    // The line's value: the player's mark (own or backed up), else the engine's.
    const a = marks.get(n)!;
    if (a.mark) {
      const p = document.createElement("span");
      p.className = "gc-pos-mark" + (a.own ? "" : " derived");
      p.textContent = a.mark;
      p.title = "The hidden line: " + POS_MARK_TITLE[a.mark];
      label.append(p);
    } else if (this.engineOn && end.state === "ongoing" && end.analysed) {
      const ev = document.createElement("span");
      ev.className = "gc-eval numeric";
      ev.textContent = scoreText(end.score, end.state);
      label.append(ev);
    }
    el.append(label);
    return [pill, el];
  }

  /** The same position on other lines: a badge in the colour of the position. Hover lights up
   *  all its boards; a click goes to the next one. */
  private twinBadge(n: GNode, twins: GNode[]): HTMLElement {
    const b = document.createElement("button");
    b.className = "gc-twin";
    b.textContent = twins.length > 1 ? `⇄${twins.length}` : "⇄";
    const lines = twins.slice(0, 4).map((t) => "• " + lineText(t));
    if (twins.length > 4) lines.push(`• … ${twins.length - 4} more`);
    b.title = `Same position ${twins.length > 1 ? `in ${twins.length} other lines` : "in another line"}:\n${lines.join("\n")}\nClick: go there`;
    const light = (on: boolean) => {
      for (const t of [n, ...twins]) this.inner.querySelector(`.gc[data-id="${t.id}"]`)?.classList.toggle("twin-hl", on);
    };
    b.addEventListener("mouseenter", () => light(true));
    b.addEventListener("mouseleave", () => light(false));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const at = this.order.get(n)!;
      this.cb.jump(twins.find((t) => this.order.get(t)! > at) ?? twins[0]);
    });
    return b;
  }

  /** The twins of a board where its line meets theirs. Not the boards after, where both lines
   *  simply go on with the same moves: they get no badge. */
  private meeting(n: GNode): GNode[] {
    const twins = this.twins.get(n) ?? [];
    return twins.filter((t) => !n.parent || !t.parent || positionKey(n.parent.fen) !== positionKey(t.parent.fen));
  }

  /** The next board with the same position, in tree order (round). */
  nextTwin(n: GNode): GNode | null {
    const twins = this.twins.get(n);
    if (!twins) return null;
    const at = this.order.get(n)!;
    return twins.find((t) => this.order.get(t)! > at) ?? twins[0];
  }

  /** Lets the boards of these nodes flash once (after the next drawing). */
  pulse(nodes: GNode[]): void {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const t of nodes) {
        const el = this.inner.querySelector(`.gc[data-id="${t.id}"]`);
        if (!el) continue;
        el.classList.remove("twin-pulse");
        void (el as HTMLElement).offsetWidth;
        el.classList.add("twin-pulse");
      }
    }));
  }

  /** Scrolls so the board of this node is visible. */
  /** `center`: in the middle of the visible area (when the screen opens), not just inside it. */
  reveal(node: GNode, center = false): void {
    const el = this.inner.querySelector<HTMLElement>(`.gc[data-id="${node.id}"]`);
    const where = center ? "center" : "nearest";
    el?.scrollIntoView({ block: where, inline: where });
  }
}

const HOLD_MS = 500;
/** A finger that moves further than this (px) scrolls; it does not hold. */
const HOLD_SLOP = 10;

/** Asks for the context menu of a cell: a right click, or a finger held on it (Safari on the
 *  iPad sends no "contextmenu" event). Touch events, not pointer events: they keep coming to
 *  the touched element when a redraw (the engine's results) replaces it meanwhile. */
function onMenu(el: HTMLElement, open: (x: number, y: number) => void): void {
  let timer = 0;
  let held = false; // this touch has opened the menu
  let x = 0;
  let y = 0;
  const stop = () => clearTimeout(timer);
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    stop();
    if (held) return; // Android sends this too, after a hold
    held = e.pointerType === "touch";
    open(e.clientX, e.clientY);
  });
  el.addEventListener("touchstart", (e) => {
    stop();
    held = false;
    if (e.touches.length > 1) return;
    x = e.touches[0].clientX;
    y = e.touches[0].clientY;
    timer = window.setTimeout(() => {
      held = true;
      open(x, y);
    }, HOLD_MS);
  }, { passive: true });
  el.addEventListener("touchmove", (e) => {
    if (held) {
      if (e.cancelable) e.preventDefault(); // scrolling would close the menu
      return;
    }
    const t = e.touches[0];
    if (Math.hypot(t.clientX - x, t.clientY - y) > HOLD_SLOP) stop();
  }, { passive: false });
  el.addEventListener("touchend", (e) => {
    stop();
    if (held && e.cancelable) e.preventDefault(); // no click on what is now under the finger
  });
  el.addEventListener("touchcancel", stop);
}

/** The moves from the start to this board, e.g. "1. d4 e6 2. e4". */
export function lineText(n: GNode): string {
  const moves: GNode[] = [];
  for (let p: GNode | null = n; p?.parent; p = p.parent) moves.unshift(p);
  return moves.map((m, i) => (i === 0 || m.moveNo.endsWith(".") ? `${m.moveNo} ${m.san}` : m.san)).join(" ");
}

/** The white part of a bar, growing from White's side (the bottom, or the top when the
 *  boards are flipped): half at 0, all at +1. */
function whitePart(f: number, flipped: boolean): HTMLElement {
  const w = document.createElement("div");
  w.className = "gc-bar-white" + (flipped ? " from-top" : "");
  w.style.height = 50 + f * 50 + "%";
  return w;
}

function markClass(m: string): string {
  return { "!!": "brilliant", "!": "good", "!?": "interesting", "?!": "dubious", "?": "mistake", "??": "blunder" }[m] ?? "";
}

const COMMENT_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 3.5A1.5 1.5 0 0 1 3.5 2h9A1.5 1.5 0 0 1 14 3.5v6a1.5 1.5 0 0 1-1.5 1.5H7l-3 3v-3h-.5A1.5 1.5 0 0 1 2 9.5z" fill="currentColor"/></svg>';

/** The extra pieces, as icons in the colour of the side that has them ("+3" after more than four). */
export function materialView(fx: Features): HTMLElement | null {
  const { white, black } = fx.extra;
  if (!white.length && !black.length) return null;
  const box = document.createElement("span");
  box.className = "gc-material";
  const words = (side: string, ps: PieceType[]) => `${side}: ${ps.join(" ")}`;
  box.title = [white.length ? words("White has more", white) : "", black.length ? words("Black has more", black) : ""]
    .filter(Boolean)
    .join("\n");
  const add = (ps: PieceType[], w: boolean) => {
    for (const p of ps.slice(0, 4)) {
      const i = document.createElement("span");
      i.className = "gc-piece";
      i.style.backgroundImage = `url("${pieceUrl((w ? p : p.toLowerCase()) as never)}")`;
      box.append(i);
    }
    if (ps.length > 4) box.append(`+${ps.length - 4}`);
  };
  add(white, true);
  if (white.length && black.length) box.append(" vs ");
  add(black, false);
  if (fx.material) {
    const v = document.createElement("span");
    v.className = "gc-material-sum";
    v.textContent = (fx.material > 0 ? "+" : "−") + Math.abs(fx.material);
    box.append(v);
  }
  return box;
}
