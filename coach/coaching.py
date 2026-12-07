"""GM-coach layer: structured engine data in, 2-3 lessons out, via headless `claude -p`.

Integrity rule: Claude never supplies variations. The report draws every line from
Stockfish output. Any move Claude mentions in prose is checked with python-chess
against the game, the engine lines and the moment's legal moves; if it fails, Claude
is asked once to fix it, and failing sentences are then removed.
"""
from __future__ import annotations

import json
import logging
import re
import subprocess

import chess

from . import config

log = logging.getLogger("coach.coaching")

PUZZLE_THEMES = {
    "hangingPiece": "Hanging piece", "fork": "Fork", "pin": "Pin", "skewer": "Skewer",
    "discoveredAttack": "Discovered attack", "mateIn1": "Mate in 1", "mateIn2": "Mate in 2",
    "mate": "Checkmate", "backRankMate": "Back-rank mate", "defensiveMove": "Defensive move",
    "advantage": "Advantage (convert)", "crushing": "Crushing (convert)",
    "trappedPiece": "Trapped piece", "kingsideAttack": "Kingside attack",
    "exposedKing": "Exposed king", "opening": "Opening", "middlegame": "Middlegame",
    "endgame": "Endgame", "rookEndgame": "Rook endgame", "pawnEndgame": "Pawn endgame",
    "quietMove": "Quiet move", "deflection": "Deflection", "attraction": "Attraction",
    "capturingDefender": "Capture the defender", "intermezzo": "Intermezzo",
    "short": "Short puzzles (speed)", "oneMove": "One-move puzzles (speed)",
}
MOTIF_TO_THEME = {
    "hanging_piece": "hangingPiece", "missed_free_material": "hangingPiece",
    "allowed_fork": "fork", "missed_fork": "fork", "allowed_pin": "pin",
    "allowed_mate": "defensiveMove", "missed_mate": "mateIn2", "back_rank": "backRankMate",
    "missed_tactic": "advantage", "allowed_tactic": "defensiveMove",
    "missed_win": "crushing", "missed_punish": "hangingPiece",
    "time_pressure": "short", "opening_inaccuracy": "opening", "positional": "quietMove",
}
MOTIF_TEXT = {
    "hanging_piece": "left a piece where it could be taken for free",
    "missed_free_material": "missed free material",
    "allowed_fork": "allowed a fork", "missed_fork": "missed a fork",
    "allowed_pin": "allowed a pin", "allowed_mate": "allowed a forced mate",
    "missed_mate": "missed a forced mate", "back_rank": "back-rank weakness",
    "missed_tactic": "missed a winning tactic", "allowed_tactic": "allowed a tactic",
    "missed_win": "let a winning position slip", "missed_punish": "didn't punish an opponent error",
    "time_pressure": "low on the clock", "opening_inaccuracy": "opening imprecision",
    "positional": "positional/plan error",
}

SYSTEM_PROMPT = """You are a grandmaster chess coach reviewing one of your student's games.
You receive structured Stockfish data and the student's history as JSON. Output ONLY a
JSON object, no prose before or after, with this shape:
{
 "headline": "one sentence: the story of the game from the student's side",
 "lessons": [
   {"moment_id": "<id from candidates>",
    "title": "short, memorable lesson name (a principle, not a move)",
    "what_happened": "what the student played and what it allowed, concretely",
    "what_the_position_needed": "the idea/plan the position called for and WHY (threats, weak squares, piece activity, king safety)",
    "thinking_habit": "the specific question or checklist step that would have found it at the board",
    "show_line": "best" or "reply"}
 ],
 "opening": "2-3 sentences: name the opening, where the student left known theory, and what the opening's main idea is",
 "time": "1-2 sentences on time use, using the numbers given",
 "recurring": "1-2 sentences connecting this game to the history (or empty string if no history)",
 "next_game_focus": "one concrete habit to practise in the next game",
 "puzzle_themes": ["theme keys from allowed_puzzle_themes, most relevant first, max 3"]
}
Coaching rules:
- Pick the 2 or 3 MOST INSTRUCTIVE moments from the candidates, never more. Prefer
  moments that teach a transferable habit, and the critical moment. Ignore tiny edges.
- Explain ideas and plans, not move lists. Teach piece placement too: which piece was
  badly placed (knight on the rim, bad bishop, passive rook, king in the centre) and where
  it belonged (outposts, open files, long diagonals), and the plan the pawn structure called for. "Best was X" alone is useless; say what the
  position needed and what the student overlooked.
- Adapt to the student's rating (given). Under ~1200: blunder-check habits, loose pieces,
  checks/captures/threats, development and king safety. 1200-1800: tactics in context,
  planning, pawn structure, conversion. Above: deeper strategy and calculation discipline.
- NEVER invent variations or moves. Only mention moves that appear in the game or in the
  engine lines provided for that moment. Refer to squares and pieces in words when unsure.
  The report prints the engine line itself; you choose "best" (the engine's line for the
  student) or "reply" (the opponent's best answer to the student's move).
- Win% numbers are the student's winning chances. Be direct and encouraging, no fluff.
"""


# ------------------------------------------------------------------ candidates
def _sev(m) -> float:
    s = m.win_drop
    if m.missed_win:
        s += 10
    if m.missed_opportunity:
        s += 5
    if m.is_critical:
        s += 5
    return s


def build_payload(meta: dict, analysis, opening: dict, history: dict, rating_info: dict) -> dict:
    mine = analysis.mine()
    cands = sorted([m for m in mine if m.classification or m.missed_win or m.missed_opportunity],
                   key=_sev, reverse=True)[:7]
    cands.sort(key=lambda m: m.ply)
    by_ply = {m.ply: m for m in analysis.moves}

    def line(l):
        return None if l is None else {"moves": l.san, "eval_for_student": (
            f"mate in {l.mate}" if l.mate else f"{(l.cp or 0) / 100:+.2f}"), "win_pct": l.win}

    candidates = []
    for m in cands:
        prev = by_ply.get(m.ply - 1)
        candidates.append({
            "moment_id": f"ply{m.ply}",
            "move": f"{m.move_no}{'.' if m.color == 'white' else '...'} {m.san}",
            "phase": m.phase, "fen_before": m.fen_before,
            "previous_opponent_move": prev.san if prev else None,
            "classification": m.classification or ("missed win" if m.missed_win else "missed chance"),
            "win_pct_before": m.win_before, "win_pct_after": m.win_after, "win_drop": m.win_drop,
            "eval_before": m.eval_before, "eval_after": m.eval_after,
            "engine_best_lines": [line(l) for l in m.best],
            "opponent_best_reply_after_your_move": line(m.reply),
            "motifs": [MOTIF_TEXT.get(t, t) for t in m.motifs],
            "clock_before_s": m.clock_before, "time_spent_s": m.time_spent,
            "is_critical_moment": m.is_critical,
        })

    spent = [(m.time_spent or 0, m) for m in mine if m.time_spent is not None]
    phase_time = {}
    for s, m in spent:
        phase_time[m.phase] = round(phase_time.get(m.phase, 0) + s)
    longest = sorted(spent, key=lambda x: -x[0])[:3]
    time_summary = {
        "time_control": meta["time_control"],
        "seconds_spent_by_phase": phase_time,
        "longest_thinks": [f"{m.move_no}{'.' if m.color == 'white' else '...'}{m.san}: {s:.0f}s"
                           for s, m in longest],
        "clock_left_at_end_s": next((m.clock_after for m in reversed(mine)
                                     if m.clock_after is not None), None),
        "moves_played_under_time_pressure": sum(1 for m in mine if "time_pressure" in m.motifs),
        "errors_under_time_pressure": sum(1 for m in mine if m.classification and "time_pressure" in m.motifs),
        "opponent_clock_left_at_end_s": next((m.clock_after for m in reversed(analysis.moves)
                                              if not m.is_mine and m.clock_after is not None), None),
    }
    opp_errors = [f"{m.move_no}{'.' if m.color == 'white' else '...'}{m.san} ({m.classification})"
                  for m in analysis.moves if not m.is_mine and m.classification in ("mistake", "blunder")]
    return {
        "student": {"username": config.USERNAME, **rating_info, "color": meta["color"]},
        "game": {"id": meta["id"], "result_for_student": meta["result"], "termination": meta["status"],
                 "opponent_rating": meta["opp_rating"], "moves_san": [m.san for m in analysis.moves],
                 "student_accuracy": analysis.accuracy_me, "opponent_accuracy": analysis.accuracy_opp,
                 "opponent_mistakes_and_blunders": opp_errors},
        "opening": {k: opening[k] for k in ("name", "eco", "book_moves", "my_exit_ply", "exit_note", "source")},
        "time": time_summary,
        "candidates": candidates,
        "history": history,
        "allowed_puzzle_themes": list(PUZZLE_THEMES),
    }


# ------------------------------------------------------------------ validation
MOVE_RE = re.compile(
    r"(?<![\w-])(?:\d+\.(?:\.\.)?\s*)?"
    r"(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8]=[QRBN]|[a-h][1-8])"
    r"[+#]?[!?]*(?![\w])")
RUN_SEP = re.compile(r"^[\s]*(?:\d+\.(?:\.\.)?)?\s*$")


def _norm(san: str) -> str:
    return san.rstrip("+#!?")


def _is_pawn_square(tok: str) -> bool:
    return bool(re.fullmatch(r"[a-h][1-8]", tok))


def _legal_seq(fen: str, seq: list[str]) -> bool:
    b = chess.Board(fen)
    for tok in seq:
        try:
            b.push_san(tok)
        except ValueError:
            return False
    return True


def _contains(hay: list[str], needle: list[str]) -> bool:
    n = len(needle)
    return any(hay[i:i + n] == needle for i in range(len(hay) - n + 1))


def validate(coaching: dict, payload: dict) -> list[str]:
    """Return a list of problems (empty = every move mentioned is verified)."""
    game_moves = [_norm(s) for s in payload["game"]["moves_san"]]
    cand = {c["moment_id"]: c for c in payload["candidates"]}
    known_lines = [game_moves]
    for c in payload["candidates"]:
        for l in c["engine_best_lines"] + [c["opponent_best_reply_after_your_move"]]:
            if l:
                known_lines.append([_norm(s) for s in l["moves"]])
    known = {s for line in known_lines for s in line}
    problems = []

    def check_text(text: str, fens: list[str], where: str):
        if not isinstance(text, str):
            return
        matches = list(MOVE_RE.finditer(text))
        runs, cur, last_end = [], [], None
        for mt in matches:
            if cur and RUN_SEP.match(text[last_end:mt.start()]):
                cur.append(mt.group(1))
            else:
                if cur:
                    runs.append(cur)
                cur = [mt.group(1)]
            last_end = mt.end()
        if cur:
            runs.append(cur)
        for run in runs:
            toks = [_norm(t) for t in run]
            if len(toks) == 1:
                t = toks[0]
                if _is_pawn_square(t):
                    continue  # bare squares ("the f7 square") are fine
                ok = t in known or any(_legal_seq(f, [t]) for f in fens)
            else:
                ok = any(_contains(l, toks) for l in known_lines) or \
                    any(_legal_seq(f, toks) for f in fens)
            if not ok:
                problems.append(f"{where}: '{' '.join(run)}' is not in the game or engine lines"
                                " (and is not legal in that position)")

    lessons = coaching.get("lessons") or []
    if not 1 <= len(lessons) <= 3:
        problems.append(f"expected 2-3 lessons, got {len(lessons)}")
    for i, les in enumerate(lessons):
        c = cand.get(les.get("moment_id"))
        if not c:
            problems.append(f"lesson {i + 1}: unknown moment_id {les.get('moment_id')!r}")
            continue
        b = chess.Board(c["fen_before"])
        played = c["move"].split()[-1]
        fens = [c["fen_before"]]
        try:
            b.push_san(played)
            fens.append(b.fen())
        except ValueError:
            pass
        for k in ("title", "what_happened", "what_the_position_needed", "thinking_habit"):
            check_text(les.get(k, ""), fens, f"lesson {i + 1} {k}")
    for k in ("headline", "opening", "time", "recurring", "next_game_focus"):
        check_text(coaching.get(k, ""), [], k)
    return problems


def _strip_bad_sentences(coaching: dict, payload: dict) -> dict:
    """Last resort: drop any sentence that still fails validation."""
    def clean(text, fens_fn):
        if not isinstance(text, str):
            return text
        kept = []
        for sent in re.split(r"(?<=[.!?])\s+", text):
            probe = {"lessons": [], "headline": sent}
            if fens_fn:
                probe = {"lessons": [dict(fens_fn, title=sent)]}
            errs = [p for p in validate(probe, payload) if "expected 2-3" not in p]
            if not errs:
                kept.append(sent)
        return " ".join(kept)
    for k in ("headline", "opening", "time", "recurring", "next_game_focus"):
        coaching[k] = clean(coaching.get(k, ""), None)
    for les in coaching.get("lessons", []):
        base = {"moment_id": les.get("moment_id")}
        for k in ("title", "what_happened", "what_the_position_needed", "thinking_habit"):
            les[k] = clean(les.get(k, ""), base)
    coaching["_sanitised"] = True
    return coaching


# ------------------------------------------------------------------ Claude call
def _extract_json(text: str) -> dict:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise ValueError("no JSON object in Claude output")
    return json.loads(text[start:end + 1])


def _run_claude(prompt: str, system_prompt: str = SYSTEM_PROMPT) -> str:
    exe = config.claude_path()
    if not exe:
        raise FileNotFoundError("claude CLI not found")
    base = [exe, "-p", "--output-format", "json"]
    if config.CLAUDE_MODEL:
        base += ["--model", config.CLAUDE_MODEL]
    attempts = [base + ["--tools", "", "--no-session-persistence", "--system-prompt", system_prompt],
                base + ["--append-system-prompt", system_prompt]]  # older CLIs
    last_err = ""
    for cmd in attempts:
        p = subprocess.run(cmd, input=prompt, capture_output=True, text=True,
                           timeout=config.CLAUDE_TIMEOUT, cwd=str(config.DATA_DIR))
        if p.returncode == 0:
            try:
                wrapper = json.loads(p.stdout)
                if wrapper.get("is_error"):
                    last_err = wrapper.get("result", "error")
                    continue
                return wrapper.get("result", "")
            except json.JSONDecodeError:
                return p.stdout
        last_err = (p.stderr or p.stdout)[-500:]
    raise RuntimeError(f"claude -p failed: {last_err}")


def coach(payload: dict) -> dict:
    """Ask Claude for coaching; falls back to engine-only lessons if unavailable."""
    if not payload["candidates"]:
        return fallback(payload, note="clean game: no errors above the inaccuracy threshold")
    prompt = ("Review this game. Data:\n" + json.dumps(payload, indent=1)
              + "\n\nReturn only the JSON object described in your instructions.")
    try:
        out = _extract_json(_run_claude(prompt))
        problems = validate(out, payload)
        if problems:
            log.info("Coaching failed validation, asking for a fix: %s", problems)
            fix = (prompt + "\n\nYour previous answer was:\n" + json.dumps(out)
                   + "\n\nIt has these problems:\n- " + "\n- ".join(problems)
                   + "\nRewrite it fixing every problem. Mention only moves from the game or the "
                     "engine lines given for that moment. Return only the JSON object.")
            out = _extract_json(_run_claude(fix))
            if validate(out, payload):
                out = _strip_bad_sentences(out, payload)
        out["puzzle_themes"] = [t for t in out.get("puzzle_themes", []) if t in PUZZLE_THEMES][:3]
        out["_source"] = "claude"
        return out
    except Exception as e:  # noqa: BLE001
        log.warning("Claude coaching unavailable (%s); using engine-only summary", e)
        return fallback(payload, note=str(e)[:200])


def fallback(payload: dict, note: str = "") -> dict:
    """Deterministic lessons from engine data alone (no LLM)."""
    cands = sorted(payload["candidates"], key=lambda c: -c["win_drop"])[:3]
    lessons = []
    for c in cands:
        best = c["engine_best_lines"][0]["moves"][0] if c["engine_best_lines"] else "?"
        motifs = ", ".join(c["motifs"]) or "a positional slip"
        lessons.append({
            "moment_id": c["moment_id"],
            "title": motifs.capitalize(),
            "what_happened": f"{c['move']} dropped your winning chances from {c['win_pct_before']:.0f}% "
                             f"to {c['win_pct_after']:.0f}% ({motifs}).",
            "what_the_position_needed": f"The engine preferred {best}; see the line below.",
            "thinking_habit": "Before every move: list the opponent's checks, captures and threats "
                              "after your move.",
            "show_line": "reply" if c["opponent_best_reply_after_your_move"] else "best",
        })
    motifs = [m for c in cands for m in c["motifs"]]
    themes = []
    for key, text in MOTIF_TEXT.items():
        if text in motifs and MOTIF_TO_THEME[key] not in themes:
            themes.append(MOTIF_TO_THEME[key])
    t = payload["time"]
    return {
        "headline": f"{payload['game']['result_for_student'].capitalize()} — accuracy "
                    f"{payload['game']['student_accuracy']}%.",
        "lessons": lessons,
        "opening": f"{payload['opening']['name']}. {payload['opening']['exit_note']}",
        "time": f"Clock left at the end: {t['clock_left_at_end_s']}s; "
                f"{t['errors_under_time_pressure']} error(s) under time pressure.",
        "recurring": "", "next_game_focus": "Blunder-check every move: checks, captures, threats.",
        "puzzle_themes": themes[:3], "_source": "engine-only", "_note": note,
    }
