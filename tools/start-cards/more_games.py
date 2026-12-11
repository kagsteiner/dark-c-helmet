#!/usr/bin/env python3
"""Start position cards: more self-play games per position, added in steps.

Tops every card up to --target games (e.g. from 32 to 48), at the same time control as the
first games, from the same openings (work/<n>.epd): the new rounds go on with the opening
rotation where the earlier ones stopped. Several positions are played in one fastchess run,
so that no core waits for one position's slowest game. After each batch the new games are
added to games/<n>.pgn and the cards get the results of all their games.

Resumable: a position that has its games already is skipped; the games of a batch that did
not finish are dropped. Progress goes to ~/chess-data/start-cards/progress.log.

  ~/chess-data/venv/bin/python tools/start-cards/more_games.py --target 48
  ~/chess-data/venv/bin/python tools/start-cards/more_games.py --target 64 --hours 4
"""
import argparse, json, re, subprocess, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from atlas import write_atlas  # noqa: E402
from run import CARDS, DATA, ROOT, log, parse_positions, start_board, stats  # noqa: E402

GAMES = DATA / "games"
WORK = DATA / "work"


def openings_of(n, board):
    """The two-move openings of position n, in the order of work/<n>.epd: [(move, reply)]."""
    wanted = [l.strip() for l in (WORK / f"{n}.epd").read_text().splitlines() if l.strip()]
    by_epd = {}
    for m in board.legal_moves:
        b = board.copy(); b.push(m)
        for r in b.legal_moves:
            b2 = b.copy(); b2.push(r)
            by_epd[b2.epd()] = (m, r)
    return wanted, [by_epd[e] for e in wanted]


def game_count(n):
    p = GAMES / f"{n}.pgn"
    return len(re.findall(r"^\[Result ", p.read_text(), re.M)) if p.exists() else 0


def split_games(text):
    """The games of a PGN text, each as its own text."""
    parts = re.split(r"(?m)^(?=\[Event )", text)
    return [p.strip() + "\n\n" for p in parts if p.strip()]


def fen_key(fen):
    return " ".join(fen.split()[:2])


def update_card(n, board, openings):
    path = CARDS / f"{n}.json"
    card = json.loads(path.read_text())
    card.update(stats(board, openings, GAMES / f"{n}.pgn"))
    tmp = CARDS / f"{n}.json.tmp"
    tmp.write_text(json.dumps(card, separators=(",", ":")))
    tmp.replace(path)
    return card


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", type=int, required=True, help="games per position (even)")
    ap.add_argument("--positions", default="all")
    ap.add_argument("--batch", type=int, default=20, help="positions per fastchess run")
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--tc", default="5+0.05")
    ap.add_argument("--hours", type=float, default=None, help="start no new batch after this")
    ap.add_argument("--engine", default=str(ROOT / "bin" / "darkhelmet"))
    ap.add_argument("--fastchess", default=str(ROOT.parent / "fastchess" / "fastchess"))
    a = ap.parse_args()
    if a.target % 2:
        sys.exit("--target must be even (games come in pairs, one with each colour)")
    deadline = time.time() + a.hours * 3600 if a.hours else None

    # Positions short of games; a card that missed its last update (stopped between the
    # games and the card) is brought up to date here.
    todo = []
    for n in parse_positions(a.positions):
        if not (CARDS / f"{n}.json").exists():
            continue
        have = game_count(n)
        if have < a.target:
            todo.append(n)
        elif json.loads((CARDS / f"{n}.json").read_text())["games"] != have:
            update_card(n, start_board(n), openings_of(n, start_board(n))[1])
    log(f"more games: {len(todo)} positions to top up to {a.target} games")

    done = 0
    for i in range(0, len(todo), a.batch):
        if deadline and time.time() > deadline:
            log("more games: stopped (--hours)")
            break
        t0 = time.time()
        batch = todo[i:i + a.batch]
        lines, owner, info = [], {}, {}
        for n in batch:
            board = start_board(n)
            epds, openings = openings_of(n, board)
            have = game_count(n)
            info[n] = (board, openings)
            for r in range(have // 2, a.target // 2):  # round r plays opening r mod len
                e = epds[r % len(epds)]
                lines.append(e)
                key = fen_key(e)
                if owner.setdefault(key, n) != n:
                    sys.exit(f"opening of {n} is also one of {owner[key]}: {e}")
        epd = WORK / "more.epd"
        pgn = WORK / "more.pgn"
        epd.write_text("\n".join(lines) + "\n")
        pgn.unlink(missing_ok=True)
        cmd = [a.fastchess, "-variant", "fischerandom",
               "-engine", f"cmd={a.engine}", "name=white-or-black-1",
               "-engine", f"cmd={a.engine}", "name=white-or-black-2",
               "-each", "proto=uci", f"tc={a.tc}", "option.Hash=16",
               "-openings", f"file={epd}", "format=epd", "order=sequential",
               "-repeat", "-games", "2", "-rounds", str(len(lines)),
               "-concurrency", str(a.workers),
               "-draw", "movenumber=35", "movecount=8", "score=15",
               "-resign", "movecount=3", "score=500",
               "-recover", "-pgnout", f"file={pgn}"]
        try:
            subprocess.run(cmd, cwd=WORK, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        except KeyboardInterrupt:
            log("more games: stopped by Ctrl-C (the running batch is dropped)")
            write_atlas()
            return

        new = {n: [] for n in batch}
        for g in split_games(pgn.read_text()):
            m = re.search(r'^\[FEN "([^"]+)"\]', g, re.M)
            if m and fen_key(m.group(1)) in owner:
                new[owner[fen_key(m.group(1))]].append(g)
        expected = len(lines) * 2
        got = sum(len(v) for v in new.values())
        if got != expected:
            log(f"more games: batch {batch[0]}..{batch[-1]} has {got} of {expected} games, dropped")
            continue
        for n in batch:
            with open(GAMES / f"{n}.pgn", "a") as f:
                f.write("".join(new[n]))
            update_card(n, *info[n])
        done += len(batch)
        log(f"more games: {batch[0]}..{batch[-1]} now {a.target} games each ({got} new) in "
            f"{time.time() - t0:.0f} s; {done}/{len(todo)} positions")
    if done == len(todo):
        log(f"more games: all positions have {a.target} games")
    write_atlas()


if __name__ == "__main__":
    main()
