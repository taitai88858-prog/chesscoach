"""Stockfish analysis of a finished game.

Every position is searched once (depth ~20, MultiPV 3). For each move we compare the
mover's winning chances before and after it, using the Lichess win% formula, and
classify by the drop: inaccuracy >= 10, mistake >= 20, blunder >= 30 points.
"""
from __future__ import annotations

import io
import math
import statistics
from dataclasses import asdict, dataclass, field

import chess
import chess.engine
import chess.pgn

from . import config

VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5,
          chess.QUEEN: 9, chess.KING: 0}
PV_PLIES = 10  # how much of each engine line we keep


# ---------------------------------------------------------------- win% / accuracy
def win_pct(score: chess.engine.PovScore | chess.engine.Score, pov: chess.Color | None = None) -> float:
    """Lichess win% from a centipawn/mate score (mate -> +-1000cp ceiling)."""
    s = score.pov(pov) if pov is not None else score
    cp = s.score(mate_score=100000)
    cp = max(-1000, min(1000, cp))
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def move_accuracy(win_drop: float) -> float:
    """Lichess per-move accuracy from the mover's win% drop."""
    if win_drop <= 0:
        return 100.0
    raw = 103.1668100711649 * math.exp(-0.04354415386753951 * win_drop) - 3.166924740191411
    return max(0.0, min(100.0, raw + 1))


def game_accuracy(white_wins: list[float], drops: list[float], movers: list[bool],
                  color: chess.Color) -> float | None:
    """Lichess game accuracy: mean of the volatility-weighted mean and the harmonic
    mean of per-move accuracies. white_wins has one entry per position (N+1)."""
    n = len(drops)
    if n == 0:
        return None
    window = max(2, min(8, n // 10))
    vals = white_wins
    windows = [vals[:window]] * max(0, min(window, len(vals)) - 2)
    windows += [vals[i:i + window] for i in range(0, len(vals) - window + 1)]
    weights = [max(0.5, min(12.0, statistics.pstdev(w))) for w in windows]
    accs, ws = [], []
    for i in range(n):
        if movers[i] != color:
            continue
        accs.append(move_accuracy(drops[i]))
        ws.append(weights[i] if i < len(weights) else 1.0)
    if not accs:
        return None
    weighted = sum(a * w for a, w in zip(accs, ws)) / sum(ws)
    harmonic = len(accs) / sum(1 / max(a, 0.01) for a in accs)
    return round((weighted + harmonic) / 2, 1)


# ---------------------------------------------------------------- data model
@dataclass
class Line:
    san: list[str]
    uci: list[str]
    cp: int | None          # from the mover's point of view
    mate: int | None
    win: float              # mover's win%


@dataclass
class MoveAnalysis:
    ply: int                # 1-based half-move number
    move_no: int
    color: str              # "white" | "black"
    is_mine: bool
    san: str
    uci: str
    fen_before: str
    fen_after: str
    phase: str
    win_before: float       # mover's win% before (best play)
    win_after: float        # mover's win% after the move played
    win_drop: float
    eval_before: str        # human readable, mover POV, e.g. "+1.3" or "#4"
    eval_after: str
    best: list[Line] = field(default_factory=list)   # top lines before the move
    reply: Line | None = None                          # opponent's best answer after
    classification: str | None = None                  # inaccuracy | mistake | blunder
    accuracy: float = 100.0
    clock_after: float | None = None                   # seconds left after the move
    clock_before: float | None = None
    time_spent: float | None = None
    motifs: list[str] = field(default_factory=list)
    missed_win: bool = False
    missed_opportunity: bool = False
    is_best: bool = False
    is_critical: bool = False


@dataclass
class GameAnalysis:
    game_id: str
    my_color: str
    moves: list[MoveAnalysis]
    white_wins: list[float]              # white win% per position (N+1)
    accuracy_me: float | None
    accuracy_opp: float | None
    critical_ply: int | None
    initial_seconds: int | None
    increment: int | None

    def mine(self) -> list[MoveAnalysis]:
        return [m for m in self.moves if m.is_mine]

    def to_dict(self) -> dict:
        return asdict(self)


# ---------------------------------------------------------------- helpers
def _fmt(score: chess.engine.Score) -> str:
    if score.is_mate():
        m = score.mate()
        return f"#{m}" if m > 0 else f"#-{abs(m)}" if m < 0 else "#0"
    return f"{score.score() / 100:+.1f}"


def material(board: chess.Board, color: chess.Color) -> int:
    return sum(VALUES[p.piece_type] for p in board.piece_map().values() if p.color == color)


def _balance(board: chess.Board, me: chess.Color) -> int:
    return material(board, me) - material(board, not me)


def _pv_material_swing(board: chess.Board, pv: list[chess.Move], me: chess.Color,
                       plies: int = 6) -> int:
    """Material change for `me` along the first plies of a line, extended while
    the last move was a capture (so we don't stop mid-exchange)."""
    b = board.copy(stack=False)
    start = _balance(b, me)
    for i, mv in enumerate(pv):
        if i >= plies and not (i < plies + 3 and b.is_capture(mv)):
            break
        if mv not in b.legal_moves:
            break
        b.push(mv)
    return _balance(b, me) - start


def _forked_targets(board: chess.Board, sq: chess.Square) -> list[chess.Square]:
    """Valuable enemy pieces attacked by the piece on sq that it can profitably hit."""
    piece = board.piece_at(sq)
    if not piece:
        return []
    out = []
    for t in board.attacks(sq):
        victim = board.piece_at(t)
        if not victim or victim.color == piece.color:
            continue
        if victim.piece_type == chess.KING:
            out.append(t)
        elif VALUES[victim.piece_type] >= 3 and (
                VALUES[victim.piece_type] > VALUES[piece.piece_type]
                or not board.is_attacked_by(victim.color, t)):
            out.append(t)
    return out


def _is_fork(board: chess.Board, move: chess.Move) -> bool:
    if move not in board.legal_moves:
        return False
    b = board.copy(stack=False)
    b.push(move)
    return len(_forked_targets(b, move.to_square)) >= 2


def phase_of(ply_index: int, board: chess.Board, division: dict | None) -> str:
    """Phase for the position at ply_index (0 = start). Uses Lichess's division
    when available, else counts minor and major pieces."""
    if division and (division.get("middle") or division.get("end")):
        mid, end = division.get("middle"), division.get("end")
        if end and ply_index >= end:
            return "endgame"
        if mid and ply_index >= mid:
            return "middlegame"
        return "opening" if mid else ("opening" if ply_index < 20 else "middlegame")
    majors_minors = sum(1 for p in board.piece_map().values()
                        if p.piece_type not in (chess.PAWN, chess.KING))
    if majors_minors <= 6:
        return "endgame"
    if ply_index < 20 and majors_minors >= 12:
        return "opening"
    return "middlegame"


# ---------------------------------------------------------------- main entry
def open_engine() -> chess.engine.SimpleEngine:
    path = config.stockfish_path()
    if not path:
        raise SystemExit("Stockfish not found. Run `python3 coach.py setup` or set STOCKFISH_PATH.")
    eng = chess.engine.SimpleEngine.popen_uci(path)
    eng.configure({"Threads": config.ENGINE_THREADS, "Hash": config.ENGINE_HASH_MB})
    return eng


def _lines(board: chess.Board, infos: list[dict], pov: chess.Color) -> list[Line]:
    out = []
    for info in infos:
        pv = info.get("pv") or []
        if not pv or "score" not in info:
            continue
        pv = pv[:PV_PLIES]
        score = info["score"].pov(pov)
        b = board.copy(stack=False)
        san = []
        for mv in pv:
            if mv not in b.legal_moves:  # never trust a line we cannot replay
                break
            san.append(b.san(mv))
            b.push(mv)
        out.append(Line(san=san, uci=[m.uci() for m in pv[:len(san)]],
                        cp=None if score.is_mate() else score.score(),
                        mate=score.mate() if score.is_mate() else None,
                        win=round(win_pct(score), 1)))
    return out


def analyse_position(engine, board: chess.Board, depth: int | None = None,
                     multipv: int | None = None) -> list[dict]:
    if board.is_game_over():
        return []
    infos = engine.analyse(board, chess.engine.Limit(depth=depth or config.ENGINE_DEPTH),
                           multipv=multipv or config.ENGINE_MULTIPV)
    return infos if isinstance(infos, list) else [infos]


def _terminal_score(board: chess.Board) -> chess.engine.PovScore:
    """Score for a finished position (side to move POV)."""
    if board.is_checkmate():
        return chess.engine.PovScore(chess.engine.Mate(0), board.turn)
    return chess.engine.PovScore(chess.engine.Cp(0), board.turn)


def analyse_game(pgn_text: str, my_color: str, division: dict | None = None,
                 game_id: str = "", progress=None, engine=None) -> GameAnalysis:
    game = chess.pgn.read_game(io.StringIO(pgn_text))
    if game is None:
        raise ValueError("Could not parse PGN")
    me = chess.WHITE if my_color == "white" else chess.BLACK

    tc = game.headers.get("TimeControl", "-")
    initial = increment = None
    if "+" in tc:
        a, b = tc.split("+", 1)
        initial, increment = int(a), int(b)

    # Collect positions, moves, clocks
    boards = [game.board()]
    moves, clocks = [], []
    node = game
    while node.variations:
        node = node.variation(0)
        moves.append(node.move)
        clocks.append(node.clock())
        b = boards[-1].copy()
        b.push(node.move)
        boards.append(b)

    own_engine = engine is None
    engine = engine or open_engine()
    try:
        infos = []
        for i, b in enumerate(boards):
            if progress:
                progress(i, len(boards))
            infos.append(analyse_position(engine, b))
    finally:
        if own_engine:
            engine.quit()

    def best_score(i: int) -> chess.engine.PovScore:
        return infos[i][0]["score"] if infos[i] else _terminal_score(boards[i])

    white_wins = [round(win_pct(best_score(i), chess.WHITE), 1) for i in range(len(boards))]

    result: list[MoveAnalysis] = []
    last_clock = {chess.WHITE: initial, chess.BLACK: initial}
    for k, mv in enumerate(moves):
        before, after = boards[k], boards[k + 1]
        mover = before.turn
        best_lines = _lines(before, infos[k], mover)
        sb, sa = best_score(k).pov(mover), best_score(k + 1).pov(mover)
        win_b, win_a = win_pct(sb), win_pct(sa)
        drop = win_b - win_a
        # If the move played is one of the engine's top lines, compare within the
        # same search: removes depth noise that would otherwise flag good moves.
        is_best = bool(best_lines) and best_lines[0].uci[:1] == [mv.uci()]
        for ln in best_lines:
            if ln.uci[:1] == [mv.uci()]:
                drop = min(drop, best_lines[0].win - ln.win)
                break
        drop = max(0.0, round(drop, 1))
        reply_lines = _lines(after, infos[k + 1][:1], mover) if infos[k + 1] else []

        clk = clocks[k]
        clk_before = last_clock[mover]
        spent = None
        if clk is not None and clk_before is not None:
            spent = max(0.0, round(clk_before - clk + (increment or 0), 1))
        if clk is not None:
            last_clock[mover] = clk

        m = MoveAnalysis(
            ply=k + 1, move_no=k // 2 + 1, color="white" if mover == chess.WHITE else "black",
            is_mine=(mover == me), san=before.san(mv), uci=mv.uci(),
            fen_before=before.fen(), fen_after=after.fen(),
            phase=phase_of(k, before, division),
            win_before=round(win_b, 1), win_after=round(win_a, 1), win_drop=drop,
            eval_before=_fmt(sb), eval_after=_fmt(sa),
            best=best_lines, reply=reply_lines[0] if reply_lines else None,
            accuracy=round(move_accuracy(drop), 1),
            clock_after=clk, clock_before=clk_before, time_spent=spent, is_best=is_best,
        )
        if drop >= config.BLUNDER:
            m.classification = "blunder"
        elif drop >= config.MISTAKE:
            m.classification = "mistake"
        elif drop >= config.INACCURACY:
            m.classification = "inaccuracy"

        _tag_motifs(m, before, after, infos[k], infos[k + 1], mover, initial, result)
        result.append(m)

    drops = [m.win_drop for m in result]
    movers = [m.color == "white" for m in result]
    acc_me = game_accuracy(white_wins, drops, movers, me)
    acc_opp = game_accuracy(white_wins, drops, movers, not me)

    mine_bad = [m for m in result if m.is_mine and m.win_drop >= config.INACCURACY]
    critical = max(mine_bad, key=lambda m: m.win_drop) if mine_bad else None
    if critical:
        critical.is_critical = True

    return GameAnalysis(game_id=game_id, my_color=my_color, moves=result,
                        white_wins=white_wins, accuracy_me=acc_me, accuracy_opp=acc_opp,
                        critical_ply=critical.ply if critical else None,
                        initial_seconds=initial, increment=increment)


def _tag_motifs(m: MoveAnalysis, before: chess.Board, after: chess.Board,
                info_before: list[dict], info_after: list[dict], mover: chess.Color,
                initial: int | None, previous: list[MoveAnalysis]) -> None:
    """Cheap, verifiable tactical tags used for trends and puzzle recommendations."""
    tags = m.motifs
    best_pv = info_before[0].get("pv", []) if info_before else []
    best_score = info_before[0]["score"].pov(mover) if info_before else None
    reply_pv = info_after[0].get("pv", []) if info_after else []
    after_score = info_after[0]["score"].pov(mover) if info_after else None

    # Time pressure
    if m.clock_before is not None:
        limit = max(config.LOW_CLOCK_SECONDS, (initial or 0) * config.LOW_CLOCK_FRACTION)
        if m.clock_before <= limit:
            tags.append("time_pressure")

    # Missed win / missed mate
    if best_score is not None and not after.is_checkmate():
        best_win = win_pct(best_score)
        if best_score.is_mate() and 0 < best_score.mate() <= 5 and not (
                after_score is not None and after_score.is_mate() and after_score.mate() > 0):
            tags.append("missed_mate")
            m.missed_win = True
        elif best_win >= 75 and m.win_after < 60:
            m.missed_win = True
            tags.append("missed_win")

    # Missed opportunity: the opponent just erred badly and we gave it back
    if previous:
        prev = previous[-1]
        if prev.win_drop >= config.MISTAKE and m.win_drop >= config.INACCURACY:
            m.missed_opportunity = True
            tags.append("missed_punish")

    if m.win_drop < config.INACCURACY:
        return

    # Allowed mate
    if after_score is not None and after_score.is_mate() and after_score.mate() < 0:
        tags.append("allowed_mate")
        b = after.copy(stack=False)
        for mv in reply_pv:
            if mv not in b.legal_moves:
                break
            b.push(mv)
        if b.is_checkmate():
            ksq = b.king(mover)
            back = 0 if mover == chess.WHITE else 7
            if ksq is not None and chess.square_rank(ksq) == back:
                last = b.peek()
                if b.piece_at(last.to_square).piece_type in (chess.ROOK, chess.QUEEN) and \
                        chess.square_rank(last.to_square) == back:
                    tags.append("back_rank")

    # What does the opponent's best reply do?
    if reply_pv and reply_pv[0] in after.legal_moves:
        r = reply_pv[0]
        victim = after.piece_at(r.to_square)
        if victim and victim.color == mover and victim.piece_type != chess.PAWN:
            attacker = after.piece_at(r.from_square)
            defended = after.is_attacked_by(mover, r.to_square)
            if not defended or VALUES[attacker.piece_type] < VALUES[victim.piece_type]:
                tags.append("hanging_piece")
        if _is_fork(after, r):
            tags.append("allowed_fork")
        b = after.copy(stack=False)
        b.push(r)
        pinned_before = {sq for sq in chess.SQUARES
                         if after.piece_at(sq) and after.piece_at(sq).color == mover
                         and after.is_pinned(mover, sq)}
        for sq, p in b.piece_map().items():
            if p.color == mover and p.piece_type in (chess.QUEEN, chess.ROOK, chess.KNIGHT, chess.BISHOP) \
                    and b.is_pinned(mover, sq) and sq not in pinned_before:
                tags.append("allowed_pin")
                break
        if _pv_material_swing(after, reply_pv, mover) <= -2 and not (
                {"hanging_piece", "allowed_fork", "allowed_pin", "allowed_mate"} & set(tags)):
            tags.append("allowed_tactic")

    # What did we miss?
    if best_pv and best_pv[0] in before.legal_moves:
        bm = best_pv[0]
        if best_pv[0].uci() != m.uci:
            if _is_fork(before, bm):
                tags.append("missed_fork")
            gain_best = _pv_material_swing(before, best_pv, mover)
            if gain_best >= 2:
                target = before.piece_at(bm.to_square)
                if before.is_capture(bm) and target and \
                        not before.is_attacked_by(not mover, bm.to_square):
                    tags.append("missed_free_material")
                else:
                    tags.append("missed_tactic")
    if m.phase == "opening" and not tags:
        tags.append("opening_inaccuracy")
    if not [t for t in tags if t != "time_pressure"]:
        tags.append("positional")


def check_line(fen: str, moves: list[str], depth: int = 20, multipv: int = 3) -> dict:
    """Fresh Stockfish check of a position, optionally after a sequence of SAN/UCI moves.
    Raises ValueError on an illegal move, so nothing unverified gets reported."""
    board = chess.Board(fen)
    played = []
    for tok in moves:
        try:
            mv = board.parse_san(tok)
        except ValueError:
            try:
                mv = chess.Move.from_uci(tok)
            except ValueError:
                raise ValueError(f"'{tok}' is not a move in {board.fen()}")
            if mv not in board.legal_moves:
                raise ValueError(f"'{tok}' is illegal in {board.fen()}")
        played.append(board.san(mv))
        board.push(mv)
    eng = open_engine()
    try:
        infos = analyse_position(eng, board, depth=depth, multipv=multipv)
    finally:
        eng.quit()
    pov = board.turn
    lines = _lines(board, infos, pov)
    return {"fen": board.fen(), "played": played,
            "side_to_move": "white" if pov else "black",
            "game_over": board.is_game_over(), "result": board.result() if board.is_game_over() else None,
            "lines": [asdict(l) for l in lines]}
