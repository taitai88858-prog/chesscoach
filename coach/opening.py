"""Opening name and where each side left known theory.

Preferred source: the Lichess opening explorer (games by players near your rating).
Fallback when the explorer can't be reached: Lichess's own opening classification
(`opening.ply` = how many plies matched a named opening line).
"""
from __future__ import annotations

import io
import json
import time

import chess
import chess.pgn

from . import config, lichess

MIN_GAMES = 25       # a move with fewer games than this is "out of book"
MIN_SHARE = 0.02     # ...or played in under 2% of games from that position
MAX_PLIES = 24


def _cache() -> dict:
    p = config.DATA_DIR / "explorer_cache.json"
    if p.exists():
        try:
            return json.loads(p.read_text())
        except json.JSONDecodeError:
            return {}
    return {}


def _save_cache(c: dict) -> None:
    (config.DATA_DIR / "explorer_cache.json").write_text(json.dumps(c))


def _band(rating: int | None) -> list[int]:
    bands = [400, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500]
    r = rating or 1500
    lo = max(b for b in bands if b <= max(r - 200, 400))
    return [b for b in bands if lo <= b <= r + 300] or [1000]


def analyse_opening(pgn_text: str, my_color: str, lichess_opening: dict | None,
                    my_rating: int | None) -> dict:
    game = chess.pgn.read_game(io.StringIO(pgn_text))
    board = game.board()
    moves = list(game.mainline_moves())
    me = chess.WHITE if my_color == "white" else chess.BLACK
    op = lichess_opening or {}
    out = {"name": op.get("name") or game.headers.get("Opening", "Unknown"),
           "eco": op.get("eco") or game.headers.get("ECO", ""),
           "named_ply": op.get("ply"), "source": "lichess-classification",
           "my_exit_ply": None, "opp_exit_ply": None, "book_moves": [], "exit_note": ""}

    cache = _cache()
    band = _band(my_rating)
    explorer_ok = True
    for i, mv in enumerate(moves[:MAX_PLIES]):
        key = f"{board.fen()}|{','.join(map(str, band))}"
        data = cache.get(key)
        if data is None:
            data = lichess.explorer(board.fen(), band)
            if data is None:
                explorer_ok = False
                break
            cache[key] = {"moves": [{"uci": m["uci"], "san": m["san"],
                                     "n": m["white"] + m["draws"] + m["black"]}
                                    for m in data.get("moves", [])]}
            data = cache[key]
            time.sleep(0.3)
        total = sum(m["n"] for m in data["moves"])
        played = next((m for m in data["moves"] if m["uci"] == mv.uci()), None)
        n = played["n"] if played else 0
        out_of_book = total < MIN_GAMES or n < MIN_GAMES or (total and n / total < MIN_SHARE)
        mover = board.turn
        if out_of_book:
            popular = [m["san"] for m in sorted(data["moves"], key=lambda m: -m["n"])[:3]]
            if mover == me and out["my_exit_ply"] is None:
                out["my_exit_ply"] = i + 1
                out["exit_note"] = (f"Your move {board.san(mv)} had been played {n} time(s) "
                                    f"from this position by players around your rating; "
                                    f"the common choices were {', '.join(popular) or 'none'}.")
            elif mover != me and out["opp_exit_ply"] is None:
                out["opp_exit_ply"] = i + 1
            if out["my_exit_ply"] and out["opp_exit_ply"]:
                break
        else:
            out["book_moves"].append(board.san(mv))
        board.push(mv)
    if explorer_ok and cache:
        out["source"] = "lichess-explorer"
        _save_cache(cache)
    else:
        # Fallback: named-line depth from Lichess's classification
        named = op.get("ply") or 0
        out["source"] = "lichess-classification"
        b = game.board()
        out["book_moves"] = []
        for mv in moves[:named]:
            out["book_moves"].append(b.san(mv))
            b.push(mv)
        first_mine = next((p for p in range(named + 1, len(moves) + 1)
                           if (p % 2 == 1) == (me == chess.WHITE)), None)
        out["my_exit_ply"] = first_mine
        out["exit_note"] = (f"The named line '{out['name']}' covers the first {named} plies; "
                            f"from move {(first_mine + 1) // 2 if first_mine else '?'} on you were on your own. "
                            "(Opening explorer was unreachable, so this is the named-opening depth, "
                            "not a statistical book.)")
    return out
