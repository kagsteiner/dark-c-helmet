// The start position card of a Chess960 position, shown as a sheet. Cards are added one
// position at a time (tools/start-cards/run.py); a position without a card says so.
import type { PieceCode } from "../chess/fen.ts";
import { backRank } from "../chess/chess960.ts";
import { pieceUrl } from "../ui/board.ts";
import { cardPoints, pawns, slowPieces, type StartCard } from "./card-text.ts";
import "../styles/start-card.css";

const cache = new Map<number, Promise<StartCard | null>>();

/** The card of start position n, or null if it has not been made yet (or cannot be loaded). */
export function loadCard(n: number): Promise<StartCard | null> {
  let p = cache.get(n);
  if (!p) {
    const url = new URL(`start-cards/${n}.json`, new URL(import.meta.env.BASE_URL, location.href));
    p = fetch(url)
      .then(async (r) => {
        // The dev server answers a missing file with the app's page: not JSON, so no card.
        if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
        const card = (await r.json()) as StartCard;
        return card.n === n ? card : null;
      })
      .catch(() => null);
    p.then((c) => {
      if (!c) cache.delete(n); // ask again next time: the card may be there by then
    });
    cache.set(n, p);
  }
  return p;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The start position as a small board: the engine's first choice as an arrow, White's
 *  undefended pawns and slow pieces marked. */
function boardSvg(code: string, card: StartCard | null): string {
  const sz = 40;
  const rows: (string | null)[][] = [
    [...code.toLowerCase()],
    Array(8).fill("p"),
    ...Array.from({ length: 4 }, () => Array(8).fill(null)),
    Array(8).fill("P"),
    [...code],
  ];
  const sq = (name: string) => ({ x: (name.charCodeAt(0) - 97) * sz, y: (8 - Number(name[1])) * sz });
  const out: string[] = [`<svg viewBox="0 0 ${8 * sz} ${8 * sz}" class="sc-board" role="img" aria-label="Start position ${code}">`];
  for (let r = 0; r < 8; r++)
    for (let f = 0; f < 8; f++)
      out.push(`<rect x="${f * sz}" y="${r * sz}" width="${sz}" height="${sz}" class="${(f + r) % 2 ? "sc-dark" : "sc-light"}"/>`);
  if (card) {
    for (const p of card.loosePawns) {
      const { x, y } = sq(p);
      out.push(`<circle cx="${x + sz / 2}" cy="${y + sz / 2}" r="${sz * 0.46}" class="sc-loose"/>`);
    }
    for (const p of slowPieces(card)) {
      const { x, y } = sq(p.square);
      out.push(`<rect x="${x + 2.5}" y="${y + 2.5}" width="${sz - 5}" height="${sz - 5}" rx="3" class="sc-slow"/>`);
    }
  }
  rows.forEach((row, r) =>
    row.forEach((p, f) => {
      if (p) out.push(`<image href="${pieceUrl(p as PieceCode)}" x="${f * sz}" y="${r * sz}" width="${sz}" height="${sz}"/>`);
    }),
  );
  if (card?.first[0]) {
    const a = sq(card.first[0].uci.slice(0, 2));
    const b = sq(card.first[0].uci.slice(2, 4));
    const h = sz / 2;
    out.push(
      `<defs><marker id="sc-head" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="2.6" markerHeight="2.6" orient="auto"><path d="M0 0L10 5L0 10z" class="sc-arrow-head"/></marker></defs>`,
      `<line x1="${a.x + h}" y1="${a.y + h}" x2="${b.x + h}" y2="${b.y + h}" class="sc-arrow" marker-end="url(#sc-head)"/>`,
    );
  }
  out.push("</svg>");
  return out.join("");
}

/** A bar of shares with a label in each part that is wide enough. */
function bar(parts: [number, string, string][]): string {
  const total = parts.reduce((s, [v]) => s + v, 0) || 1;
  return `<div class="sc-bar">${parts
    .filter(([v]) => v > 0)
    .map(([v, cls, title]) => {
      const p = Math.round((100 * v) / total);
      return `<span class="${cls}" style="flex:${v}" title="${title}: ${p}%">${p >= 9 ? `${p}%` : ""}</span>`;
    })
    .join("")}</div>`;
}

function castleRow(label: string, c: StartCard["castle"]["white"]): string {
  return `<div class="sc-crow"><span>${label}</span>${bar([
    [c.short, "sc-short", "Short castling"],
    [c.long, "sc-long", "Long castling"],
    [c.none, "sc-none", "Did not castle"],
  ])}<span class="muted">${c.avgMove ? `move ${Math.round(c.avgMove)}` : ""}</span></div>`;
}

/** The card's content (the sheet adds the title and buttons). */
export function cardHtml(n: number, card: StartCard | null): string {
  const code = backRank(n);
  if (!card)
    return `${boardSvg(code, null)}
      <p>The engine hasn't studied this position yet. Cards are being added one start position at a time.</p>`;
  const { white, draw, black } = card.results;
  // Every share in the legend too: a small part of the bar has no room for its number.
  const share = (v: number) => `<b class="numeric">${Math.round((100 * v) / (white + draw + black || 1))}%</b>`;
  return `${boardSvg(code, card)}
    <div class="sc-legend small muted"><span><i class="sc-k-arrow"></i>engine's first choice</span><span><i class="sc-k-loose"></i>pawn without defender</span>${
      slowPieces(card).length ? `<span><i class="sc-k-slow"></i>slow to get out</span>` : ""
    }</div>
    <ul class="sc-points">${cardPoints(card).map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
    <section>
      <h3 class="sc-h">Good first moves for White</h3>
      <ol class="sc-moves">${card.first
        .map((m) => `<li><b>${esc(m.san)}</b><span class="muted numeric">${pawns(m.cp)}</span><span class="small muted">${esc(m.line)}</span></li>`)
        .join("")}</ol>
    </section>
    <section>
      <h3 class="sc-h">Castling in the engine's games</h3>
      ${castleRow("White", card.castle.white)}${castleRow("Black", card.castle.black)}
      <div class="sc-legend small muted"><span><i class="sc-short"></i>short</span><span><i class="sc-long"></i>long</span><span><i class="sc-none"></i>not castled</span></div>
    </section>
    <section>
      <h3 class="sc-h">How the games went</h3>
      ${bar([
        [white, "sc-white", "White won"],
        [draw, "sc-draw", "Drawn"],
        [black, "sc-black", "Black won"],
      ])}
      <div class="sc-legend small muted"><span><i class="sc-white"></i>White won ${share(white)}</span><span><i class="sc-draw"></i>drawn ${share(draw)}</span><span><i class="sc-black"></i>Black won ${share(black)}</span></div>
    </section>
    <p class="small muted">From ${card.games} games of the engine against itself (a few seconds each), ${card.avgMoves ?? "?"} moves on average.</p>`;
}

/** Opens the card of start position n as a sheet. */
export function showStartCard(n: number): void {
  const dialog = document.createElement("dialog");
  dialog.className = "sheet start-card";
  dialog.setAttribute("aria-label", `Chess960 no. ${n}`);
  dialog.innerHTML = `
    <div class="sheet-body">
      <h2 class="title">Chess960 no. ${n} <span class="sc-code muted">${backRank(n)}</span></h2>
      <div class="sc-content"><p class="muted">Loading…</p></div>
      <div class="sheet-actions"><button class="btn-primary" data-action="close">Close</button></div>
    </div>`;
  document.body.append(dialog);
  dialog.querySelector('[data-action="close"]')!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close(); // a tap on the backdrop
  });
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
  void loadCard(n).then((card) => {
    dialog.querySelector(".sc-content")!.innerHTML = cardHtml(n, card);
  });
}
