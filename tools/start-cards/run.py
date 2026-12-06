#!/usr/bin/env python3
"""Start position cards: analyse Chess960 start positions one by one.

For each start position (Scharnagl number 0..959):
  1. every legal first move gets a probe search; the best three get a deeper search
     (score and line);
  2. Black's replies to the good first moves are probed the same way; the good
     two-move openings become the openings of the self-play games;
  3. the engine plays itself from those openings (fastchess, both colours);
  4. the games are summed up (results, castling, which pieces develop late) and
     written as one card file: webapp/public/start-cards/<n>.json.

The web app shows a card when its file exists. Finished positions are skipped, so the
run can be stopped (Ctrl-C) and started again at any time. Progress goes to
~/chess-data/start-cards/progress.log (one line per finished position).

Needs python-chess (a venv works: ~/chess-data/venv/bin/python) and fastchess.

  ~/chess-data/venv/bin/python tools/start-cards/run.py                 # all, in order
  ~/chess-data/venv/bin/python tools/start-cards/run.py --positions 0,87,226
  ~/chess-data/venv/bin/python tools/start-cards/run.py --positions 100-199 --workers 12
"""
import argparse, collections, concurrent.futures as cf, datetime, io, json, os, subprocess, sys, time
from pathlib import Path

import chess, chess.engine, chess.pgn

ROOT = Path(__file__).resolve().parents[2]
CARDS = ROOT / "webapp" / "public" / "start-cards"
DATA = Path.home() / "chess-data" / "start-cards"
CARD_VERSION = 1


def sp_code(n):
    """Back rank (white pieces, a..h) of Chess960 start position n (Scharnagl numbering)."""
    r = [None] * 8
    n2, b1 = divmod(n, 4); r[[1, 3, 5, 7][b1]] = "B"
    n3, b2 = divmod(n2, 4); r[[0, 2, 4, 6][b2]] = "B"
    n4, q = divmod(n3, 6)
    free = [i for i in range(8) if r[i] is None]; r[free[q]] = "Q"
    kn = [(0, 1), (0, 2), (0, 3), (0, 4), (1, 2), (1, 3), (1, 4), (2, 3), (2, 4), (3, 4)][n4]
    free = [i for i in range(8) if r[i] is None]; r[free[kn[0]]] = "N"; r[free[kn[1]]] = "N"
    free = [i for i in range(8) if r[i] is None]
    for i, p in zip(free, "RKR"):
        r[i] = p
    return "".join(r)


def start_board(n):
    s = sp_code(n)
    return chess.Board(f"{s.lower()}/pppppppp/8/8/8/8/PPPPPPPP/{s} w KQkq - 0 1", chess960=True)


def log(msg):
    line = f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    print(line, flush=True)
    with open(DATA / "progress.log", "a") as f:
        f.write(line + "\n")


# --- engine pool ----------------------------------------------------------------------------

class Pool:
    def __init__(self, engine, workers):
        self.engines = [chess.engine.SimpleEngine.popen_uci(engine) for _ in range(workers)]
        for e in self.engines:
            e.configure({"Threads": 1, "Hash": 64})  # python-chess sets UCI_Chess960 itself
        self.free = list(self.engines)
        self.ex = cf.ThreadPoolExecutor(workers)
        self.name = self.engines[0].id.get("name", "")

    def _run(self, board, nodes):
        e = self.free.pop()
        try:
            e.configure({"Clear Hash": None})
            return e.analyse(board, chess.engine.Limit(nodes=nodes), game=object())
        finally:
            self.free.append(e)

    def search_all(self, board, moves, nodes):
        """Search each move: returns [(move, white cp, pv incl. move)] best first for the side to move."""
        def one(m):
            b = board.copy(); b.push(m)
            i = self._run(b, nodes)
            return m, i["score"].white().score(mate_score=10000), [m] + list(i.get("pv", []))
        res = list(self.ex.map(one, moves))
        sign = 1 if board.turn == chess.WHITE else -1
        res.sort(key=lambda x: -sign * x[1])
        return res

    def close(self):
        for e in self.engines:
            e.quit()


# --- step 1 and 2: first moves and openings -------------------------------------------------

def first_moves(pool, board, a):
    probe = pool.search_all(board, list(board.legal_moves), a.probe_nodes)
    top = pool.search_all(board, [m for m, _, _ in probe[:3]], a.deep_nodes)
    first = [{"san": board.san(m), "uci": m.uci(), "cp": cp, "line": board.variation_san(pv[:8])}
             for m, cp, pv in top]
    best = top[0][1]
    openings = []
    for m, cp, _ in top:
        if best - cp > a.margin:
            continue
        b2 = board.copy(); b2.push(m)
        rep = pool.search_all(b2, list(b2.legal_moves), a.probe_nodes)
        for r, rcp, _ in rep[:3]:
            if abs(rcp - rep[0][1]) <= a.margin:
                openings.append((m, r))
    return first, openings


# --- step 3: self-play ----------------------------------------------------------------------

def self_play(n, board, openings, a):
    work = DATA / "work"
    work.mkdir(exist_ok=True)
    epd = work / f"{n}.epd"
    lines = []
    for m, r in openings:
        b = board.copy(); b.push(m); b.push(r)
        lines.append(b.epd())
    epd.write_text("\n".join(lines) + "\n")
    pgn = DATA / "games" / f"{n}.pgn"
    if pgn.exists():
        pgn.unlink()
    rounds = max(1, a.games // 2)
    cmd = [a.fastchess, "-variant", "fischerandom",
           "-engine", f"cmd={a.engine}", "name=white-or-black-1",
           "-engine", f"cmd={a.engine}", "name=white-or-black-2",
           "-each", "proto=uci", f"tc={a.tc}", "option.Hash=16",
           "-openings", f"file={epd}", "format=epd", "order=sequential",
           "-repeat", "-games", "2", "-rounds", str(rounds),
           "-concurrency", str(a.workers),
           "-draw", "movenumber=35", "movecount=8", "score=15",
           "-resign", "movecount=3", "score=500",
           "-recover", "-pgnout", f"file={pgn}"]
    subprocess.run(cmd, cwd=work, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    return pgn


# --- step 4: statistics ---------------------------------------------------------------------

def stats(board, openings, pgn_path):
    by_fen = {}
    for m, r in openings:
        b = board.copy(); b.push(m); b.push(r)
        by_fen[" ".join(b.fen().split()[:2])] = (m, r)

    res = collections.Counter()
    plies = []
    castle = {c: collections.Counter() for c in "wb"}
    castle_moves = {c: [] for c in "wb"}
    first_move = collections.defaultdict(list)

    f = open(pgn_path)
    while (g := chess.pgn.read_game(f)) is not None:
        fen = g.headers.get("FEN")
        if not fen or " ".join(fen.split()[:2]) not in by_fen:
            continue
        res[g.headers["Result"]] += 1
        b = board.copy()
        home = {}
        for sq in chess.SquareSet(chess.BB_RANK_1 | chess.BB_RANK_8):
            p = b.piece_at(sq)
            if p and p.piece_type != chess.KING:
                home[sq] = ("w" if p.color else "b") + chess.square_name(sq)
        moved, castled, n = {}, {"w": None, "b": None}, 0
        for mv in list(by_fen[" ".join(fen.split()[:2])]) + list(g.mainline_moves()):
            col = "w" if b.turn else "b"
            touched = [mv.from_square]
            if b.is_castling(mv):
                castled[col] = ("short" if b.is_kingside_castling(mv) else "long", b.fullmove_number)
                touched.append(mv.to_square)  # king -> rook square: the rook moves too
            for sq in touched:
                if sq in home:
                    moved[home.pop(sq)] = b.fullmove_number
            b.push(mv)
            n += 1
        for key in home.values():
            moved.setdefault(key, None)
        for k, v in moved.items():
            first_move[k].append(v)
        plies.append(n)
        for c in "wb":
            if castled[c]:
                castle[c][castled[c][0]] += 1
                castle_moves[c].append(castled[c][1])
            else:
                castle[c]["none"] += 1

    games = sum(res.values())
    pieces = []
    for key, v in sorted(first_move.items()):
        sq = chess.parse_square(key[1:])
        moved = [x for x in v if x is not None]
        pieces.append({
            "square": key[1:], "color": key[0], "piece": board.piece_at(sq).symbol().upper(),
            "avgMove": round(sum(moved) / len(moved), 1) if moved else None,
            "latePct": round(100 * sum(1 for x in v if x is None or x > 15) / len(v)),
        })
    side = lambda c: {"short": castle[c]["short"], "long": castle[c]["long"], "none": castle[c]["none"],
                      "avgMove": round(sum(castle_moves[c]) / len(castle_moves[c]), 1) if castle_moves[c] else None}
    return {
        "games": games,
        "results": {"white": res["1-0"], "draw": res["1/2-1/2"], "black": res["0-1"]},
        "avgMoves": round(sum(plies) / len(plies) / 2) if plies else None,
        "castle": {"white": side("w"), "black": side("b")},
        "pieces": pieces,
    }


# --- facts about the start position itself ---------------------------------------------------

def facts(board):
    loose = [chess.square_name(sq) for sq in board.pieces(chess.PAWN, chess.WHITE)
             if not board.attackers(chess.WHITE, sq)]
    k = board.king(chess.WHITE)
    rooks = sorted(board.pieces(chess.ROOK, chess.WHITE))

    def blockers(rook, k_to, r_to):
        path = set(chess.SquareSet(chess.between(k, k_to)) | chess.SquareSet(chess.between(rook, r_to))) | {k_to, r_to}
        return sorted(chess.square_name(q) for q in path if board.piece_at(q) and q not in (k, rook))

    return {
        "loosePawns": loose,
        "castleBlockers": {"short": blockers(rooks[1], chess.G1, chess.F1),
                           "long": blockers(rooks[0], chess.C1, chess.D1)},
    }


# --- main -----------------------------------------------------------------------------------

def parse_positions(s):
    if s == "all":
        return list(range(960))
    out = []
    for part in s.split(","):
        if "-" in part:
            lo, hi = map(int, part.split("-")); out += range(lo, hi + 1)
        else:
            out.append(int(part))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--positions", default="all")
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--games", type=int, default=32)
    ap.add_argument("--tc", default="5+0.05")
    ap.add_argument("--probe-nodes", type=int, default=2_000_000)
    ap.add_argument("--deep-nodes", type=int, default=10_000_000)
    ap.add_argument("--margin", type=int, default=35)
    ap.add_argument("--engine", default=str(ROOT / "bin" / "darkhelmet"))
    ap.add_argument("--fastchess", default=str(ROOT.parent / "fastchess" / "fastchess"))
    ap.add_argument("--redo", action="store_true", help="analyse positions that have a card already")
    a = ap.parse_args()

    CARDS.mkdir(parents=True, exist_ok=True)
    (DATA / "games").mkdir(parents=True, exist_ok=True)
    todo = [n for n in parse_positions(a.positions) if a.redo or not (CARDS / f"{n}.json").exists()]
    log(f"start: {len(todo)} positions to do, {len(list(CARDS.glob('*.json')))} cards exist")
    pool = Pool(a.engine, a.workers)
    try:
        for n in todo:
            t0 = time.time()
            board = start_board(n)
            first, openings = first_moves(pool, board, a)
            pgn = self_play(n, board, openings, a)
            card = {"n": n, "code": sp_code(n), "fen": board.fen(), "version": CARD_VERSION,
                    "engine": pool.name, "made": datetime.date.today().isoformat(),
                    "first": first, **facts(board), **stats(board, openings, pgn)}
            tmp = CARDS / f"{n}.json.tmp"
            tmp.write_text(json.dumps(card, separators=(",", ":")))
            tmp.replace(CARDS / f"{n}.json")
            done = len(list(CARDS.glob("*.json")))
            log(f"done {n} {sp_code(n)} in {time.time() - t0:.0f} s ({card['games']} games, "
                f"{len(openings)} openings); {done}/960 cards")
    except KeyboardInterrupt:
        log("stopped by Ctrl-C")
    finally:
        pool.close()


if __name__ == "__main__":
    main()
