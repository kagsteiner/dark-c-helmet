// Opening names for the book explorer: turns the Lichess opening list (a.tsv … e.tsv from
// https://github.com/lichess-org/chess-openings, public domain / CC0) into
// public/opening-names.json, which maps a position (book key) to its ECO code and name.
// Names are looked up by position, so a line reached by another move order gets its name too.
//
// Usage (from webapp/, after `npm run engine`):
//   node tools/opening-names.ts DIR_WITH_TSV_FILES
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bookKey } from "../src/book/book-logic.ts";
import { Game, START_FEN } from "../src/chess/game.ts";
import { Rules } from "../src/chess/rules.ts";
import { san } from "../src/chess/san.ts";
import { OPENING_NAMES_FORMAT } from "../src/book/opening-names.ts";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node tools/opening-names.ts DIR_WITH_TSV_FILES");
  process.exit(1);
}

const rules = await Rules.load(
  new URL("../public/engine/", import.meta.url).href,
  readFileSync(new URL("../public/engine/dh-rules.wasm", import.meta.url)),
);

const plain = (s: string) => s.replace(/[+#!?]/g, "");
// key -> [eco, name, plies]; for a position named more than once the shortest line wins.
const names = new Map<string, [string, string, number]>();
let lines = 0;
for (const letter of "abcde") {
  const rows = readFileSync(join(dir, letter + ".tsv"), "utf8").trim().split("\n").slice(1);
  for (const row of rows) {
    const [eco, name, pgn] = row.split("\t");
    const game = new Game(rules, START_FEN, false);
    const tokens = pgn.split(/\s+/).filter((t) => t && !/^\d+\.+$/.test(t));
    for (const t of tokens) {
      const legal = game.legalMoves();
      const m = legal.find((x) => plain(san(x, legal)) === plain(t));
      if (!m) throw new Error(`${eco} ${name}: cannot play ${t} in ${pgn}`);
      game.play(m.uci);
    }
    const key = bookKey(game.fen());
    const old = names.get(key);
    if (!old || tokens.length < old[2]) names.set(key, [eco, name, tokens.length]);
    lines++;
  }
}

const out: Record<string, string> = {};
for (const [key, [eco, name]] of names) out[key] = eco + "|" + name;
const file = { format: OPENING_NAMES_FORMAT, source: "https://github.com/lichess-org/chess-openings (CC0)", names: out };
writeFileSync(new URL("../public/opening-names.json", import.meta.url), JSON.stringify(file));
console.log(`${lines} lines, ${names.size} named positions -> public/opening-names.json`);
