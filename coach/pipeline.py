"""Glue: game -> engine -> opening -> DB -> coach -> report -> notification; the watcher;
and the weekly summary."""
from __future__ import annotations

import datetime as dt
import json
import logging
import time
from dataclasses import asdict

from . import coaching, config, db, engine, lichess, notify, opening, report

log = logging.getLogger("coach")


# ------------------------------------------------------------------ one game
def game_meta(g: dict) -> dict:
    me = config.USERNAME.lower()
    w = g["players"]["white"]
    color = "white" if (w.get("user") or {}).get("id", "").lower() == me else "black"
    mine, opp = g["players"][color], g["players"]["black" if color == "white" else "white"]
    winner = g.get("winner")
    result = "draw" if not winner else ("win" if winner == color else "loss")
    clock = g.get("clock") or {}
    tc = f"{clock.get('initial', 0) // 60}+{clock.get('increment', 0)}" if clock else "correspondence"
    return {
        "id": g["id"], "played_at": g.get("lastMoveAt") or g.get("createdAt"), "color": color,
        "opponent": (opp.get("user") or {}).get("name") or opp.get("aiLevel") and f"Stockfish level {opp['aiLevel']}" or "Anonymous",
        "opp_rating": opp.get("rating"), "my_rating": mine.get("rating"),
        "rating_diff": mine.get("ratingDiff"), "result": result, "status": lichess.status_name(g),
        "speed": g.get("speed", ""), "time_control": tc, "rated": g.get("rated", False),
        "provisional": bool(mine.get("provisional")),
    }


def rating_info(meta: dict) -> dict:
    try:
        u = lichess.user()
        p = (u.get("perfs") or {}).get(meta["speed"]) or {}
        return {"rating": p.get("rating", meta["my_rating"]), "provisional": p.get("prov", meta["provisional"]),
                "games_in_this_time_control": p.get("games"), "speed": meta["speed"]}
    except Exception:  # noqa: BLE001
        return {"rating": (meta["my_rating"] or 0) + (meta["rating_diff"] or 0),
                "provisional": meta["provisional"], "speed": meta["speed"]}


def review(game: dict | str, *, use_claude: bool = True, send_notification: bool = True,
           force: bool = False, eng=None) -> str | None:
    """Full review of one game. Returns the report path (or None if skipped)."""
    con = db.connect()
    g = lichess.export_game(game) if isinstance(game, str) else game
    if "pgn" not in g:
        g = lichess.export_game(g["id"])
    gid = g["id"]
    if not force and db.is_processed(con, gid):
        log.info("Game %s already reviewed", gid)
        r = con.execute("SELECT report_path FROM games WHERE id=?", (gid,)).fetchone()
        return r["report_path"] if r else None
    status = lichess.status_name(g)
    if g.get("variant") not in (None, "standard") or status in lichess.FINISHED_SKIP \
            or len((g.get("moves") or "").split()) < 4:
        db.mark(con, gid, "skipped", f"variant={g.get('variant')} status={status}")
        log.info("Skipping %s (variant=%s, status=%s)", gid, g.get("variant"), status)
        return None

    meta = game_meta(g)
    log.info("Reviewing %s: %s as %s vs %s", gid, meta["result"], meta["color"], meta["opponent"])
    t0 = time.time()

    def progress(i, n):
        if i % 10 == 0:
            log.info("  engine: position %d/%d", i, n)

    analysis = engine.analyse_game(g["pgn"], meta["color"], g.get("division"), gid,
                                   progress=progress, engine=eng)
    log.info("  engine done in %.0fs (accuracy %s%%)", time.time() - t0, analysis.accuracy_me)
    rinfo = rating_info(meta)
    op = opening.analyse_opening(g["pgn"], meta["color"], g.get("opening"), rinfo.get("rating"))
    db.save_game(con, meta, analysis, op, g["pgn"])
    history = db.trends(con, exclude_game=gid)

    payload = coaching.build_payload(meta, analysis, op, history, rinfo)
    (config.DATA_DIR / "last_payload.json").write_text(json.dumps(payload, indent=1))
    if use_claude:
        log.info("  asking Claude for coaching...")
        coach_out = coaching.coach(payload)
    else:
        coach_out = coaching.fallback(payload, note="claude disabled")
    path = report.game_report(meta, analysis.to_dict(), op, coach_out, history)
    db.save_coaching(con, gid, coach_out, str(path))
    db.mark(con, gid, "done")
    log.info("  report: %s (coaching: %s, %.0fs total)", path, coach_out.get("_source"), time.time() - t0)
    if send_notification:
        title = f"Chess coach: {meta['result']} vs {meta['opponent']}"
        msg = coach_out.get("headline") or f"Accuracy {analysis.accuracy_me}%"
        notify.notify(title, msg[:180], path)
    return str(path)


# ------------------------------------------------------------------ weekly
WEEKLY_PROMPT = """You are a grandmaster chess coach writing a student's weekly training plan.
Input: JSON with the student's rating, this week's stats, all-time stats, and the lessons
from each game. Output ONLY a JSON object:
{"summary": "2-3 sentences: how the week went and the single biggest lever for improvement",
 "priorities": [{"title": "...", "why": "evidence from the data", "drill": "specific, time-boxed practice"}],
 "schedule": [{"day": "Mon", "task": "..."}],
 "puzzle_themes": ["keys from allowed_puzzle_themes, max 4"],
 "opening_advice": "what to study in the openings they actually play (or empty)"}
2-3 priorities, ordered by expected rating gain. Base every claim on the data; adapt to the rating.
Never cite specific moves or variations."""


def weekly(send_notification: bool = True, use_claude: bool = True) -> str | None:
    con = db.connect()
    today = dt.date.today()
    week_start = (today - dt.timedelta(days=today.weekday())).isoformat()
    since = int((time.time() - 7 * 86400) * 1000)
    week = db.trends(con, since_ms=since)
    if not week.get("games"):
        log.info("No games in the last 7 days; no weekly report.")
        return None
    alltime = db.trends(con)
    games = [dict(r) for r in con.execute(
        "SELECT id, played_at, result, color, opening, accuracy, report_path, coaching_json "
        "FROM games WHERE played_at>=? ORDER BY played_at", (since,))]
    lessons = []
    for gm in games:
        cj = json.loads(gm.pop("coaching_json") or "{}")
        lessons += [les.get("title") for les in cj.get("lessons", [])]
    rating = con.execute("SELECT my_rating, rating_diff FROM games ORDER BY played_at DESC LIMIT 1").fetchone()
    for t in (week, alltime):  # readable motif names, not internal tags
        t["recurring_motifs"] = [[coaching.MOTIF_TEXT.get(k, k), v] for k, v in t.get("recurring_motifs", [])]
    payload = {"rating": (rating["my_rating"] or 0) + (rating["rating_diff"] or 0) if rating else None,
               "this_week": week, "all_time": alltime, "lesson_titles_this_week": lessons,
               "allowed_puzzle_themes": list(coaching.PUZZLE_THEMES)}
    plan = None
    if use_claude:
        try:
            exe = config.claude_path()
            import subprocess
            cmd = [exe, "-p", "--output-format", "json", "--tools", "", "--no-session-persistence",
                   "--system-prompt", WEEKLY_PROMPT]
            if config.CLAUDE_MODEL:
                cmd += ["--model", config.CLAUDE_MODEL]
            p = subprocess.run(cmd, input=json.dumps(payload), capture_output=True, text=True,
                               timeout=config.CLAUDE_TIMEOUT, cwd=str(config.DATA_DIR))
            plan = coaching._extract_json(json.loads(p.stdout)["result"])
            plan["puzzle_themes"] = [t for t in plan.get("puzzle_themes", []) if t in coaching.PUZZLE_THEMES]
            plan["_source"] = "Claude, from your stored games"
        except Exception as e:  # noqa: BLE001
            log.warning("Claude weekly plan unavailable (%s); using rule-based plan", e)
    if not plan:
        plan = _fallback_plan(week)
    path = report.weekly_report(week_start, week, plan, games)
    con.execute("INSERT OR REPLACE INTO weekly VALUES (?,?,?,?)",
                (week_start, str(path), json.dumps(plan), int(time.time())))
    con.commit()
    db.kv_set(con, "last_weekly", week_start)
    log.info("Weekly report: %s", path)
    if send_notification:
        notify.notify("Chess coach: your weekly plan", plan.get("summary", "")[:180], path)
    return str(path)


def _fallback_plan(week: dict) -> dict:
    pri, themes = [], []
    text_to_key = {v: k for k, v in coaching.MOTIF_TEXT.items()}
    for motif, n in week.get("recurring_motifs", [])[:3]:
        motif = text_to_key.get(motif, motif)
        theme = coaching.MOTIF_TO_THEME.get(motif)
        if theme and theme not in themes:
            themes.append(theme)
        pri.append({"title": coaching.MOTIF_TEXT.get(motif, motif).capitalize(),
                    "why": f"{n} of your errors this week", "drill":
                    f"15 minutes a day of '{coaching.PUZZLE_THEMES.get(theme, 'mixed')}' puzzles"})
    tp = week.get("time_pressure", {})
    if tp.get("share_of_blunders_in_time_trouble_pct", 0) >= 40:
        pri.append({"title": "Clock management", "why": f"{tp['share_of_blunders_in_time_trouble_pct']}% of "
                    "blunders came in time trouble", "drill": "Play 2 rapid games (10+5) and keep "
                    "at least a third of your time at move 25"})
    return {"summary": f"{week['games']} games, score {week['score_pct']}%, average accuracy "
                       f"{week['avg_accuracy']}%.", "priorities": pri, "puzzle_themes": themes,
            "_source": "rule-based (Claude unavailable)"}


def maybe_weekly() -> None:
    con = db.connect()
    today = dt.date.today()
    week_start = (today - dt.timedelta(days=today.weekday())).isoformat()
    if db.kv_get(con, "last_weekly") != week_start and today.weekday() == 0:
        weekly()


# ------------------------------------------------------------------ watcher
def watch() -> None:
    """Poll Lichess every POLL_SECONDS for newly finished games.

    (Lichess's public game stream, /api/stream/games-by-users, only carries games
    where *both* players are on the list, so it cannot see your games against other
    people. Polling with `since` is the reliable route without an OAuth token.)
    """
    con = db.connect()
    since = db.kv_get(con, "watch_since")
    if since is None:
        since = int(time.time() * 1000) - 3600 * 1000  # first run: only the last hour
        db.kv_set(con, "watch_since", since)
    since = int(since)
    log.info("Watching Lichess user %s (poll every %ds). Reports go to %s",
             config.USERNAME, config.POLL_SECONDS, config.REPORTS_DIR)
    try:
        while True:
            t0 = time.time()
            try:
                found = lichess.latest_finished_games(n=10, since_ms=since)
                for g in reversed(found):  # oldest first
                    if not db.is_processed(con, g["id"]):
                        _safe_review(con, g)
                    since = max(since, int(g.get("lastMoveAt") or 0) + 1)
                db.kv_set(con, "watch_since", since)
                log.debug("poll: %d candidate game(s)", len(found))
                maybe_weekly()
            except Exception as e:  # noqa: BLE001
                log.warning("Poll failed: %s", e)
            time.sleep(max(1.0, config.POLL_SECONDS - (time.time() - t0)))
    except KeyboardInterrupt:
        log.info("Watcher stopped.")


def _safe_review(con, game) -> None:
    gid = game if isinstance(game, str) else game["id"]
    try:
        review(game)
    except Exception as e:  # noqa: BLE001
        log.exception("Review of %s failed: %s", gid, e)
        tries = int(db.kv_get(con, f"errors:{gid}", 0)) + 1
        db.kv_set(con, f"errors:{gid}", tries)
        # Give up after 3 attempts so one broken game can't loop forever
        db.mark(con, gid, "skipped" if tries >= 3 else "error", str(e)[:300])
