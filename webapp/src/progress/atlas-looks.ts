// Looks of the atlas: how one start position's tile is drawn. Each look is one object in
// LOOKS; the Progress screen offers them all in its look picker (#/progress?looks), so new
// ideas can be tried side by side. A look draws only the inside of its tile; the frame,
// the selection and the legend come from the screen (the legend shows example tiles drawn
// by the look itself, see exampleEntries).
//
// Colours come from CSS variables (tokens.css), so every look follows light and dark mode:
//   --atlas-white  White's wins      --atlas-black  Black's wins      --atlas-even  neither
// The convention of the Progress grid holds here too: upper left is White, lower right Black.
import { scale, type AtlasEntry, type AtlasStats } from "./atlas-data.ts";

export interface TileBox {
  x: number;
  y: number;
  size: number;
}

export interface AtlasLook {
  id: string;
  name: string;
  /** One or two short sentences: how to read the tiles. */
  help: string;
  tile(e: AtlasEntry, s: AtlasStats, box: TileBox): string;
}

const pct = (t: number) => `${Math.round(t * 100)}%`;
/** A colour between `to` (t = 1) and the neutral colour (t = 0). */
const toward = (to: string, t: number) => `color-mix(in oklab, var(${to}) ${pct(t)}, var(--atlas-even))`;
const tri = {
  white: (b: TileBox) => `M${b.x} ${b.y}h${b.size}L${b.x} ${b.y + b.size}z`,
  black: (b: TileBox) => `M${b.x + b.size} ${b.y}v${b.size}h${-b.size}z`,
};
const rect = (b: TileBox, fill: string, extra = "") =>
  `<rect x="${b.x}" y="${b.y}" width="${b.size}" height="${b.size}" rx="2" style="fill:${fill}" ${extra}/>`;

/** -1 (best for Black) .. +1 (best for White); 0 is a level position or, relative, the average one. */
function lean(e: AtlasEntry, s: AtlasStats, relative: boolean): number {
  const mid = relative ? s.balance : 0;
  const lo = s.balanceQ(0.02) - mid, hi = s.balanceQ(0.98) - mid;
  const v = e.balanceEst - mid;
  return v >= 0 ? Math.min(1, v / Math.max(hi, 1e-6)) : -Math.min(1, v / Math.min(lo, -1e-6));
}

const leanColour = (l: number) => (l >= 0 ? toward("--atlas-white", l) : toward("--atlas-black", -l));

/** Two halves: the colour strength of each half is how often that side won. */
function halves(sameScale: boolean): AtlasLook {
  return {
    id: sameScale ? "halves" : "halves-each",
    name: sameScale ? "Two halves" : "Two halves, each side on its own",
    help: sameScale
      ? "The upper left half shows how often White won, the lower right how often Black won, on one scale. Pale tiles are quiet: most games were drawn."
      : "The upper left half shows how often White won, the lower right how often Black won, each compared with that side's average. Pale tiles are quiet.",
    tile(e, s, b) {
      const top = s.whiteQ(0.98);
      const tw = sameScale ? scale(e.whiteEst, 0, top) : scale(e.whiteEst, s.whiteQ(0.02), s.whiteQ(0.98));
      const tb = sameScale ? scale(e.blackEst, 0, top) : scale(e.blackEst, s.blackQ(0.02), s.blackQ(0.98));
      return `<path d="${tri.white(b)}" style="fill:var(--atlas-white);fill-opacity:${(0.06 + 0.94 * tw).toFixed(2)}"/>` +
        `<path d="${tri.black(b)}" style="fill:var(--atlas-black);fill-opacity:${(0.06 + 0.94 * tb).toFixed(2)}"/>`;
    },
  };
}

/** Colour for the balance, size for the sharpness. */
function colourSize(relative: boolean): AtlasLook {
  return {
    id: relative ? "colour-size-rel" : "colour-size",
    name: relative ? "Colour and size, against the average" : "Colour and size",
    help: relative
      ? "The colour shows which side does better than in the average position; a big square means a sharp position, a small one a quiet one."
      : "The colour shows which side wins more often; a big square means a sharp position, a small one a quiet one.",
    tile(e, s, b) {
      const k = 0.3 + 0.7 * e.sharpnessRank;
      const size = b.size * k, off = (b.size - size) / 2;
      return rect({ x: b.x + off, y: b.y + off, size }, leanColour(lean(e, s, relative)));
    },
  };
}

/** One colour per tile: hue for the balance, fading out when the position is quiet. */
const fading: AtlasLook = {
  id: "fading",
  name: "Colour that fades when quiet",
  help: "The colour shows which side does better than in the average position. The stronger the colour, the sharper the position; quiet positions are pale.",
  tile(e, s, b) {
    const l = lean(e, s, true);
    const strength = 0.15 + 0.85 * e.sharpnessRank;
    const base = l >= 0 ? "--atlas-white" : "--atlas-black";
    return rect(b, toward(base, Math.max(0.12, Math.abs(l)) * strength));
  },
};

/** A dot that drifts towards the side that does well; its size is the sharpness. */
const drift: AtlasLook = {
  id: "drift",
  name: "Drifting dots",
  help: "Each dot drifts to the upper left when White does better than in the average position, to the lower right when Black does. Big dots are sharp positions, small ones quiet.",
  tile(e, s, b) {
    const l = lean(e, s, true);
    const r = b.size * (0.12 + 0.24 * e.sharpnessRank);
    const reach = (b.size / 2 - r) * l;
    const cx = b.x + b.size / 2 - reach, cy = b.y + b.size / 2 - reach;
    return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" style="fill:${leanColour(l)}"/>`;
  },
};

/** The results as a tiny bar, like on the card: White wins, draws, Black wins. */
const bars: AtlasLook = {
  id: "bars",
  name: "Result bars",
  help: "Each tile is a small results bar from top to bottom: White's wins, draws, Black's wins.",
  tile(e, _s, b) {
    const h1 = b.size * e.whiteShare, h3 = b.size * e.blackShare;
    return rect(b, "var(--atlas-even)") +
      `<rect x="${b.x}" y="${b.y}" width="${b.size}" height="${h1.toFixed(1)}" style="fill:var(--atlas-white)"/>` +
      `<rect x="${b.x}" y="${(b.y + b.size - h3).toFixed(1)}" width="${b.size}" height="${h3.toFixed(1)}" style="fill:var(--atlas-black)"/>`;
  },
};

export const LOOKS: AtlasLook[] = [halves(true), halves(false), colourSize(false), colourSize(true), fading, drift, bars];

export const DEFAULT_LOOK = "halves";

export function lookById(id: string | null): AtlasLook {
  return LOOKS.find((l) => l.id === id) ?? LOOKS.find((l) => l.id === DEFAULT_LOOK)!;
}

/** Made-up positions for the legend: what a quiet, a sharp, a White and a Black tile look like. */
export function exampleEntries(s: AtlasStats): { label: string; entry: AtlasEntry }[] {
  const make = (balanceP: number, sharpP: number): AtlasEntry => {
    const balanceEst = s.balanceQ(balanceP), sharpnessEst = s.sharpnessQ(sharpP);
    const whiteEst = (sharpnessEst + balanceEst) / 2, blackEst = (sharpnessEst - balanceEst) / 2;
    return {
      n: -1, games: 100, white: 0, draw: 0, black: 0,
      whiteShare: whiteEst, drawShare: 1 - sharpnessEst, blackShare: blackEst,
      balance: balanceEst, sharpness: sharpnessEst, balanceEst, sharpnessEst, whiteEst, blackEst,
      balanceRank: balanceP, sharpnessRank: sharpP,
    };
  };
  return [
    { label: "Quiet", entry: make(0.5, 0.03) },
    { label: "Sharp", entry: make(0.5, 0.97) },
    { label: "Best for White", entry: make(0.97, 0.5) },
    { label: "Best for Black", entry: make(0.03, 0.5) },
  ];
}
