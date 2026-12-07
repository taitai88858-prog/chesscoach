"""Coach server: lets the phone app ask Claude free-text questions, answered by Claude
Code on YOUR computer with YOUR subscription (`claude -p`, no API key).

Run `python3 coach.py serve`, make it reachable from your phone over HTTPS (Tailscale
`tailscale serve`, see README), then enter the address and pairing code in the app.

Endpoints (all need `Authorization: Bearer <pairing code>`):
  GET  /health  -> {"ok": true}
  POST /ask     {question, context, fen, fenBefore?, lines?, history?} -> {answer, removed}

Every move Claude names is checked: it must be in a Stockfish line (from the phone or a
fresh run here) or be legal in the position. Unverified sentences are removed.
"""
from __future__ import annotations

import hmac
import json
import logging
import re
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import chess

from . import coaching, config, engine

log = logging.getLogger("coach.server")

CHAT_PROMPT = """You are a grandmaster chess coach talking with your student on their phone,
next to an analysis board. You get the position, Stockfish's verdict and lines, and the
student's question. Answer in plain text, no headings: at most 150 words, short paragraphs
or a few "- " bullets. Explain ideas, plans and principles a club player can reuse, not
move lists: piece placement (good and bad squares, outposts, good and bad bishops, rooks
on open files, the worst piece and where it belongs) and plans from the pawn structure. When the
context names a pawn structure (IQP, Carlsbad, French chain...) or an endgame type (rook endgame,
opposite-coloured bishops...), teach its standard plans and theory: that is how a club player improves. Adapt to the student's rating. The context says which colour the student plays: "I/my" is
always that colour, and every win% is the student's winning chances. Keep straight which
position is which (before or after the move discussed) and whose turn it is.
NEVER invent moves or variations: only name moves that appear in the Stockfish lines or
facts given, or the student's own move. If you would like to discuss another move, describe
the idea in words instead. Win% numbers are the student's winning chances."""

MAX_BODY = 64 * 1024
_lock = threading.Lock()  # one Claude call at a time


def pairing_code() -> str:
    code = config._get("BRIDGE_TOKEN", "")
    if not code:
        code = secrets.token_urlsafe(9)
        config.save_setting("bridge_token", code)
    return code


def _engine_lines(fen: str, depth: int) -> list[list[str]]:
    try:
        res = engine.check_line(fen, [], depth=depth, multipv=3)
    except Exception as e:  # noqa: BLE001
        log.warning("Stockfish check failed: %s", e)
        return []
    return [ln["san"] for ln in res["lines"] if ln["san"]]


def _verify(text: str, fens: list[str], known_lines: list[list[str]]) -> list[str]:
    """Problems in `text`: move runs that are neither in a known line nor legal."""
    norm = coaching._norm
    lines = [[norm(s) for s in ln] for ln in known_lines if ln]
    known = {s for ln in lines for s in ln}
    matches = list(coaching.MOVE_RE.finditer(text))
    runs, cur, last_end = [], [], None
    for mt in matches:
        if cur and coaching.RUN_SEP.match(text[last_end:mt.start()]):
            cur.append(mt.group(1))
        else:
            if cur:
                runs.append(cur)
            cur = [mt.group(1)]
        last_end = mt.end()
    if cur:
        runs.append(cur)
    bad = []
    for run in runs:
        toks = [norm(t) for t in run]
        if len(toks) == 1:
            t = toks[0]
            if coaching._is_pawn_square(t):
                continue
            ok = t in known or any(coaching._legal_seq(f, [t]) for f in fens)
        else:
            ok = any(coaching._contains(ln, toks) for ln in lines) or any(coaching._legal_seq(f, toks) for f in fens)
        if not ok:
            bad.append(" ".join(run))
    return bad


def _strip(text: str, fens: list[str], known_lines: list[list[str]]) -> tuple[str, int]:
    kept, removed = [], 0
    for para in text.split("\n"):
        sents = re.split(r"(?<=[.!?])\s+", para)
        good = [s for s in sents if not _verify(s, fens, known_lines)]
        removed += len(sents) - len(good)
        kept.append(" ".join(good))
    return "\n".join(kept).strip(), removed


def answer(req: dict, depth: int = 18) -> dict:
    question = str(req.get("question", "")).strip()[:1000]
    fen = str(req.get("fen", ""))
    if not question:
        raise ValueError("empty question")
    try:
        chess.Board(fen)
    except ValueError:
        raise ValueError("bad FEN")
    fens = [fen]
    fen_before = req.get("fenBefore")
    if fen_before:
        try:
            chess.Board(fen_before)
            fens.append(fen_before)
        except ValueError:
            pass
    known = [ln for ln in (req.get("lines") or []) if isinstance(ln, list)]
    fresh = _engine_lines(fen, depth)
    known += fresh
    parts = [str(req.get("context", ""))[:6000]]
    if fresh:
        parts.append(f"Fresh Stockfish lines (depth {depth}) for the current position: "
                     + " | ".join(" ".join(ln[:8]) for ln in fresh))
    for h in (req.get("history") or [])[-3:]:
        parts.append(f"Earlier, the student asked: {str(h.get('q', ''))[:300]}\nYou answered: {str(h.get('a', ''))[:800]}")
    parts.append(f"Student's question: {question}")
    prompt = "\n\n".join(p for p in parts if p)
    with _lock:
        text = coaching._run_claude(prompt, CHAT_PROMPT).strip()
        bad = _verify(text, fens, known)
        if bad:
            log.info("Re-asking: unverified moves %s", bad)
            text = coaching._run_claude(
                prompt + "\n\nYour previous answer named moves that are not in the Stockfish lines and are not "
                f"legal here: {', '.join(bad)}. Answer again, naming only moves from the lines given.",
                CHAT_PROMPT).strip()
    text, removed = _strip(text, fens, known)
    return {"answer": text or "I couldn't give a verified answer to that. Try asking about the plan or the threats.",
            "removed": removed}


class Handler(BaseHTTPRequestHandler):
    server_version = "ChessCoach/1"
    token = ""
    origin = "*"
    depth = 18

    def log_message(self, fmt, *args):  # noqa: N802
        log.info("%s %s", self.address_string(), fmt % args)

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", self.origin)
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Vary", "Origin")

    def _json(self, code: int, obj: dict):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorised(self) -> bool:
        got = self.headers.get("Authorization", "")
        return hmac.compare_digest(got.encode(), f"Bearer {self.token}".encode())

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):  # noqa: N802
        if self.path.split("?")[0] != "/health":
            return self._json(404, {"error": "not found"})
        if not self._authorised():
            return self._json(401, {"error": "wrong pairing code"})
        self._json(200, {"ok": True, "claude": bool(config.claude_path()), "stockfish": bool(config.stockfish_path())})

    def do_POST(self):  # noqa: N802
        if self.path.split("?")[0] != "/ask":
            return self._json(404, {"error": "not found"})
        if not self._authorised():
            return self._json(401, {"error": "wrong pairing code"})
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BODY:
            return self._json(413, {"error": "request too large"})
        try:
            req = json.loads(self.rfile.read(n))
            return self._json(200, answer(req, self.depth))
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            log.exception("ask failed")
            return self._json(500, {"error": f"Claude Code failed on the computer: {str(e)[:200]}"})


def serve(host: str = "127.0.0.1", port: int = 8765, origin: str = "*", depth: int = 18) -> None:
    Handler.token = pairing_code()
    Handler.origin = origin
    Handler.depth = depth
    httpd = ThreadingHTTPServer((host, port), Handler)
    print(f"Coach server on http://{host}:{port}")
    print(f"Pairing code: {Handler.token}")
    print("Make it reachable from your phone over HTTPS, e.g. `tailscale serve --bg "
          f"{port}`, then enter that https:// address and the pairing code in the app's Settings.")
    if not config.claude_path():
        print("Warning: Claude Code CLI not found; questions will fail until `claude` is installed and logged in.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
