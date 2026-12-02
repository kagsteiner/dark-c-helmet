import assert from "node:assert/strict";
import { test } from "node:test";
import { kindOf, type Analysis } from "./library.ts";

const base: Analysis = {
  id: "x", name: "x", updated: 0, fen: "", chess960: false, boards: 1,
  tree: { uci: null, score: null, analysed: 0, depth: 0, origin: "seed", expanded: false, children: [] },
};

test("analyses from before kinds: plain ones are studies", () => {
  assert.deepEqual(kindOf(base), { kind: "study", over: false });
  assert.deepEqual(kindOf({ ...base, engineOn: true }), { kind: "study", over: false });
});

test("analyses from before kinds: locked or linked ones are games", () => {
  assert.deepEqual(kindOf({ ...base, locked: true }), { kind: "game", over: false });
  assert.deepEqual(kindOf({ ...base, game: "g1", locked: true }), { kind: "game", over: false });
  assert.deepEqual(kindOf({ ...base, game: "g1", locked: false }), { kind: "game", over: true });
});

test("saved kinds are kept", () => {
  assert.deepEqual(kindOf({ ...base, kind: "game", over: false, locked: false }), { kind: "game", over: false });
  assert.deepEqual(kindOf({ ...base, kind: "game", over: true }), { kind: "game", over: true });
  assert.deepEqual(kindOf({ ...base, kind: "study", locked: true }), { kind: "study", over: false });
});
