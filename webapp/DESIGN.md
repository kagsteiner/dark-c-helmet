# Dark C. Helmet web app — design

The requirements are in `../webapp.md`. This file records the decisions taken on top of them.
The work plan is in `BACKLOG.md`.

## Architecture

- **Client-only.** The engine runs in the browser as WebAssembly. There is no backend in the MVP;
  games, settings and the opening book live on the device (IndexedDB). After the MVP, one
  small endpoint takes opening book contributions (see Opening book → Contributions).
- **Hosting.** `npm run build` produces static files (`webapp/dist/`). They are served by nginx on
  the VPS (HTTPS already set up). Two headers are required, otherwise the engine runs with one
  thread only:

  ```nginx
  add_header Cross-Origin-Opener-Policy same-origin;
  add_header Cross-Origin-Embedder-Policy require-corp;
  ```

  Threads need a secure context: `localhost` or HTTPS. A second, single-threaded engine build
  is shipped as well; the loader picks it when threads are unavailable (e.g. `http://<LAN-IP>`
  from the phone during development).
- **Stack.** TypeScript, Vite (dev server and build tool, development only), Emscripten for the
  engine. No UI framework: plain DOM code organised in small modules. No runtime dependencies
  unless a backlog item says otherwise.
- **Chess rules from the engine.** The UI uses the engine's own move generator, compiled as a
  second, small WASM module (`bitboard.c`, `position.c`, `movegen.c`; no search, no net,
  ~100–200 KB). It runs on the page itself, so calls are synchronous and independent of the
  searching engine in the worker. One source of truth: the generator is perft-tested,
  including Chess960 castling. A new file `webapp/engine/rules_api.c` exports what the UI
  needs, without changes to `src/`:

  | Function | Uses |
  |---|---|
  | set FEN / get FEN (incl. Shredder-FEN) | `pos_set_fen`, `pos_to_fen` |
  | legal moves (from, to, promotion, castling flag) | `generate_legal` |
  | make / unmake move, UCI move parsing | `pos_make_move`, `pos_unmake_move`, `pos_parse_move` |
  | in check, piece on square | `in_check`, `piece_on` |
  | game state: mate, stalemate, threefold, 50 moves, insufficient material | `generate_legal`, `pos_is_draw(pos, 0)` |

  The game is replayed in this module from its start position, so threefold repetition sees
  the whole history. Insufficient material as the engine defines it: no pawns, rooks or queens
  and at most one minor piece in total.

  TypeScript adds only thin layers on top of the legal-move list: SAN (with disambiguation),
  setup-board validation messages and, after the MVP, PGN. Chess libraries are not used
  (chess.js has no Chess960; chessops is GPL-3.0 and the repository is MIT).
- **Later: native engine on localhost.** All engine traffic goes through one interface that
  speaks UCI lines:

  ```ts
  interface EngineTransport {
    send(line: string): void;
    onLine(handler: (line: string) => void): void;
    close(): void;
  }
  ```

  MVP implementation: a Web Worker running the WASM engine. Later: a WebSocket to a small
  local bridge that runs `bin/darkhelmet`. Everything above the transport (search requests,
  `info` parsing, time handling, the book) is shared.

## Engine as WebAssembly

- Two modules from the same sources: the **rules module** (see above) and the **search
  engine** described here.
- The search engine is built with `emcc` from the unchanged `src/` files, `-pthread`, `-msimd128`, the net embedded
  (as today). Expected download ~6–7 MB, shown as "Downloading engine…" on first start, then
  cached by the browser.
- **Input.** The native engine reads stdin with `fgets`, and polls stdin during search to see
  `stop`. In the browser a blocking read is not possible. The WASM build gets a small entry
  file (`webapp/engine/wasm_main.c`) that exports `uci_command(const char*)`: commands are
  queued from JavaScript and the search runs on a pthread, so `stop` arrives while it thinks.
  Only `uci.c` input handling is touched, behind `#ifdef __EMSCRIPTEN__`; search and evaluation
  stay identical, checked with `bench` (same node count as native).
- **SIMD.** Built with `-msimd128`; clang vectorises the plain NNUE loops itself. No
  hand-written SIMD128: a native build without any vectorisation is as fast as the normal
  one, so the accumulator code is not the bottleneck.
- **Measured (M5 Max, Chrome engine of the desktop app).** `bench`, one thread: native
  3.95M nodes/s, WASM 3.04M (77%) once the browser has optimised the code; the very first
  search after loading runs at about a quarter of that speed. The app should run a short
  warm-up search after loading. 8 threads: about 20M nodes/s. Node counts are identical to
  native.
  Longer searches (three positions, 8 s each, 256 MB hash, build 120), native vs WASM in
  nodes/s: 1 thread 4.84M vs 3.47M (72%), 4 threads 18.87M vs 13.6M (72%), 8 threads 35.09M vs
  24.4M (69%). A double-time match puts this at about 40 Elo (`DEVELOPMENT.md`).
- **Memory.** Static data is 119 MB (16 search threads at most in the WASM build, the net,
  the boards), plus the hash table. To be checked on the iPhone; if it is too much, the
  thread data can be allocated on demand.
- **Resources.** Threads: cores − 1 on desktop, 2 on phones (setting). Hash: 256 MB desktop,
  64 MB phones (setting). Memory growth disabled above that to stay within iOS limits.
- **Net version.** `tools/nnue/embed.py` also writes the net's name (`v11`) into
  `src/nnue_net.c`; the engine reports it as `info string net v11` after `uci`. Book entries
  store it.

## Screens

| Screen | Purpose |
|---|---|
| Play | the game in progress; new-game sheet (variant, start position, colour, time control) |
| Setup | position editor, then "Play", "Analyze" or "Explore" |
| Analysis | the game just played: endless analysis of a position; full-game review with eval graph |
| Explore | the analysis grid: explorations kept like documents (openings, correspondence games) |
| Progress | the 960 Chess960 start positions with the player's games and starred wins |
| Book | statistics, export, merge from file |
| Settings | threads, hash, move input, theme |

Navigation: a top bar. From 768 px wide it shows the screens as links; on phones a menu
button opens them as a list. The bottom of the phone screen belongs to the action bar.

### Play

- **Variants.** Standard, Chess960 and Chess 960². Chess960 start: random, by number (0–959),
  from a bookmark, or from Setup.
- **Chess 960².** White and Black each get their own Chess960 back rank (960 × 960 starts),
  named "White 518 · Black 104". Castling as in Chess960, each side with its own rooks. Start:
  random, by the two numbers, or from a bookmark. Random picks from the starts the engine
  rates within ±0.5 pawns (`public/960sq/balanced.bin`, one bit per pair, made by
  `tools/eval-960sq.ts`); without that file any pair can come up. The book is not used, and
  the games are recorded but not shown on the Progress screen.
- **Balance of a Chess960 or 960² start.** Under the game line the Play screen says in one
  sentence how balanced the start is (Chess960 start X is the 960² pair X/X), measured against the normal chess start (which the engine rates
  +0.15), not against 0.00: within ±0.15 of it "about as balanced as the normal chess start",
  then "a little better for White / Black than the normal chess start" (to ±0.40), beyond that
  "a clear edge for White" or "Black is better off". The score is in the tooltip. Scores:
  `public/960sq/scores.i8` (one signed byte per pair, centipawns for White, made by
  `tools/eval-960sq.ts --export-scores`), read one byte per game with a range request.
- **Bookmarks.** The bookmark button on the Play screen keeps the start of a Chess960 or
  Chess 960² game (key `bookmarks`) and offers an optional note. The new-game sheet lists them
  with the back ranks as pieces, date and note; the note can be edited and a bookmark deleted
  there.
- **Colour.** White, black, random.
- **Time controls.**
  - seconds per move (engine only; the human has no clock)
  - minutes per game
  - minutes per game + increment
  - FIDE classical: 90 min for 40 moves, then 30 min for the rest, 30 s increment from move 1
- **Move input.**
  - click source then target; drag and drop
  - click target only: if exactly one own piece can move there, it moves (setting, on by
    default)
  - promotion: piece picker
  - Chess960 castling: king onto its own rook, or king two squares towards it when that is
    unambiguous
  - one premove while the engine thinks; any other click cancels it
- **Game end.** Mate, stalemate, threefold repetition, 50-move rule and insufficient material
  end the game automatically. The engine resigns at −10 pawns or worse held for 4 of its moves.
- **Time forfeit.** The game continues; the human's clock shows the overrun in red.
- **Chess960 first move.** With a clock, the player gets extra seconds for their first move
  (default 30, "Extra seconds for your first move"), whichever colour they play: time to look
  at the starting position. The extra time runs before the clock and is not added to it;
  unused seconds are dropped.
- **Hints.** "Evaluation" (score and depth) and "Hint" (best move shown as an arrow) at any time.

### The star

Gold at the start of a game. Running out of time turns it silver: nobody beats the engine at
equal time, so a win over the clock without help still means something. It goes out (outline
only) after any of: undo, evaluation, hint, opening Analysis, whether it was gold or silver
then. Clicking it shows one line:

- gold: "Clean game so far: no undo, no hints."
- silver: "Silver star: your time ran out."
- out: "Star lost: you took back a move." (or hint / evaluation / analysis)

On the Progress screen a win counts with the gold star, and against Dark C. Helmet also with
the silver one.

### Challenges: games with odds

To beat the real engine: "Challenge" (next to "New game") on the Play screen opens the new-game sheet for a game
against Dark C. Helmet at full strength with odds for the player, in place of opponent and
time control:

- **Engine's time for the whole game:** 1 s to 15 min (its own clock, no increment). Time,
  not nodes: the same setting is weaker on a phone, and that is fine.
- **Your time:** no clock (correspondence) or minutes for the game.
- **Takebacks that keep the star:** 0 to 20. The undo button shows how many are left; beyond
  them a takeback puts the star out as usual.
- **Correspondence:** on the player's move, "Think in the grid" (from 1024 px) opens the
  analysis grid with the analysis of this game (made when first needed, stored as
  `game-<id>`): the game's moves are its main line, it is locked (no engine, no computed
  hints, no unlocking) while the game goes on, and it does not cost the star. A strip above
  the panel's board offers "Play <move> in the game" (the first move of the selected line after
  the game's position) and "Back to the game".
- **Report card** (game screen, "So far: …", and the log): how long the player held the
  position (the engine's evaluation after each of its moves, from the player's point of view,
  above −1.00 until move N), the worst moment, how often the player's grid analysis anticipated
  the engine's move ("anticipated N of the engine's M moves"), and the takebacks used. Foresight is judged when "Think in the grid" brings
  the analysis up to date: an engine move the player had entered after that position is
  "considered", as their first line "predicted"; lines there without it are "missed";
  positions not analysed are not judged. Also: how often the player played the engine's choice for
  them ("played the engine's choice for you N of M times": the reply its own search expected as best: the second move of its line; no search, no
  judgement), and how many of the player's moves did not lose ground (the engine's evaluation
  before and after fell by at most 0.50; evaluations capped at ±10 so mates in a decided game
  do not count). Records: `evals`, `foresight`, `found`. These are the
  measurements the challenges of a later ladder are to be made of.
- The record of such a game carries its odds (`odds` in the game record). They are not wins
  on the Progress screen yet: the sheet's log ("Your challenges") shows, per set of
  odds, games won (with the star), drawn and lost, and the latest games. From that log the
  ladder of odds levels will be built.
- **Engine's choice marks:** in the move list of a game with odds, a player's move that was
  the engine's choice for them gets a dot (flashing once when played). Only a match is shown,
  never the engine's move, so it is no hint; a move taken back loses its dot.
- **On a phone** (narrow, or short in landscape: `PHONE_QUERY` in grid-app.ts, the same query
  in grid.css and play.css) the grid screen leaves the grid out: the panel alone, its board,
  and the lines as moves below it (the line to the selected board, the main line on from it
  faded, the other moves instead of this one, and the lines from here). Moves are played on
  the board, ◀ goes back, "Make main line" and "Delete from here" work as before. The game
  screen calls the button "Think it over" there. Grid and board together are too much for a
  phone.
- **Achievements** (`#/achievements`, linked from the game screen, the odds sheet and
  Progress; rules in `src/play/achievements.ts`, list in `ACHIEVEMENTS.md`) instead of a
  ladder: no order needed, the player picks the goal. Three tabs like the new-game screen
  (standard, Chess960, 960²). Each achievement is earned in one game, at three takeback
  levels (Coffeehouse: any, J'adoube: at most one, Touch-move: none; a stricter level also
  earns the lenient ones), and each level remembers the longest engine time it was earned at
  ("2 s · next 5 s") — the ladder comes back as harder engine times, nothing else. Computed
  from the game records, so earlier games count. The game screen shows the levels the
  running game has earned beyond earlier games ("New: …").
  When a level is earned, a quiet pop-up above the move list names it (never over the board,
  no sound, fades after 4.5 s, opens Achievements when clicked): once per level and game, not
  for levels already earned when the screen opened, nor again after a takeback.

### Progress

Every game is written to a history in IndexedDB (`game:<id>` in the key-value store, see
`src/play/history.ts`) once the player has made a move, and again on every save, so an
abandoned game counts as played. A record holds the start number (Chess960), colour,
opponent, time control, outcome and the star (gold, silver or none).

The Progress screen shows the 960 start positions as tiles, 32 per row, numbered from the top
left. The upper left half of a tile is the player as White, the lower right as Black. Empty:
not played; grey: played without a starred win; then three shades of green for the strongest
opponent beaten (1300, 1600, Dark C. Helmet). Only wins with a star count: that is what the
star is for. Against the human-like players it must be gold, against Dark C. Helmet silver is
enough. A filter shows one opponent. Tapping a tile shows the back rank, the
games per opponent and colour, and "Play as White / Black", which opens the new-game sheet with
the position filled in. "Play one I haven't won yet" picks a random position and colour without
a counting win. Standard games and Chess960 positions from Setup (no number) are stored but not
shown.

Easter egg (`src/screens/fischer-egg.ts`): once all 960 positions are won against Dark C.
Helmet (either colour), the triangles blast apart and a portrait of Bobby Fischer appears. A
click or Escape flies them home. It plays exactly once per device (`egg:fischer` in the
key-value store), and with reduced motion the tiles only fade.

### Analysis

- Endless analysis of the current position: depth, nodes, score, PV (in SAN). One line in
  the MVP; MultiPV comes later (needs an engine change). The PV always takes three lines, so
  the moves below stay put. When it is cut off, a tap shows all of it in a panel floating above
  the moves, updated live; the panel closes when the position changes or at the next tap.
- Full-game pass: a fixed time per position; result is an eval graph and marks for
  inaccuracy / mistake / blunder. A move is judged by how much it lowers the mover's winning
  chances (from the centipawn score, as on lichess): 5 / 10 / 15 percentage points.
- Opened during a game: both clocks stop, the star goes out, moves tried in analysis do not
  touch the game, "Back to game" resumes exactly where it was.
- Import PGN (post-MVP), FEN import/export (MVP).
- "Explore from here" starts a new exploration (the analysis grid) from the position.

### Analysis grid

For exploring how a position can go on (openings, correspondence games), where the normal
Analysis screen would show one line at a time. Analysis is the post mortem of the game just
played; Explore holds documents: named explorations you keep and come back to. In the
navigation as "Explore" (route `#/grid`; `#/explore` is the background book explorer, reached
from Settings). It opens the last exploration, as an editor reopens the last document;
The bar starts with the exploration's name; what is used once per exploration sits in the
"Explorations" menu (Open, New, Import, Export), "Expand all" and "Collapse all" in "Lines".
"Open…" lists them all (with a small board: the end of the main line), "New…" starts
one from the start position, a pasted FEN or PGN, or a Chess960 start (a number, or random).
Also reached with "Explore from here" on the Analysis screen and "Explore" in Setup
(`#/grid?fen=…&chess960=1` starts a new exploration there). On phones: the board with the
lines as moves, without the grid. Code: `src/grid/` (`grid-app.ts` builds the screen),
`src/screens/grid.ts`.

- **Grid:** one column per ply, one row per line. A node's first child continues its row;
  other children start rows below, joined to their branch point (nearest branch first, so
  connectors never cross). A badge above a board hides or shows its alternatives. "Swap
  sides" puts Black at the bottom (all boards, the marks and the bars; saved per analysis;
  "Explore from here" takes over the Analysis screen's orientation).
- **Sort by marks:** in the whole tree, wherever every move from a position has a mark (its own
  or a derived one), the best for the side to move goes first; equal ones keep their order,
  "not needed" moves go last, moves played in the game stay first. A position with an open,
  unclear or "needs attention" move is left alone (`sortByMarks` in `tree.ts`).
- **Each board:** an evaluation bar as in broadcasts (black on top, white from the bottom,
  half and half at 0.0, linear to ±8 or a mate); analysis marks on the board itself (red
  glow: king in danger; red dot: weak pawn; green arrow: passed pawn; red ring: piece lost in
  the exchange, from the engine's static exchange evaluation, both colours); below it the
  move with the player's move mark, the player's position mark, the extra material, the
  engine eval and a comment sign. Red means weakness or danger, green strength.
- **Panel (selected board):** large board to play moves on; move marks `!! ! !? ?! ? ??`,
  position marks `++ + +/- 0 -/+ - -- ∞` (PGN NAGs 18, 16, 14, 10, 15, 17, 19, 13); comment;
  "Needs attention" (orange frame); make main line; delete from here; the position notes in
  words; the threat.
- **Marks backed up (minimax):** a position whose real children (folded engine lines do not
  count) all carry a mark, own or backed up, gets the best of them for the side to move;
  checkmate and stalemate mark themselves. The player's own mark always wins (the panel notes
  when the lines below say otherwise). "Needs attention" and "unclear" (∞) pass nothing up.
  "Not needed" (a cutoff by hand, like alpha-beta: another move already settles the position
  before it) leaves the move out of the backing up; the board fades, its move is struck
  through, a ✂ below; the background engine skips it (PGN: `[%cut]`).
  Shown as an outlined mark (own marks are solid), a fainter hatched bar with the engine off,
  and a thick line along the moves the marks choose (all of them on a tie), from the top of
  each settled part of the tree; refuted lines get none. Only own marks go into the PGN.
- **Context menu (right click, or hold on a touch screen):** on a board: needs attention, make main line, hide
  line(s), delete from here; on a hidden line: show, make main line, delete; on a folded
  engine line: unfold the next move, unfold all, discard.
- **Hidden lines:** the player can hide a line from any board on: it is drawn like a folded
  engine line (a small, faded board: the end of the line along the first moves; solid, not
  dashed), with a "N moves" pill and a "+N" badge that adds up the alternatives of every
  board on the hidden line. A click, or reaching a board inside with the arrow keys, shows it
  again. Stored with the analysis.
- **Suggestions already in the grid** can be ticked too: the board takes the new evaluation
  (if the search went at least as deep), and the line goes on along the moves already there;
  what is new is added folded.
- **Engine:** the app's engine, shared; a switch in the screen's bar turns it on or off. The
  setting is stored with each analysis (opening one restores it); a new analysis always starts
  with the engine off, so it is never used by accident. With the engine off the bar shows the
  player's own position mark, hatched. When on: a quick look at every board, a deep search
  for boards played by hand or marked for attention, and the threat of the selected board (a
  null-move search; shown only if it mates or wins material, described along the forcing
  line: "wins a rook and a pawn", "wins the exchange").
- **Lock ("own analysis"):** for games in which engines are not allowed (correspondence). A
  locked analysis has no engine switch, and nothing computed is shown: no marks on the boards,
  no exchange check, no material, no notes, no threats, no folded engine lines, no evals (also
  not in the PGN export). Only the player's moves, marks and comments. Stored with the
  analysis; unlocking asks for confirmation.
- **Suggestions:** a short search after every legal move, a longer one for the best six; the
  panel says how long and how deep the engine thought; "Think deeper" doubles the time. Each
  chosen move adds one board; its continuation stays folded as a ghost (the final position,
  faded and dashed, with "N moves" on the connector): click the ghost to unfold the line, the
  connector to unfold one move. A ghost keeps the line it was added with.
- **Saving:** every analysis is saved on the device as the player works (IndexedDB keys
  `grid-analysis:<id>`); "Analyses…" lists them. PGN export and import with variations,
  comments and NAGs; attention and engine evals go into comments (`[%attention]`, `[%eval]`).
  Folded ghosts are not exported.

### Setup

Empty board, start position, Chess960 start position. Tap a piece to remove it; pieces of both
colours are listed next to (desktop) or below (phone) the board: pick one, then tap squares.
Side to move, castling rights (for Chess960: which rook), e.p. square (only offered when a
double step could just have happened; prio 2). Validation before "Play" / "Analyze".

## Opening book

### Entry

| Field | Meaning |
|---|---|
| `key` | position: piece placement, side to move, castling rights (Shredder-FEN, so Chess960 works), e.p. square only if an e.p. capture is legal |
| `move` | UCI move (Chess960 castling as king-takes-rook) |
| `nodes` | nodes searched |
| `depth` | completed depth |
| `score` | centipawns from the side to move |
| `net` | net version, e.g. `v11` |
| `build` | engine build string |
| `source` | `game`, `analysis` or `seed` |
| `date` | when the entry was written |

Several moves per position are allowed. Only positions up to move 20 are stored, and only from
games that began at a standard or Chess960 start position.

### Use during a game

1. The engine's time manager decides the time for this move. With the device's measured
   nodes per second this becomes a node budget.
2. Candidates: entries for the position with `nodes` ≥ 50% of the budget (a book move also
   saves the whole search for later moves, and twice the nodes rarely changes the move). If
   there are any, the engine plays one at once: chosen at random among the moves within 0.3 pawns of the best up to
   move 5 (varied openings), within 0.1 pawns later. The new-game sheet's "Engine's
   openings: Strongest" (standard chess only) makes it always play the best-scored move;
   "Sharp" picks, among the moves within 0.3 pawns of the best (at every move), the one that
   leaves the human the narrowest path (see Sharpness below).
3. Otherwise search. Then: if this move already has an entry with fewer nodes, replace it;
   otherwise add a new entry.

The human-like players: the 1300 player never uses the book. The 1600 player plays book
moves for the first 8 plies of the game (its own first 4 moves), varied, whatever the
entry's depth; after that it searches like the 1300 player. Their searches are not recorded.

Endless analysis that reaches a deeper search than the stored one also writes an entry.

**Known limitation (deliberate, 2026-11-17):** the 50% rule compares entries of different
depths. At a shallow time control an old 1M-node entry (d4, +0.9) can outrank a newer 10M-node
entry (Nf3, +0.7) that has proved the other move better; at a deep time control only the deep
entry qualifies. We keep it that way: our book is tiny compared with other engines', and people
expect book moves for at least the first 8 plies, so using a shallow entry is better than
dropping it. A fix (say, ignoring an entry that a much deeper entry of the same position
scores clearly lower) is for some day, when the book is larger.

**Open:** entries from different nets (100k nodes with v12 vs 200k nodes with v11). For now
all nets are treated alike; the rule is decided when v12 exists.

### Sharpness

How narrow is the path for the side to move? The scores of all legal moves (searched alike)
are clamped at ±3 pawns (a mate counts as +3: beyond that a position is decided); `n` is the
number of moves within 1 pawn of the best, `gap` the best score minus the second-best. Bands:
n = 1 *forced*, 2 *very sharp*, 3 *sharp*, ≥ 4 *robust*; one legal move is *no choice* (nothing
to find). Code: `src/book/sharpness.ts`.

- The engine has no MultiPV. Every legal move gets its own search of the position after it
  (the seed book's probe technique), with a fixed node count so values are comparable.
- **Book.** Sharpness belongs to a position, not to an entry, and is measured separately from
  the entry scores (so a deep game does not change it). It is a table in the master book file
  (`sharpness`: position → n, gap, legal moves, probe nodes, net) and in IndexedDB (store
  `sharpness`). For a position the record with more probe nodes wins.
- **Offline, incremental.** `tools/book-sharpness.ts` reads the published master book, measures
  every position of the opening tree and the position after every book move, and skips those
  already measured at the wanted quality; so the first run takes hours and later runs, after
  contributions, minutes. Its sharpness file goes into the master book with
  `publish-book.ts --sharp` or, on the VPS, into `<data>/sharpness/` before `book-admin publish`
  (the published records stay, the files add to them). Positions of other nets are measured
  again only with `--refresh-other-nets`.
- **Sharp openings.** "Engine's openings: Sharp" looks up the sharpness of the position each
  candidate book move leads to (the human is on move there); within the usual margin the
  narrowest wins (smaller n, then larger gap), unknown positions count as robust. Standard chess
  only; Chess960 has no sharpness for now.
- **Game review and book explorer.** Sharpness is shown nowhere else in the analysis screen. "Review"
  measures the positions of the side at the bottom of the board (the human in a game against
  the engine): from the book where it has them, else in the review's own time per position:
  30 % for the evaluation search (best move and score, which also drive the marks), 70 % for
  sharpness: a brief probe of every other move, then a second, longer look at the moves within
  half a pawn of the one-pawn edge (they decide n). `src/analysis/sharpness-probe.ts`. The other
  side's positions keep the whole time for the evaluation, so a review takes as long as before.
- **In the graph.** A faint band behind the curve for each move played from a position where
  1, 2 or 3 moves held (stronger the fewer); the band spans the move, so the move's mark sits at
  its right edge. Hover adds "only move" / "2 moves held" / "3 moves held". Under the graph a
  small table: the side's moves by how many held (only move, 2, 3, more) and how many of them
  got a mark (?! ? ??). Positions with one legal move are no decision and left out. Part of the
  link between narrow positions and mistakes is built in (in a position with one good move,
  most moves are mistakes); the split still tells missed only-moves (calculation) from spoiled
  quiet positions.

### Book explorer

The Book screen opens on the explorer (#/book); export, merge and the master book are under
"Manage" (#/book?manage). It shows the local book only (master book and own games together).

- **Graph.** `src/book/book-graph.ts` builds the positions reachable from a start position
  through book moves, breadth first and in small steps (the standard tree, about 40,000
  positions, takes about a second in the background). A position reached by several move
  orders is one position; its rows are marked ⇄ and the card names the other move order.
- **Tree (tablet and desktop).** One row per move, best first for the side to move: move,
  evaluation from White's side, search effort (bar, log scale of nodes from 100 thousand to
  1 billion), how many book positions follow, marks and the opening name where it changes.
  Click selects (and opens the moves below), the triangle or a second click closes; arrow keys
  move through the tree. The board shows the position before the selected move with that move
  as an arrow and the other book moves faint ("Position after the move" switches); hovering a
  row previews it.
- **Marks and filters use the game's rules** (`bookCandidates` in `book-logic.ts`, the same
  function `chooseBookMove` uses): ★ the "Strongest" choice, ◆ another move the engine may
  play with "Varied" openings, ⚡ the "Sharp" choice when it leaves at most 3 good replies,
  ?! more than a pawn behind the best, "new" leaves named theory. The filters All / Varied /
  Sharp / Strongest show exactly the moves the engine may play in that style; choosing one cuts
  the selected line back to its moves that pass, and opening a line the filter hides (search,
  Surprises, a transposition) switches to All, so a line never looks like the engine's choice
  when it is not. Unlike a game,
  the explorer ignores the node budget (a move searched with fewer than half the planned
  nodes is not played in a slower game); the effort bar shows it instead.
- **Opening names** from the Lichess opening list (github.com/lichess-org/chess-openings,
  CC0), converted by `tools/opening-names.ts` into `public/opening-names.json` (position →
  ECO and name, about 3,900 positions, 60 KB compressed), loaded when the explorer opens.
  Looked up by position, so transpositions get their names. Above the board: ECO and the name
  as a path (Sicilian Defense › Alapin Variation › Barmen Defense), each part jumps back to
  where it began, and "Left named theory with …" when the line goes on past the last name.
  Search finds names the book contains. Standard chess only.
- **Leaving theory and Surprises.** A move leaves named theory when a name is at or after the
  position before it and none at or after the position after it (in the book). Surprises:
  such moves the engine may play with "Varied" openings, or that are its "Sharp" choice, but
  not its strongest; earliest first, then most deeply searched.
- **Chess960.** A number field (518 = standard chess) shows that start position's book; most
  have only their seed first moves.
- **Phones.** No tree: the board (position after the line), the line so far (tap to go back)
  and the moves from here as rows.
- "Play from here" starts a new game from the position (without the book, like any game from
  a set-up position), "Explore from here" opens it in the analysis grid: standard chess as a new exploration
  from the start position with the line as its main line and the last board selected (so deep
  searches there teach the book, which needs the line from the start), Chess960 as the position.

### Sharing

- MVP: export to a file; merge from a file. On merge, for the same position and move the
  entry with more nodes wins.
- Seed book (`tools/seed-book.ts`): built on the Mac with the native engine, one
  single-threaded engine per core with a fixed node count per move. The opening tree is
  expanded level by level: each position gets a deep search (its best move is the entry);
  where the tree branches (`--widths`, e.g. 3 moves per ply for the first plies), every
  legal move gets a short probe search and the best alternatives within `--margin` are
  explored too, so that human deviations are covered. Transpositions are expanded once. The
  output is a normal book file; a state file next to it makes runs resumable.
- Node counts are the engine's totals of the whole search (its final `info nodes … time …`
  line), in the app and in the generator alike; the last `info depth` line only counts
  completed iterations.
- Master book: the seed book, published as static files next to the app (`book/manifest.json`
  and `book/master-<version>.json.gz`, built and uploaded by `tools/publish-book.ts`). The
  file is compact (moves grouped by position; no ids, build strings or dates) and gzip
  compressed, about 15 bytes per move. At startup the app fetches the manifest; for a newer
  version it asks "Merge / Later" (Later: not asked again for that version), or merges it
  by itself when the Book screen's setting says so. The Book screen shows the merged version
  and offers newer ones. Only you publish, on the VPS (see Contributions). Book files from
  others are not merged into it: a merge keeps the higher node count, so a bad file could push
  wrong moves to everyone. Entries from browsers you approved are the exception.

### Contributions

Search results from browsers you approved go into the master book by themselves. Only
approved devices can send, and nothing they send is searched again.

**Devices and users**

- Settings → Opening book contributions → "Take part" creates a key pair in this browser
  (WebCrypto, ECDSA P-256) and keeps it in IndexedDB. The private key is not extractable: the app can
  sign with it, but nobody can read it out, so it cannot be forwarded. The setting says what
  is sent: the positions and moves this browser's engine searched, under the user's name.
- The app registers the public key with the server as *pending*, with an optional name
  ("Fred's iPhone"), and shows a short device code: the first 8 characters of the public
  key's SHA-256 in base32, e.g. `K7QF-2M9X`.
- The friend sends you the code. On the VPS: `~/nodejs/chess-api/book-admin approve K7QF-2M9X
  --user fred` (`book-admin pending` lists the waiting ones).
  Further devices of the same person get the same `--user`. Each browser is a device of its
  own (Safari and Chrome on one Mac are two codes); clearing the site's data loses the key,
  and the browser has to be approved again.
- Settings shows the state: pending, "Contributing as fred" with how many moves fred has sent
  and how many are in the master book, or revoked.
- Pending registrations expire after 7 days, and at most 50 are kept, so strangers cannot
  fill the list.
- `book-admin revoke <code>` or `book-admin revoke --user fred` stops a device or a person.
  Their entries leave the master book with the next publish, which rebuilds it from all
  inputs.

**What is sent**

- Every entry this browser's engine writes to the local book (game move, hint, evaluation,
  endless analysis, game review) with at least **50 million nodes**: 3.3 s at 15 M nodes/s
  (a Mac), 11 s at 4.7 M nodes/s (an iPhone).
- Recording already keeps only searches deeper than what the local book has for this
  position and move, and the local book contains the merged master book. So only new or
  deeper results are sent. Entries merged from files or from the master book are never sent.
- Standard chess and Chess960 alike (the key is Shredder-FEN), so a 960 book can grow over
  time.

**Sending in the background**

- Entries go into an outbox in IndexedDB, keyed like book entries (position + move). A
  deeper result for the same move replaces the waiting one: endless analysis that improves
  an entry ten times sends it once.
- An entry is sent once it has not changed for 2 minutes: a timer fires 2 minutes after the
  last change. Besides, the app sends at startup, when the page is hidden (`fetch` with
  `keepalive`, one batch of 200), when the device is back online, and every 10 minutes. Up to 500 entries per request; after a
  failure the app waits 1 minute, doubling up to 1 hour. (The Background Sync API exists only
  in Chromium browsers, so it is not used.)
- The server answers with the ids it took, including ones it already had; only those leave
  the outbox. Sending twice does no harm.
- Entries recorded while the device is pending wait in the outbox and go out after approval.
  The outbox holds at most 20 000 entries (the oldest go first). When the device is revoked,
  the outbox is emptied and sending stops.

**Server**

- A small Node process (`server/`, pm2 name `chess-api`, 127.0.0.1:3060) behind one nginx
  location, `/chess/api/` (`deploy/nginx.conf`). The VPS has Node 20, which cannot run
  TypeScript, so `npm run server:build` bundles it; `server/deploy.sh` copies it to
  `~/nodejs/chess-api` and restarts it. `npm run server` runs it locally, and the dev server
  forwards `/api/` to it. Its data lives outside the web
  folder, in `~/chess-data/` on the VPS: users, devices, pending registrations, and one raw
  log per device (JSON lines, append only).
- Endpoints: `register` (public key, name), `status`, `submit`. Every request except
  `register` is signed; the server checks the signature with the stored public key.
- Checks on `submit`, all cheap: device approved, format, the move is legal in the position
  (the app's rules module, run in Node), at least 50 million nodes, at most 5 000 entries per
  user and day (against a bug that sends in a loop). No search: nothing is calculated again.
- The endpoint stores no IP addresses (nginx's own logs aside).

**Publishing**

- On the VPS, by hand: `~/nodejs/chess-api/book-admin publish`. It rebuilds the master book from all inputs:
  the seed books (uploaded from the Mac into `~/chess-data/seed/`) and the logs of all
  approved devices. For the same position and move the deeper search wins, with equal nodes
  the earlier one; all contributors count the same. It writes `master-<version>.json.gz` and
  `manifest.json` into `~/nodejs/chess/book/`, which a deploy never touches.
- This replaces publishing from the Mac (`tools/publish-book.ts --upload`, still there for
  tests); both write versions with `server/master-write.ts`. Seed books from the Mac go to the
  VPS with `rsync <file> vps:chess-data/seed/`.

**Counting**

- An entry counts for its user when a publish puts it into the master book: new there, or
  deeper than the master's entry for that move. The count only grows: if someone later
  replaces the entry with a deeper one, the earlier contributor keeps the credit. Resent
  entries and ones the book already had deeper do not count; seed books count for no one.
- `book-admin users` lists the counts. Later the manifest can carry them, so the Book screen
  can show who contributed how much without another endpoint. The names are then visible to
  everyone, so use names your friends agree to.

**Size**

The JSON file is only the transport. In the app the book lives in IndexedDB with an index on
the position, so lookups do not slow down as it grows. Master book version 4: 10 371 moves,
742 KB as JSON, 106 KB compressed (about 10 bytes per move). 100 000 moves (about 1 MB to
download) work as things are. Around a million moves (about 10 MB) two things change:

- delta files ("changes since version N") instead of the whole book for every new version;
- merging and the Book screen's statistics stop loading the whole local book into memory
  (merge: look up only the incoming entries; statistics: count with a cursor).

### Exploring

The Explore page (`#/explore`, linked from Settings) searches new positions in the background,
in a Chrome tab of its own, on a computer that is on anyway. Standard chess or Chess960 (by
default 70%, because Chess960 comes first for this app).

- **Where it searches:** a walk starts from a random start position and plays moves up to the
  first position without an entry of at least 50 million nodes. Each move comes from a short
  probe of all legal moves (200 000 nodes each, kept per position for the session): within 60 cp
  of the best, at most 4, each half as likely as the one before. So poor moves are not explored,
  and common positions get filled first. Existing entries are not deepened.
- **What it stores:** the position's best move, and the move that led there with the negated
  score, as the seed book does. Both as source `analysis`, so they reach the master book through
  the outbox like any other deep search (Contributions).
- **Fixed nodes:** the time per position is turned into nodes once, with a 3 s measurement at
  Start. Chrome may slow a hidden tab; a search then takes longer but stays as deep. The engine's
  `go nodes` counts the main thread's nodes, so the limit is divided by the threads.
- **In the background:** each search starts when the last one ends, driven by the engine's
  messages, so Chrome's timer throttling of hidden tabs (once a minute) does not matter. Whether
  exploring is on is remembered: an open Explore page carries on after a reload. Leaving the page
  pauses it. The speed shown for a visible and a hidden tab tells whether Chrome slows it.
- **Several tabs:** a Web Lock allows one explorer per browser; a second Explore page waits and
  takes over when the first tab is closed. The searches do not count for the speed estimate that
  games use, since other tabs of the app share it.
- **Battery:** it pauses while the Battery Status API reports no charging (Chromium only); this
  also keeps it away from Chrome's Energy Saver, which freezes busy hidden tabs.
- **The list:** every analyzed position with its line from move 1, the engine's move, score,
  depth and nodes, in the key-value store under `explore-log/`. Newest first, 300 rows until
  "Show all".

## Sync

Keeps results, the 960 progress and bookmarks the same on a player's devices. Off until the player turns it on in Settings. There are no accounts.

- **Code:** five words from the BIP-39 English list (2,048 words, 55 bits), created on the first device. Typing accepts any separators and the first four letters of a word, and offers completions. Linking always shows what will be merged first. Each browser and home-screen app has its own storage and is linked on its own, which is why there is no QR code or link: a scan would link whichever copy the phone happens to open.
- **What syncs:** game records (never moves), bookmarks, the board colours and the flag that the Fischer egg has been shown, so it plays once per code. Games in progress and the other settings stay on each device.
- **When:** at app start, 2 s after a finished game or a bookmark change, and when the app comes back to the foreground after a minute. Failures wait for the next chance.
- **Merging** (`src/sync/merge.ts`, shared with the server): the union of game records by id, keeping the finished or longest version; for bookmarks the newest change wins, and a removed bookmark stays as a marker. Board colours: the newest choice wins; app versions without the field leave it alone.
- **Server** (`server/sync.ts`, `POST /chess/api/sync`, `/sync/create`, `/sync/peek`, `/sync/delete`): one JSON file per code in `~/chess-data/sync/`, named by the SHA-256 of the code. Unencrypted, with exactly the fields `cleanData` keeps. At most 4,000 results and 1,000 bookmarks per code. A new code only through `/sync/create`, so nginx can limit it per address. The app server sees no client addresses: limits per address are nginx's (`deploy/limits.conf`, in memory only), the server's own limits are global backstops set well above normal use (any global limit can be used up by an attacker): 120 lookups of unknown codes per minute, 120 new codes per hour, 20,000 codes, 2 GB for all sync files. nginx keeps its usual access log.
- **Against floods** (server/main.ts): at most 8 requests at once (more get 503: bounds memory, and the CPU the other apps on the VPS share), bodies up to 1.5 MB (checked before reading), request timeouts; device names lose control and direction characters (they are printed in the admin's terminal). nginx in front: requests and connections per address, short timeouts (`deploy/darkhelmet.eu.conf`).
- **Deleting:** removes the file. Each device keeps its copy, and other devices turn sync off at their next sync (a sync never recreates a code unless it is creating one).

## UI conventions

The rules every screen follows. Exact values live as CSS variables in one file
(`src/styles/tokens.css`); no screen defines its own colours, sizes or button styles.

- **Boxes only for key elements:** the board, dialogs/sheets and the analysis output.
  Everything else is separated by whitespace and, where needed, a single hairline.
- **One typeface:** the system UI font stack. Monospaced digits (`tabular-nums`) for clocks,
  scores and node counts.
- **Four text sizes:** small (13 px: labels, secondary info), body (15 px), title (20 px),
  clock (28 px on phone, 32 px from tablet up). Two weights: regular and semibold.
- **Spacing:** multiples of 4 px; the usual steps are 8, 16, 24.
- **Buttons, three kinds:**
  - primary — filled accent colour, one per view at most ("Start game")
  - secondary — text in accent colour, no frame
  - icon — 44 × 44 px touch target, icon only, with a tooltip/label
- **Colours:** background, text, muted text, hairline, accent, danger (red clock), and the
  board set (light square, dark square, last move, selection, legal-move dot, premove, arrow).
  Light and dark theme follow the system.
- **Board colours** (`src/board-themes.ts`): colours only, no textures, the pieces never change.
  Nine themes plus "Your own", which derives both squares from one picked colour. A theme is
  two square colours; dark mode, coordinates and highlights follow from them. Picked in a panel
  docked at the bottom with no scrim (`src/ui/board-theme-picker.ts`), so the real board
  recolours as you swipe, tap a swatch or press the arrow keys. Opened from the palette button
  on the Play screen, or from Settings, which switches to Play first.
- **Pieces:** cburnett SVG set (CC BY-SA 3.0; attribution in the About text).
- **Motion:** pieces slide 150 ms; nothing else animates.
- **English only. No sounds.**

## Layout

- **Phone (portrait).** Board full width. Above it the engine's name and clock, below it
  yours. Below that the move list (one line, scrolls sideways) and the action bar: undo,
  hint, star, menu.
- **Tablet / laptop.** Board on the left, as large as the height allows. Panel on the right:
  engine clock on top, move list, your clock at the bottom, actions below it.
