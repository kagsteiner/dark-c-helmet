import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAtlas, scale, type AtlasRaw } from "./atlas-data.ts";
import { exampleEntries, LOOKS } from "./atlas-looks.ts";

/** 960 positions with 100 games: a spread of results, position 5 without games. */
function raw(): AtlasRaw {
  const r: AtlasRaw = { version: 1, games: [], white: [], draw: [], black: [] };
  for (let n = 0; n < 960; n++) {
    const white = 10 + (n % 20), black = 4 + ((n * 7) % 12);
    const games = n === 5 ? 0 : 100;
    r.white.push(games ? white : 0);
    r.black.push(games ? black : 0);
    r.draw.push(games ? games - white - black : 0);
    r.games.push(games);
  }
  return r;
}

test("measures, and estimates pulled towards the average", () => {
  const a = buildAtlas(raw());
  assert.equal(a.entries[5], null);
  const e = a.entries[19]!; // white 29, black 4 + 133 % 12 = 5
  assert.ok(Math.abs(e.balance - 0.24) < 1e-9);
  assert.ok(Math.abs(e.sharpness - 0.34) < 1e-9);
  assert.ok(Math.abs(e.balanceEst - a.stats.balance) < Math.abs(e.balance - a.stats.balance));
  assert.ok(e.balanceEst > a.stats.balance);
  assert.ok(a.stats.balanceReliability > 0 && a.stats.balanceReliability < 1);
});

test("ranks run from 0 to 1", () => {
  const a = buildAtlas(raw());
  const r = a.entries.filter((e) => e).map((e) => e!.sharpnessRank);
  assert.equal(Math.min(...r), 0);
  assert.equal(Math.max(...r), 1);
});

test("every look draws every example tile", () => {
  const a = buildAtlas(raw());
  for (const look of LOOKS)
    for (const { entry } of exampleEntries(a.stats)) {
      const svg = look.tile(entry, a.stats, { x: 1, y: 1, size: 18 });
      assert.match(svg, /^<(path|rect|circle)/, look.id);
      assert.doesNotMatch(svg, /NaN|undefined/, look.id);
    }
});

test("scale clamps", () => {
  assert.equal(scale(5, 0, 10), 0.5);
  assert.equal(scale(-1, 0, 10), 0);
  assert.equal(scale(11, 0, 10), 1);
});
