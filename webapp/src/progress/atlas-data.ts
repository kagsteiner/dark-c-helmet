// The atlas: how the 960 start positions play, from the engine's self-play games (the start
// position cards, summed up in public/start-cards/atlas.json by tools/start-cards/atlas.py).
//
// Two measures per position:
//   balance   = (White wins - Black wins) / games, from -1 (Black always wins) to +1
//   sharpness = (White wins + Black wins) / games, the share of decisive games
// Both are noisy: a position's games are a sample. The "estimate" values pull each position
// towards the average of all positions by as much as chance alone could explain (empirical
// Bayes); the looks should prefer them, so that a tile doesn't stand out by luck.

export interface AtlasRaw {
  version: number;
  games: number[];
  white: number[];
  draw: number[];
  black: number[];
}

export interface AtlasEntry {
  n: number;
  games: number;
  white: number;
  draw: number;
  black: number;
  /** Raw shares, 0..1. */
  whiteShare: number;
  drawShare: number;
  blackShare: number;
  /** Raw measures (see above). */
  balance: number;
  sharpness: number;
  /** Estimates pulled towards the average by their noise. */
  balanceEst: number;
  sharpnessEst: number;
  whiteEst: number;
  blackEst: number;
  /** Rank of the estimate among all positions, 0 (lowest) .. 1 (highest). */
  balanceRank: number;
  sharpnessRank: number;
}

export interface AtlasStats {
  /** Averages over all positions with games. */
  balance: number;
  sharpness: number;
  white: number;
  black: number;
  /** How much of the spread between positions is real (0..1), at the typical game count. */
  balanceReliability: number;
  sharpnessReliability: number;
  /** Quantiles of the estimates, for scaling: q(p) with p in 0..1. */
  balanceQ: (p: number) => number;
  sharpnessQ: (p: number) => number;
  whiteQ: (p: number) => number;
  blackQ: (p: number) => number;
}

export interface Atlas {
  entries: (AtlasEntry | null)[];
  stats: AtlasStats;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const variance = (xs: number[]) => {
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1);
};

function quantiles(xs: number[]): (p: number) => number {
  const s = [...xs].sort((a, b) => a - b);
  return (p) => (s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))] : 0);
}

function ranks(xs: number[]): number[] {
  const order = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  order.forEach(([, i], k) => (out[i] = xs.length > 1 ? k / (xs.length - 1) : 0.5));
  return out;
}

/** Shrinks values towards their mean: each by the share of its spread that is not noise. */
function shrink(values: number[], noiseVar: number[]): { est: number[]; reliability: number } {
  const m = mean(values);
  const trueVar = Math.max(0, variance(values) - mean(noiseVar));
  const est = values.map((v, i) => m + (trueVar / (trueVar + noiseVar[i] || 1)) * (v - m));
  const typicalNoise = mean(noiseVar);
  return { est, reliability: trueVar / (trueVar + typicalNoise || 1) };
}

export function buildAtlas(raw: AtlasRaw): Atlas {
  const ns = raw.games.map((g, n) => (g > 0 ? n : -1)).filter((n) => n >= 0);
  const g = (n: number) => raw.games[n];
  const w = ns.map((n) => raw.white[n] / g(n));
  const b = ns.map((n) => raw.black[n] / g(n));
  const pw = mean(w), pb = mean(b);
  const balance = ns.map((_, i) => w[i] - b[i]);
  const sharp = ns.map((_, i) => w[i] + b[i]);
  // Noise of each measure for a position with g games (multinomial, at the average rates).
  const bal = shrink(balance, ns.map((n) => (pw + pb - (pw - pb) ** 2) / g(n)));
  const shp = shrink(sharp, ns.map((n) => ((pw + pb) * (1 - pw - pb)) / g(n)));
  const whiteEst = ns.map((_, i) => (shp.est[i] + bal.est[i]) / 2);
  const blackEst = ns.map((_, i) => (shp.est[i] - bal.est[i]) / 2);
  const balRank = ranks(bal.est), shpRank = ranks(shp.est);

  const entries: (AtlasEntry | null)[] = new Array(960).fill(null);
  ns.forEach((n, i) => {
    entries[n] = {
      n,
      games: g(n),
      white: raw.white[n],
      draw: raw.draw[n],
      black: raw.black[n],
      whiteShare: w[i],
      drawShare: raw.draw[n] / g(n),
      blackShare: b[i],
      balance: balance[i],
      sharpness: sharp[i],
      balanceEst: bal.est[i],
      sharpnessEst: shp.est[i],
      whiteEst: whiteEst[i],
      blackEst: blackEst[i],
      balanceRank: balRank[i],
      sharpnessRank: shpRank[i],
    };
  });
  return {
    entries,
    stats: {
      balance: mean(balance),
      sharpness: mean(sharp),
      white: pw,
      black: pb,
      balanceReliability: bal.reliability,
      sharpnessReliability: shp.reliability,
      balanceQ: quantiles(bal.est),
      sharpnessQ: quantiles(shp.est),
      whiteQ: quantiles(whiteEst),
      blackQ: quantiles(blackEst),
    },
  };
}

let loading: Promise<Atlas | null> | null = null;

/** The atlas, or null if its file can't be loaded. */
export function loadAtlas(): Promise<Atlas | null> {
  loading ??= fetch(new URL("start-cards/atlas.json", new URL(import.meta.env.BASE_URL, location.href)))
    .then(async (r) => {
      // The dev server answers a missing file with the app's page: not JSON.
      if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
      return buildAtlas((await r.json()) as AtlasRaw);
    })
    .catch(() => null)
    .then((a) => {
      if (!a) loading = null; // try again next time
      return a;
    });
  return loading;
}

/** Maps v from [lo, hi] to [0, 1], clamped. */
export function scale(v: number, lo: number, hi: number): number {
  return hi === lo ? 0.5 : Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
}
