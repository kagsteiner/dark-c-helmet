// The Progress screen: all 960 Chess960 start positions as tiles, with the games played on
// this device. The upper left half of a tile is the player as White, the lower right as Black.
// Wins count with the gold star, against Dark C. Helmet also with the silver one.
import { chess960Fen } from "../chess/chess960.ts";
import type { PieceCode } from "../chess/fen.ts";
import type { Side } from "../play/clocks.ts";
import type { PlayController } from "../play/controller.ts";
import {
  allWonAgainstEngine,
  level,
  loadRecords,
  OPPONENT_NAMES,
  OPPONENTS,
  progressByPosition,
  type OpponentKey,
  type PositionProgress,
} from "../play/history.ts";
import { chooseNewGame, type Choices } from "../play/new-game.ts";
import { pieceUrl } from "../ui/board.ts";
import type { Screen } from "../ui/shell.ts";
import { fischerEggOnce } from "./fischer-egg.ts";
import { loadAtlas, type Atlas, type AtlasEntry } from "../progress/atlas-data.ts";
import { exampleEntries, lookById, LOOKS } from "../progress/atlas-looks.ts";
import { showStartCard } from "../start-cards/start-card.ts";
import "../styles/progress.css";

const COLS = 32;
const CELL = 20;
const STANDARD = 518;

function backRank(n: number): string {
  return chess960Fen(n).split(" ")[0].split("/")[7];
}

type View = "games" | "atlas";
const LOOK_KEY = "atlas-look";

export function progressScreen(controller: PlayController): Screen {
  let filter: OpponentKey | null = null;
  let selected: number | null = null;
  let view: View = "games";
  let lookId: string | null = localStorage.getItem(LOOK_KEY);

  return {
    mount(root) {
      const showLooks = import.meta.env.DEV || /[?&]looks\b/.test(location.hash);
      root.innerHTML = `
        <section class="page progress">
          <h1 class="title">Chess960 progress</h1>
          <div class="segmented pg-view" role="radiogroup" aria-label="View">
            <label><input type="radio" name="view" value="games" checked>Your games</label>
            <label><input type="radio" name="view" value="atlas">Atlas</label>
          </div>
          <p class="muted pg-games">Each tile is one of the 960 start positions, numbered from 0 at the top left to 959
            at the bottom right. The upper left half shows your games as White, the lower right half your
            games as Black. Only wins with the gold star count, or with the silver star against
            Dark C. Helmet. Position 518, standard chess, has a frame.</p>
          <p class="muted pg-atlas">The same 960 start positions, as the engine played them against itself: which
            are quiet, which are sharp, and which favour White or Black. Tap one to see it.</p>
          <div class="segmented pg-opp pg-games" role="radiogroup" aria-label="Opponent">
            <label><input type="radio" name="opp" value="" checked>All</label>
            ${OPPONENTS.map((o) => `<label><input type="radio" name="opp" value="${o}">${o === "engine" ? "Engine" : o}</label>`).join("")}
          </div>
          <dl class="pg-stats numeric pg-games"></dl>
          <label class="pg-look small pg-atlas" ${showLooks ? "" : "hidden"}>Look
            <select>${LOOKS.map((l) => `<option value="${l.id}">${l.name}</option>`).join("")}</select>
          </label>
          <svg class="pg-grid" viewBox="0 0 ${COLS * CELL} ${(960 / COLS) * CELL}" role="img"
            aria-label="The 960 start positions"></svg>
          <ul class="pg-legend small muted pg-games">
            <li><i class="lv-n"></i>Not played</li>
            <li><i class="lv-0"></i>Played, no win with a star</li>
            <li><i class="lv-1"></i>Beat 1300</li>
            <li><i class="lv-2"></i>Beat 1600</li>
            <li><i class="lv-3"></i>Beat the engine</li>
          </ul>
          <div class="pg-atlas-legend small muted pg-atlas"></div>
          <div class="pg-detail" hidden></div>
          <div class="pg-actions pg-games"><button class="btn-secondary" data-action="random">Play one I haven't won yet</button></div>
          <p class="small pg-games">Challenges against the engine: <a href="#/achievements">your achievements</a></p>
          <p class="pg-none small muted" hidden></p>
        </section>`;
      const $ = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
      const svg = $<SVGSVGElement>(".pg-grid");
      let progress = new Map<number, PositionProgress>();
      let alive = true;

      const play = async (n: number, color: Side) => {
        const preset: Partial<Choices> = { variant: "chess960", start960: "number", number960: n, color };
        if (filter) preset.opponent = filter === "engine" ? "engine" : `human-${filter}`;
        const setup = await chooseNewGame(undefined, preset);
        if (!setup) return;
        controller.start(setup);
        location.hash = "#/play";
      };

      const renderStats = () => {
        let pw = 0, pb = 0, ww = 0, wb = 0, both = 0;
        for (let n = 0; n < 960; n++) {
          const p = progress.get(n);
          const a = level(p, "w", filter), b = level(p, "b", filter);
          if (a >= 0) pw++;
          if (b >= 0) pb++;
          if (a > 0) ww++;
          if (b > 0) wb++;
          if (a > 0 && b > 0) both++;
        }
        $(".pg-stats").innerHTML = `
          <div><dt>As White</dt><dd>${pw} played, ${ww} won</dd></div>
          <div><dt>As Black</dt><dd>${pb} played, ${wb} won</dd></div>
          <div><dt>Won with both colours</dt><dd>${both} of 960</dd></div>`;
      };

      const renderGrid = () => {
        if (view === "atlas") return renderAtlasGrid();
        let h = "";
        for (let n = 0; n < 960; n++) {
          const x = (n % COLS) * CELL, y = Math.floor(n / COLS) * CELL;
          const p = progress.get(n);
          const lw = level(p, "w", filter), lb = level(p, "b", filter);
          const cls = (lv: number) => (lv < 0 ? "lv-n" : `lv-${lv}`);
          const frame = n === STANDARD ? " standard" : "";
          const sel = n === selected ? " selected" : "";
          h += `<g data-n="${n}"><path class="${cls(lw)}" d="M${x + 1} ${y + 1}h18L${x + 1} ${y + 19}z"/>` +
            `<path class="${cls(lb)}" d="M${x + 19} ${y + 1}v18h-18z"/>` +
            `<rect class="tile${frame}${sel}" x="${x + 1}" y="${y + 1}" width="18" height="18" rx="2"/></g>`;
        }
        svg.innerHTML = h;
      };

      // --- the atlas view: the tiles are drawn by the chosen look (progress/atlas-looks.ts) ---
      const renderAtlasGrid = () => {
        const look = lookById(lookId);
        let h = "";
        for (let n = 0; n < 960; n++) {
          const x = (n % COLS) * CELL, y = Math.floor(n / COLS) * CELL;
          const e = atlas?.entries[n];
          const frame = n === STANDARD ? " standard" : "";
          const sel = n === selected ? " selected" : "";
          h += `<g data-n="${n}">${e && atlas ? look.tile(e, atlas.stats, { x: x + 1, y: y + 1, size: 18 }) : ""}` +
            `<rect class="tile${frame}${sel}" x="${x + 1}" y="${y + 1}" width="18" height="18" rx="2"/></g>`;
        }
        svg.innerHTML = h;
      };

      const renderAtlasLegend = () => {
        const el = $<HTMLElement>(".pg-atlas-legend");
        if (!atlas) {
          el.textContent = atlasMissing ? "The atlas can't be loaded right now." : "Loading the atlas…";
          return;
        }
        const look = lookById(lookId);
        const examples = exampleEntries(atlas.stats)
          .map(({ label, entry }) =>
            `<li><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">${look.tile(entry, atlas!.stats, { x: 1, y: 1, size: 18 })}` +
            `<rect class="tile" x="1" y="1" width="18" height="18" rx="2"/></svg>${label}</li>`)
          .join("");
        el.innerHTML = `<p>${look.help}</p><ul class="pg-examples">${examples}</ul>`;
      };

      /** "Sharper than 82% of the start positions." and the like. */
      const atlasFacts = (e: AtlasEntry) => {
        const p = (r: number) => Math.round(100 * r);
        const sharp = e.sharpnessRank >= 0.5
          ? `Sharper than ${p(e.sharpnessRank)}% of the start positions.`
          : `Quieter than ${p(1 - e.sharpnessRank)}% of the start positions.`;
        const side = e.balanceRank >= 0.5
          ? `Better for White than ${p(e.balanceRank)}% of them.`
          : `Better for Black than ${p(1 - e.balanceRank)}% of them.`;
        return `<p class="small">In ${e.games} engine games White won ${e.white}, ${e.draw} were drawn and Black won ${e.black}.
          ${sharp} ${side}</p>`;
      };

      const tallyText = (p: PositionProgress | undefined, side: Side, o: OpponentKey) => {
        const t = p?.games[side][o];
        if (!t?.played) return `<span class="muted">not played</span>`;
        const games = t.played === 1 ? "1 game" : `${t.played} games`;
        return t.wins ? `${games}, ${t.wins} won` : games;
      };

      const renderDetail = () => {
        const el = $<HTMLElement>(".pg-detail");
        el.hidden = selected === null;
        if (selected === null) return;
        const n = selected;
        const p = progress.get(n);
        const rank = [...backRank(n)]
          .map((c) => `<img src="${pieceUrl(c as PieceCode)}" alt="${c}">`)
          .join("");
        el.innerHTML = `
          <h2 class="section-title">No. ${n}${n === STANDARD ? " (standard chess)" : ""}</h2>
          <div class="pg-rank" aria-label="White's pieces: ${backRank(n)}">${rank}</div>
          ${view === "atlas" ? `${atlas?.entries[n] ? atlasFacts(atlas.entries[n]!) : ""}
          <div class="pg-actions"><button class="btn-secondary" data-action="card">About this start position</button></div>` : ""}
          <table class="pg-table small numeric" ${view === "atlas" ? "hidden" : ""}>
            <thead><tr><th></th><th>As White</th><th>As Black</th></tr></thead>
            <tbody>${OPPONENTS.map(
              (o) => `<tr><th>${OPPONENT_NAMES[o]}</th><td>${tallyText(p, "w", o)}</td><td>${tallyText(p, "b", o)}</td></tr>`,
            ).join("")}</tbody>
          </table>
          <div class="pg-actions">
            <button class="btn-primary" data-action="white">Play as White</button>
            <button class="btn-secondary" data-action="black">Play as Black</button>
            <a class="small" href="#/analysis?${new URLSearchParams({ fen: chess960Fen(n), chess960: "1" })}">Analyze</a>
          </div>`;
      };

      const render = () => {
        for (const el of root.querySelectorAll<HTMLElement>(".pg-games")) el.hidden = view !== "games";
        for (const el of root.querySelectorAll<HTMLElement>(".pg-atlas")) el.hidden = view !== "atlas";
        $<HTMLElement>(".pg-look").hidden = view !== "atlas" || !showLooks;
        $(".title").textContent = view === "atlas" ? "Chess960 atlas" : "Chess960 progress";
        renderStats();
        renderGrid();
        if (view === "atlas") renderAtlasLegend();
        renderDetail();
      };

      let atlas: Atlas | null = null;
      let atlasMissing = false;
      const showAtlas = () => {
        if (atlas) return;
        loadAtlas().then((a) => {
          if (!alive) return;
          atlas = a;
          atlasMissing = !a;
          render();
        });
      };

      root.querySelector(".pg-view")!.addEventListener("change", (e) => {
        view = (e.target as HTMLInputElement).value as View;
        if (view === "atlas") showAtlas();
        render();
      });
      const lookSelect = $<HTMLSelectElement>(".pg-look select");
      lookSelect.value = lookById(lookId).id;
      lookSelect.addEventListener("change", () => {
        lookId = lookSelect.value;
        localStorage.setItem(LOOK_KEY, lookId);
        render();
      });

      svg.addEventListener("click", (e) => {
        const g = (e.target as Element).closest<SVGGElement>("g[data-n]");
        if (!g) return;
        selected = Number(g.dataset.n);
        renderGrid();
        renderDetail();
        $(".pg-detail").scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
      root.querySelector(".pg-opp")!.addEventListener("change", (e) => {
        const v = (e.target as HTMLInputElement).value;
        filter = v || null;
        render();
      });
      // On the page, not on root: root outlives this screen, and a listener there would add up
      // with every visit, opening one dialog per visit.
      $(".page.progress").addEventListener("click", (e) => {
        const action = (e.target as Element).closest<HTMLElement>("[data-action]")?.dataset.action;
        if (selected !== null && (action === "white" || action === "black")) play(selected, action === "white" ? "w" : "b");
        else if (selected !== null && action === "card") showStartCard(selected);
        else if (action === "random") {
          const open: [number, Side][] = [];
          for (let n = 0; n < 960; n++)
            for (const s of ["w", "b"] as Side[]) if (level(progress.get(n), s, filter) <= 0) open.push([n, s]);
          const none = $<HTMLElement>(".pg-none");
          none.hidden = open.length > 0;
          none.textContent = "You have won every position with both colours. Well done.";
          if (open.length) {
            const [n, s] = open[Math.floor(Math.random() * open.length)];
            play(n, s);
          }
        }
      });

      // Restores the view and filter chosen before, then loads the games.
      if (filter) root.querySelector<HTMLInputElement>(`input[name="opp"][value="${filter}"]`)!.checked = true;
      root.querySelector<HTMLInputElement>(`input[name="view"][value="${view}"]`)!.checked = true;
      if (view === "atlas") showAtlas();
      render();
      loadRecords().then((records) => {
        if (!alive) return;
        progress = progressByPosition(records);
        render();
        if (allWonAgainstEngine(progress)) void fischerEggOnce(svg);
      });
      return () => {
        alive = false;
      };
    },
  };
}
