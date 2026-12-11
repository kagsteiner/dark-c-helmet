#!/usr/bin/env python3
"""The atlas file: the self-play results of all start position cards in one small file,
webapp/public/start-cards/atlas.json, for the atlas view of the Progress screen.

  {"version": 1, "games": [...], "white": [...], "draw": [...], "black": [...]}

Each list has 960 entries, index = start position number; a position without a card has 0
games. more_games.py writes it after each run; by hand:

  python3 tools/start-cards/atlas.py
"""
import json
from pathlib import Path

CARDS = Path(__file__).resolve().parents[2] / "webapp" / "public" / "start-cards"


def write_atlas():
    out = {"version": 1, "games": [], "white": [], "draw": [], "black": []}
    for n in range(960):
        p = CARDS / f"{n}.json"
        r = json.loads(p.read_text())["results"] if p.exists() else {"white": 0, "draw": 0, "black": 0}
        for k in ("white", "draw", "black"):
            out[k].append(r[k])
        out["games"].append(r["white"] + r["draw"] + r["black"])
    tmp = CARDS / "atlas.json.tmp"
    tmp.write_text(json.dumps(out, separators=(",", ":")))
    tmp.replace(CARDS / "atlas.json")
    return out


if __name__ == "__main__":
    a = write_atlas()
    print(f"atlas.json: {sum(1 for g in a['games'] if g)} positions, {sum(a['games'])} games")
