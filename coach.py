#!/usr/bin/env python3
"""Personal chess coach CLI. Run `python3 coach.py -h` for commands."""
from __future__ import annotations

import argparse
import json
import logging
import platform
import shutil
import sqlite3
import subprocess
import sys

try:
    import chess  # noqa: F401
except ImportError:
    sys.exit("python-chess is missing: run `python3 -m pip install -r requirements.txt`")

from coach import config, db, engine, lichess, pipeline, service


def _log(verbose: bool = False) -> None:
    config.ensure_dirs()
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
    root = logging.getLogger()
    root.setLevel(logging.DEBUG if verbose else logging.INFO)
    sh = logging.StreamHandler(sys.stderr)
    sh.setFormatter(fmt)
    fh = logging.FileHandler(config.LOG_PATH)
    fh.setFormatter(fmt)
    root.handlers = [sh, fh]


def cmd_setup(a) -> None:
    if a.user or not config.USERNAME:
        name = a.user or input("Your Lichess username: ").strip()
        config.save_setting("lichess_username", name)
        config.USERNAME = name
    system = platform.system()
    print(f"OS: {system}  Python: {sys.version.split()[0]}  user: {config.USERNAME}")
    sf = config.stockfish_path()
    if not sf:
        print("Installing Stockfish...")
        if system == "Darwin" and shutil.which("brew"):
            subprocess.run(["brew", "install", "stockfish"], check=False)
        elif system == "Linux" and shutil.which("apt-get"):
            pre = [] if shutil.which("id") and subprocess.run(["id", "-u"], capture_output=True, text=True).stdout.strip() == "0" else ["sudo"]
            subprocess.run(pre + ["apt-get", "install", "-y", "stockfish"], check=False)
        elif system == "Linux" and shutil.which("dnf"):
            subprocess.run(["sudo", "dnf", "install", "-y", "stockfish"], check=False)
        elif system == "Windows" and shutil.which("winget"):
            subprocess.run(["winget", "install", "-e", "--id", "Stockfish.Stockfish"], check=False)
        sf = config.stockfish_path()
    print(f"Stockfish: {sf or 'NOT FOUND - install it and/or set STOCKFISH_PATH'}")
    cl = config.claude_path()
    print(f"Claude Code CLI: {cl or 'NOT FOUND - coaching will use the engine-only fallback'}")
    if system == "Darwin" and not shutil.which("terminal-notifier"):
        print("Tip: `brew install terminal-notifier` makes notifications open the report when clicked.")
    db.connect()
    print(f"Database: {config.DB_PATH}")
    try:
        u = lichess.user()
        perfs = {k: v["rating"] for k, v in u.get("perfs", {}).items() if v.get("games")}
        print(f"Lichess: {u['username']} OK, ratings {perfs}")
    except Exception as e:  # noqa: BLE001
        print(f"Lichess: could not reach the API ({e})")
    if not sf:
        sys.exit(1)


def cmd_review(a) -> None:
    _log(a.verbose)
    if a.game in (None, "latest", "last"):
        games = lichess.latest_finished_games(n=1)
        if not games:
            sys.exit("No finished game found for " + config.USERNAME)
        g = games[0]
    else:
        g = a.game.rstrip("/").split("/")[-1][:8]
    path = pipeline.review(g, use_claude=not a.no_claude, send_notification=not a.no_notify,
                           force=a.force)
    print(path or "skipped")


def cmd_backfill(a) -> None:
    _log(a.verbose)
    try:
        games = lichess.recent_games(max_games=a.n)
    except lichess.NotFound:
        print("Bulk export not available from this network; reviewing only the latest game.")
        games = lichess.latest_finished_games(n=1)
    eng = engine.open_engine()
    try:
        for g in reversed(games):  # oldest first, so history builds in order
            try:
                pipeline.review(g, use_claude=not a.no_claude, send_notification=False, eng=eng)
            except Exception as e:  # noqa: BLE001
                logging.getLogger("coach").exception("Review of %s failed: %s", g.get("id"), e)
    finally:
        eng.quit()


def cmd_watch(a) -> None:
    _log(a.verbose)
    pipeline.watch()


def cmd_weekly(a) -> None:
    _log(a.verbose)
    print(pipeline.weekly(send_notification=not a.no_notify, use_claude=not a.no_claude) or "no games this week")


def cmd_stats(a) -> None:
    import time
    con = db.connect()
    since = int((time.time() - a.days * 86400) * 1000) if a.days else None
    print(json.dumps(db.trends(con, since_ms=since), indent=1))


def _resolve_game(con, gid: str):
    if gid in ("last", "latest"):
        r = con.execute("SELECT * FROM games ORDER BY played_at DESC LIMIT 1").fetchone()
    else:
        r = con.execute("SELECT * FROM games WHERE id=?", (gid,)).fetchone()
    if not r:
        sys.exit(f"Game {gid} not in the database. Review it first: python3 coach.py review {gid}")
    return r


def cmd_game(a) -> None:
    con = db.connect()
    g = _resolve_game(con, a.game)
    out = {k: g[k] for k in g.keys() if k not in ("pgn", "coaching_json")}
    out["coaching"] = json.loads(g["coaching_json"] or "{}")
    out["moves"] = [
        {k: m[k] for k in ("ply", "move_no", "color", "is_mine", "san", "phase", "win_before",
                           "win_after", "win_drop", "eval_before", "eval_after", "classification",
                           "best_san", "clock_after", "time_spent", "motifs")}
        for m in con.execute("SELECT * FROM moves WHERE game_id=? ORDER BY ply", (g["id"],))]
    out["pgn"] = g["pgn"]
    print(json.dumps(out, indent=1))


def cmd_moment(a) -> None:
    con = db.connect()
    g = _resolve_game(con, a.game)
    color = a.color or g["color"]
    m = con.execute("SELECT * FROM moves WHERE game_id=? AND move_no=? AND color=?",
                    (g["id"], a.move_no, color)).fetchone()
    if not m:
        sys.exit(f"No move {a.move_no} for {color} in game {g['id']}")
    d = {k: m[k] for k in m.keys() if k != "lines_json"}
    d["engine_lines"] = json.loads(m["lines_json"] or "[]")
    d["lichess_url"] = f"https://lichess.org/{g['id']}{'/black' if g['color'] == 'black' else ''}#{m['ply']}"
    print(json.dumps(d, indent=1))


def cmd_check(a) -> None:
    try:
        print(json.dumps(engine.check_line(a.fen, a.moves, depth=a.depth, multipv=a.multipv), indent=1))
    except ValueError as e:
        sys.exit(f"Illegal: {e}")


def cmd_serve(a) -> None:
    _log(a.verbose)
    from coach import server
    server.serve(host=a.host, port=a.port, origin=a.origin, depth=a.depth)


def cmd_sql(a) -> None:
    con = sqlite3.connect(f"file:{config.DB_PATH}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    rows = [dict(r) for r in con.execute(a.query)]
    print(json.dumps(rows, indent=1, default=str))


def main() -> None:
    p = argparse.ArgumentParser(description=f"Personal chess coach for Lichess user {config.USERNAME}")
    p.add_argument("-v", "--verbose", action="store_true")
    s = p.add_subparsers(dest="cmd", required=True)
    su = s.add_parser("setup", help="set your username; install/check Stockfish, Claude CLI, database")
    su.add_argument("--user", help="your Lichess username (asked if not set)")
    su.set_defaults(f=cmd_setup)
    r = s.add_parser("review", help="review a game (default: your latest finished game)")
    r.add_argument("game", nargs="?", help="game id or URL, or 'latest'")
    r.add_argument("--force", action="store_true", help="re-analyse even if already reviewed")
    r.add_argument("--no-claude", action="store_true", help="engine-only coaching")
    r.add_argument("--no-notify", action="store_true")
    r.set_defaults(f=cmd_review)
    b = s.add_parser("backfill", help="review your last N games (builds history)")
    b.add_argument("n", type=int, nargs="?", default=20)
    b.add_argument("--no-claude", action="store_true")
    b.set_defaults(f=cmd_backfill)
    s.add_parser("watch", help="run the watcher in the foreground").set_defaults(f=cmd_watch)
    w = s.add_parser("weekly", help="weekly summary + training plan")
    w.add_argument("--no-notify", action="store_true")
    w.add_argument("--no-claude", action="store_true")
    w.set_defaults(f=cmd_weekly)
    st = s.add_parser("stats", help="trends from the database (JSON)")
    st.add_argument("--days", type=int, default=0)
    st.set_defaults(f=cmd_stats)
    gm = s.add_parser("game", help="stored analysis of a game (JSON)")
    gm.add_argument("game", nargs="?", default="last")
    gm.set_defaults(f=cmd_game)
    mo = s.add_parser("moment", help="full engine data for one of your moves (JSON)")
    mo.add_argument("game", help="game id or 'last'")
    mo.add_argument("move_no", type=int)
    mo.add_argument("--color", choices=["white", "black"], help="default: your colour")
    mo.set_defaults(f=cmd_moment)
    ck = s.add_parser("check", help="fresh Stockfish check of a FEN (+ optional moves)")
    ck.add_argument("fen")
    ck.add_argument("moves", nargs="*")
    ck.add_argument("--depth", type=int, default=22)
    ck.add_argument("--multipv", type=int, default=3)
    ck.set_defaults(f=cmd_check)
    sv = s.add_parser("serve", help="let the phone app ask Claude Code on this computer (see README)")
    sv.add_argument("--port", type=int, default=8765)
    sv.add_argument("--host", default="127.0.0.1", help="default: only this computer (use tailscale serve)")
    sv.add_argument("--origin", default="*", help="allowed web origin, e.g. https://you.github.io")
    sv.add_argument("--depth", type=int, default=18, help="Stockfish depth for fresh lines")
    sv.set_defaults(f=cmd_serve)
    q = s.add_parser("sql", help="read-only SQL against the database")
    q.add_argument("query")
    q.set_defaults(f=cmd_sql)
    s.add_parser("install-service", help="run the watcher in the background at login").set_defaults(
        f=lambda a: print(service.install()))
    s.add_parser("uninstall-service").set_defaults(f=lambda a: print(service.uninstall()))
    a = p.parse_args()
    if a.cmd not in ("setup", "check", "sql", "serve") and not config.USERNAME:
        sys.exit("No Lichess username yet: run `python3 coach.py setup` first.")
    a.f(a)


if __name__ == "__main__":
    main()
