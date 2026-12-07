"""SQLite memory: every game, every move, and trend queries over history."""
from __future__ import annotations

import json
import sqlite3
import time
from collections import Counter

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  played_at INTEGER,            -- ms since epoch (Lichess lastMoveAt)
  color TEXT, opponent TEXT, opp_rating INTEGER, my_rating INTEGER, rating_diff INTEGER,
  result TEXT,                  -- win | loss | draw
  status TEXT, speed TEXT, time_control TEXT, rated INTEGER,
  eco TEXT, opening TEXT, my_theory_exit_ply INTEGER, opening_source TEXT,
  accuracy REAL, opp_accuracy REAL,
  inaccuracies INTEGER, mistakes INTEGER, blunders INTEGER,
  critical_ply INTEGER, n_plies INTEGER,
  avg_move_seconds REAL, low_clock_moves INTEGER, final_clock REAL,
  pgn TEXT, coaching_json TEXT, report_path TEXT, analysed_at INTEGER
);
CREATE TABLE IF NOT EXISTS moves (
  game_id TEXT, ply INTEGER, move_no INTEGER, color TEXT, is_mine INTEGER,
  san TEXT, uci TEXT, fen_before TEXT, fen_after TEXT, phase TEXT,
  win_before REAL, win_after REAL, win_drop REAL, eval_before TEXT, eval_after TEXT,
  classification TEXT, accuracy REAL, best_san TEXT, best_line TEXT, lines_json TEXT,
  reply_line TEXT, clock_before REAL, clock_after REAL, time_spent REAL,
  motifs TEXT, missed_win INTEGER, missed_opportunity INTEGER, is_critical INTEGER,
  PRIMARY KEY (game_id, ply)
);
CREATE INDEX IF NOT EXISTS moves_mine ON moves(is_mine, classification);
CREATE TABLE IF NOT EXISTS processed (
  id TEXT PRIMARY KEY, status TEXT, processed_at INTEGER, note TEXT
);
CREATE TABLE IF NOT EXISTS weekly (
  week_start TEXT PRIMARY KEY, report_path TEXT, summary_json TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
"""


def connect() -> sqlite3.Connection:
    config.ensure_dirs()
    con = sqlite3.connect(config.DB_PATH, timeout=30)
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    return con


def kv_get(con, k, default=None):
    r = con.execute("SELECT v FROM kv WHERE k=?", (k,)).fetchone()
    return r["v"] if r else default


def kv_set(con, k, v):
    con.execute("INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)", (k, str(v)))
    con.commit()


def is_processed(con, game_id: str) -> bool:
    return con.execute("SELECT 1 FROM processed WHERE id=? AND status IN ('done','skipped')",
                       (game_id,)).fetchone() is not None


def mark(con, game_id: str, status: str, note: str = "") -> None:
    con.execute("INSERT OR REPLACE INTO processed VALUES (?,?,?,?)",
                (game_id, status, int(time.time()), note))
    con.commit()


def save_game(con, meta: dict, analysis, opening: dict, pgn: str) -> None:
    mine = analysis.mine()
    cls = Counter(m.classification for m in mine)
    spent = [m.time_spent for m in mine if m.time_spent is not None]
    low = sum(1 for m in mine if "time_pressure" in m.motifs)
    final_clock = next((m.clock_after for m in reversed(mine) if m.clock_after is not None), None)
    con.execute(
        """INSERT OR REPLACE INTO games (id, played_at, color, opponent, opp_rating, my_rating,
        rating_diff, result, status, speed, time_control, rated, eco, opening,
        my_theory_exit_ply, opening_source, accuracy, opp_accuracy, inaccuracies, mistakes,
        blunders, critical_ply, n_plies, avg_move_seconds, low_clock_moves, final_clock, pgn,
        analysed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (meta["id"], meta["played_at"], meta["color"], meta["opponent"], meta["opp_rating"],
         meta["my_rating"], meta["rating_diff"], meta["result"], meta["status"], meta["speed"],
         meta["time_control"], int(meta["rated"]), opening["eco"], opening["name"],
         opening["my_exit_ply"], opening["source"], analysis.accuracy_me, analysis.accuracy_opp,
         cls.get("inaccuracy", 0), cls.get("mistake", 0), cls.get("blunder", 0),
         analysis.critical_ply, len(analysis.moves),
         round(sum(spent) / len(spent), 1) if spent else None, low, final_clock, pgn,
         int(time.time())))
    con.execute("DELETE FROM moves WHERE game_id=?", (meta["id"],))
    for m in analysis.moves:
        con.execute(
            """INSERT INTO moves VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (meta["id"], m.ply, m.move_no, m.color, int(m.is_mine), m.san, m.uci, m.fen_before,
             m.fen_after, m.phase, m.win_before, m.win_after, m.win_drop, m.eval_before,
             m.eval_after, m.classification, m.accuracy,
             m.best[0].san[0] if m.best and m.best[0].san else None,
             " ".join(m.best[0].san) if m.best else None,
             json.dumps([l.__dict__ for l in m.best]),
             " ".join(m.reply.san) if m.reply else None,
             m.clock_before, m.clock_after, m.time_spent, ",".join(m.motifs),
             int(m.missed_win), int(m.missed_opportunity), int(m.is_critical)))
    con.commit()


def save_coaching(con, game_id: str, coaching: dict, report_path: str) -> None:
    con.execute("UPDATE games SET coaching_json=?, report_path=? WHERE id=?",
                (json.dumps(coaching), report_path, game_id))
    con.commit()


# ------------------------------------------------------------------ trends
def trends(con, exclude_game: str | None = None, since_ms: int | None = None) -> dict:
    """History summary used by the coach (per game) and the weekly report."""
    where, args = ["1=1"], []
    if exclude_game:
        where.append("g.id != ?")
        args.append(exclude_game)
    if since_ms:
        where.append("g.played_at >= ?")
        args.append(since_ms)
    w = " AND ".join(where)

    games = con.execute(f"SELECT * FROM games g WHERE {w} ORDER BY played_at DESC", args).fetchall()
    n = len(games)
    if n == 0:
        return {"games": 0}

    def rate(rows):
        if not rows:
            return None
        pts = sum(1 if r["result"] == "win" else 0.5 if r["result"] == "draw" else 0 for r in rows)
        return round(100 * pts / len(rows))

    openings = {}
    for r in games:
        k = (r["opening"].split(":")[0] if r["opening"] else "Unknown", r["color"])
        openings.setdefault(k, []).append(r)
    opening_stats = sorted(
        ({"opening": k[0], "color": k[1], "games": len(v), "score_pct": rate(v),
          "avg_accuracy": round(sum(x["accuracy"] or 0 for x in v) / len(v), 1)}
         for k, v in openings.items()), key=lambda d: (-d["games"], d["score_pct"] or 0))

    errs = con.execute(f"""SELECT m.* FROM moves m JOIN games g ON g.id=m.game_id
        WHERE {w} AND m.is_mine=1 AND m.classification IS NOT NULL""", args).fetchall()
    motif_counter = Counter()
    for e in errs:
        for t in (e["motifs"] or "").split(","):
            if t and t != "time_pressure":
                motif_counter[t] += 1
    by_phase = Counter((e["phase"], e["classification"]) for e in errs)
    tp = [e for e in errs if "time_pressure" in (e["motifs"] or "")]
    blunders = [e for e in errs if e["classification"] == "blunder"]
    all_mine = con.execute(f"""SELECT COUNT(*) c, SUM(CASE WHEN instr(m.motifs,'time_pressure')>0
        THEN 1 ELSE 0 END) tp FROM moves m JOIN games g ON g.id=m.game_id
        WHERE {w} AND m.is_mine=1""", args).fetchone()

    return {
        "games": n,
        "record": dict(Counter(r["result"] for r in games)),
        "score_pct": rate(games),
        "by_color": {c: {"games": len(v), "score_pct": rate(v)} for c in ("white", "black")
                     for v in [[r for r in games if r["color"] == c]] if v},
        "avg_accuracy": round(sum(r["accuracy"] or 0 for r in games) / n, 1),
        "errors_per_game": {k: round(sum(r[k] for r in games) / n, 2)
                            for k in ("inaccuracies", "mistakes", "blunders")},
        "recurring_motifs": motif_counter.most_common(8),
        "errors_by_phase": {f"{p}/{c}": v for (p, c), v in sorted(by_phase.items())},
        "time_pressure": {
            "moves_under_pressure": all_mine["tp"] or 0,
            "errors_under_pressure": len(tp),
            "blunders_under_pressure": sum(1 for e in tp if e["classification"] == "blunder"),
            "share_of_blunders_in_time_trouble_pct":
                round(100 * sum(1 for e in blunders if "time_pressure" in (e["motifs"] or ""))
                      / len(blunders)) if blunders else 0,
        },
        "openings": opening_stats[:10],
        "best_openings": [o for o in sorted(opening_stats, key=lambda o: -(o["score_pct"] or 0))
                          if o["games"] >= 2][:3],
        "worst_openings": [o for o in sorted(opening_stats, key=lambda o: (o["score_pct"] or 0))
                           if o["games"] >= 2][:3],
        "recent_results": [f"{r['result']} as {r['color']} ({r['opening']}, acc {r['accuracy']})"
                           for r in games[:10]],
    }
