import assert from "node:assert/strict";
import { test } from "node:test";
import { searchDeadline } from "./engine.ts";

test("limited searches get a deadline with room to spare", () => {
  assert.equal(searchDeadline({ movetime: 1000 }, 0, 2), 11_000);
  // 200k nodes on the main thread of 2, at 400k nodes/s in all: about a second.
  assert.equal(searchDeadline({ nodes: 200_000 }, 400_000, 2), 13_000);
});

test("searches without a fixed end have none", () => {
  assert.equal(searchDeadline({ infinite: true }, 0, 1), null);
  assert.equal(searchDeadline({ wtime: 60_000, btime: 60_000 }, 0, 1), null);
});
