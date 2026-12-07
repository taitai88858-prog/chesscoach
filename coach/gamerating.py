"""Game rating: an engine estimate of the rating you played at.
Fitted on 8624 analysed rated Lichess blitz games (3325 players, ratings
500-3100, collected 2026-12-07). It combines accuracy, average
centipawn loss and your error rate (blunders + half your mistakes per move, Lichess
thresholds: 15/10 win% points) into one score, then maps the score to the rating at which it is
typical. Only your own moves count, not your opponent's. Held-out check on players not used in the fit: one game
is typically 558 points off; the median of 10 games is typically 259 off.

Same model as docs/js/gamerating.js.
"""
from __future__ import annotations

import math

BETA = [2936.1198, 7.6111, -455.4681, 26.4252]
CAL = [[550, 1416.76], [650, 1477.23], [750, 1544.68], [850, 1581.46], [950, 1587.9], [1050, 1602.29], [1150, 1608.37], [1250, 1640.08], [1350, 1641.35], [1450, 1641.35], [1550, 1655.13], [1650, 1682.92], [1750, 1720.9], [1850, 1736.34], [1950, 1748.08], [2050, 1768.08], [2150, 1793.07], [2250, 1840.11], [2350, 1860.58], [2450, 1894.55], [2550, 1902.59], [2650, 1928.24], [2750, 1952.97], [2850, 2006.45], [2950, 2034.24], [3050, 2116.85]]
ONE_GAME_ERR = 558
ERR_BY_MOVES = [[0, 700.0], [25, 580.0], [40, 490.0]]  # [from your move count, typical error]


def _cp_of_win(w: float) -> float:
    x = max(-0.9999, min(0.9999, (w - 50) / 50))
    return max(-1000.0, min(1000.0, math.log((1 + x) / (1 - x)) / 0.00368208))


def _side(moves: list[dict], mine: bool):
    ms = [m for m in moves if bool(m["is_mine"]) == mine]
    if not ms:
        return None
    loss = [max(0.0, _cp_of_win(m["win_before"]) - _cp_of_win(m["win_after"])) for m in ms]
    n = lambda lo, hi: sum(1 for m in ms if lo <= m["win_drop"] < hi)  # noqa: E731
    return {"moves": len(ms), "acpl": sum(loss) / len(ms), "blun": n(15, 999), "mist": n(10, 15), "inacc": n(5, 10)}


def game_rating(moves: list[dict], accuracy, accuracy_opp) -> dict | None:
    """moves: dicts with is_mine, win_before, win_after, win_drop (as stored in the DB)."""
    me = _side(moves, True)
    if accuracy is None or not me or me["moves"] < 8:
        return None
    mv = me["moves"]
    f = [1, accuracy, math.log1p(me["acpl"]), (me["blun"] + 0.5 * me["mist"]) / mv * 10]
    s = sum(b * x for b, x in zip(BETA, f))
    if s <= CAL[0][1]:
        r, flag = CAL[0][0], "floor"
    elif s >= CAL[-1][1]:
        r, flag = CAL[-1][0], "ceiling"
    else:
        flag = ""
        for a, b in zip(CAL, CAL[1:]):
            if s <= b[1]:
                span = b[1] - a[1]
                r = a[0] + (b[0] - a[0]) * (s - a[1]) / span if span > 0 else (a[0] + b[0]) / 2
                break
    err = [e for start, e in ERR_BY_MOVES if mv >= start][-1]
    return {"rating": int(round(r / 50) * 50), "flag": flag, "err": int(err), "short": mv < 25}


def rating_text(g: dict | None) -> str:
    if not g:
        return "-"
    cap = 2000 if g.get("short") else 2400  # one game is too noisy for extreme claims
    if g["rating"] > cap:
        return f"{cap}+"
    return f"<{g['rating'] + 50}" if g["flag"] == "floor" else f"{g['rating'] - 50}+" if g["flag"] == "ceiling" \
        else f"~{g['rating']}"
