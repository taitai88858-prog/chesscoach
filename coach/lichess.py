"""Minimal Lichess API client (stdlib only) with rate-limit back-off.

Lichess asks API clients to make one request at a time and, after an HTTP 429,
to wait a full minute before retrying. We do that, doubling the wait on repeats.
"""
from __future__ import annotations

import json
import logging
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from . import config

log = logging.getLogger("coach.lichess")
UA = "personal-chess-coach/1.0 (python-chess; single-user)"
FINISHED_SKIP = {"aborted", "noStart"}
IN_PROGRESS = {"created", "started"}


class NotFound(Exception):
    pass


def _headers(accept: str) -> dict:
    h = {"User-Agent": UA, "Accept": accept}
    if config.LICHESS_TOKEN:
        h["Authorization"] = f"Bearer {config.LICHESS_TOKEN}"
    return h


def _open(url: str, *, accept: str, data: bytes | None = None, timeout: float = 60,
          max_429: int = 6):
    """Open a URL, backing off on 429 and retrying transient network errors."""
    wait = 60.0
    net_errors = 0
    for _ in range(max_429 + 5):
        req = urllib.request.Request(url, data=data, headers=_headers(accept),
                                     method="POST" if data is not None else "GET")
        try:
            return urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            if e.code == 429:
                log.warning("Lichess rate limit (429). Waiting %ds before retrying.", wait)
                time.sleep(wait)
                wait = min(wait * 2, 900)
                continue
            if e.code == 404:
                raise NotFound(url) from e
            if 500 <= e.code < 600 and net_errors < 4:
                net_errors += 1
                time.sleep(5 * net_errors)
                continue
            raise
        except (urllib.error.URLError, socket.timeout, ConnectionError) as e:
            if net_errors >= 4:
                raise
            net_errors += 1
            log.warning("Network error talking to Lichess (%s); retry %d", e, net_errors)
            time.sleep(5 * net_errors)
    raise RuntimeError(f"Gave up on {url} after repeated rate limiting")


def _get_json(path: str, params: dict | None = None):
    url = config.LICHESS_BASE + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    with _open(url, accept="application/json") as r:
        return json.loads(r.read().decode())


GAME_PARAMS = {"clocks": "true", "opening": "true", "pgnInJson": "true",
               "evals": "false", "division": "true"}


def user(username: str = None) -> dict:
    return _get_json(f"/api/user/{username or config.USERNAME}")


def export_game(game_id: str) -> dict:
    return _get_json(f"/game/export/{game_id}", GAME_PARAMS)


def current_game(username: str = None) -> dict | None:
    """The user's ongoing game, or their most recent one if none is ongoing."""
    try:
        return _get_json(f"/api/user/{username or config.USERNAME}/current-game", GAME_PARAMS)
    except NotFound:
        return None


def recent_games(since_ms: int | None = None, max_games: int = 20,
                 username: str = None) -> list[dict]:
    """Finished games, newest first. Raises NotFound if the bulk export endpoint is
    unavailable from this network (callers fall back to current_game)."""
    params = dict(GAME_PARAMS, max=str(max_games), finished="true")
    if since_ms:
        params["since"] = str(since_ms)
    url = (f"{config.LICHESS_BASE}/api/games/user/{username or config.USERNAME}?"
           + urllib.parse.urlencode(params))
    out = []
    with _open(url, accept="application/x-ndjson", timeout=120) as r:
        for line in r:
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


def latest_finished_games(n: int = 1, since_ms: int | None = None) -> list[dict]:
    """Best effort list of the user's most recent finished games."""
    try:
        return recent_games(since_ms=since_ms, max_games=n)
    except NotFound:
        log.info("Bulk game export unavailable; falling back to current-game endpoint")
        g = current_game()
        if g and is_finished(g) and (not since_ms or g.get("lastMoveAt", 0) >= since_ms):
            return [g]
        return []


def status_name(game: dict) -> str:
    """Game status as a name. Streams may send a numeric code plus statusName."""
    s = game.get("statusName") or game.get("status")
    if isinstance(s, int):
        return {10: "created", 20: "started", 25: "aborted", 26: "noStart"}.get(s, "finished")
    return str(s or "unknown")


def is_finished(game: dict) -> bool:
    return status_name(game) not in IN_PROGRESS


def explorer(fen: str, rating_band: list[int] | None = None) -> dict | None:
    """Opening explorer (Lichess player DB). Returns None if unreachable/unauthorised."""
    params = {"variant": "standard", "fen": fen, "speeds": "blitz,rapid,classical",
              "moves": "12", "topGames": "0", "recentGames": "0"}
    if rating_band:
        params["ratings"] = ",".join(str(r) for r in rating_band)
    url = config.EXPLORER_BASE + "/lichess?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers=_headers("application/json"))
    try:  # single attempt: the explorer is optional, never worth waiting for
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read().decode())
    except Exception as e:  # network blocked, 401, 429, etc.
        log.info("Opening explorer unavailable (%s)", e)
        return None
