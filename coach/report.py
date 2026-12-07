"""HTML reports: per-game review (boards + eval graph) and the weekly summary."""
from __future__ import annotations

import datetime as dt
import html
import json
from pathlib import Path

import chess
import chess.svg

try:  # python-chess >= 1.11 moved Arrow to chess.pgn
    from chess.pgn import Arrow
except ImportError:  # pragma: no cover
    from chess.svg import Arrow  # type: ignore

from . import config, gamerating
from .coaching import MOTIF_TEXT, PUZZLE_THEMES

E = html.escape

CSS = """
.viz-root{color-scheme:light;--surface-1:#ffffff;--surface-2:#f6f6f4;--text-primary:#191919;
 --text-secondary:#666666;--grid:#e4e4e4;--series-1:#257de0;--series-1-fill:rgba(37,125,224,.12);
 --good:#0aac23;--warning:#fbb315;--serious:#f18a59;--critical:#dc3c3d;--border:#e2e2e2}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])) .viz-root{color-scheme:dark;
 --surface-1:#191919;--surface-2:#222222;--text-primary:#efefef;--text-secondary:#9c9c9c;--grid:#333333;
 --series-1:#338ced;--series-1-fill:rgba(51,140,237,.18);--border:#333}}
:root[data-theme="dark"] .viz-root{color-scheme:dark;--surface-1:#191919;--surface-2:#222222;
 --text-primary:#efefef;--text-secondary:#9c9c9c;--grid:#333333;--series-1:#338ced;
 --series-1-fill:rgba(51,140,237,.18);--border:#333}
*{box-sizing:border-box}
body{margin:0}
.viz-root{background:var(--surface-1);color:var(--text-primary);min-height:100vh;
 font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:980px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:1.6rem;margin:0 0 4px}h2{font-size:1.2rem;margin:36px 0 12px}
h3{font-size:1.05rem;margin:0 0 8px}
.muted{color:var(--text-secondary)} a{color:var(--series-1)}
.meta{display:flex;flex-wrap:wrap;gap:8px 20px;margin:8px 0 0;color:var(--text-secondary);font-size:.92rem}
.headline{font-size:1.15rem;margin:20px 0 0;padding:14px 16px;background:var(--surface-2);border-radius:8px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:20px}
.tile{background:var(--surface-2);border-radius:8px;padding:12px 14px}
.tile .v{font-size:1.6rem;font-weight:600}.tile .k{font-size:.85rem;color:var(--text-secondary)}
.lesson{display:grid;grid-template-columns:minmax(260px,340px) 1fr;gap:24px;margin:20px 0;
 padding:20px;border:1px solid var(--border);border-radius:10px}
@media (max-width:720px){.lesson{grid-template-columns:1fr}}
.lesson svg.board{width:100%;height:auto;border-radius:4px}
.lesson dt{font-weight:600;font-size:.88rem;color:var(--text-secondary);margin-top:10px}
.lesson dd{margin:2px 0 0}
.line{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.88rem;background:var(--surface-2);
 padding:8px 10px;border-radius:6px;margin-top:6px;overflow-wrap:anywhere}
.badge{display:inline-flex;align-items:center;gap:6px;font-size:.8rem;font-weight:600;padding:2px 8px;
 border-radius:999px;background:var(--surface-2);color:var(--text-primary)}
.dot{width:10px;height:10px;border-radius:50%;display:inline-block}
.d-inaccuracy{background:var(--warning)}.d-mistake{background:var(--serious)}.d-blunder{background:var(--critical)}
.chart{position:relative}.chart svg{width:100%;height:auto;display:block}
.legend{display:flex;gap:16px;font-size:.85rem;color:var(--text-secondary);margin:6px 0 0;flex-wrap:wrap}
.legend span{display:inline-flex;align-items:center;gap:6px}
.tip{position:absolute;pointer-events:none;background:var(--surface-1);border:1px solid var(--border);
 border-radius:6px;padding:6px 10px;font-size:.85rem;box-shadow:0 2px 8px rgba(0,0,0,.12);display:none;white-space:nowrap}
.tip strong{font-size:1rem}
table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--border)}
th{color:var(--text-secondary);font-weight:600}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
details summary{cursor:pointer;color:var(--text-secondary)}
ul.puzzles{padding-left:18px}
.note{font-size:.85rem;color:var(--text-secondary)}
"""

def _gr(moves, analysis) -> str:
    g = gamerating.game_rating(moves, analysis.get("accuracy_me"), analysis.get("accuracy_opp"))
    return f"{gamerating.rating_text(g)} (one game: &plusmn;{g['err']})" if g else "-"


CLASS_LABEL = {"inaccuracy": "Inaccuracy", "mistake": "Mistake", "blunder": "Blunder"}


def _page(title: str, body: str, script: str = "") -> str:
    return (f"<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>"
            f"<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>{E(title)}</title><style>{CSS}</style></head>"
            f"<body><div class='viz-root'><main>{body}</main></div>{script}</body></html>")


def _numbered(fen: str, san_moves: list[str]) -> str:
    """Render a SAN list with move numbers, after re-verifying legality."""
    b = chess.Board(fen)
    moves = []
    for s in san_moves:
        try:
            moves.append(b.parse_san(s))
            b.push(moves[-1])
        except ValueError:
            break
    return chess.Board(fen).variation_san(moves) if moves else ""


def _board_svg(m: dict, flipped: bool, show_reply: bool) -> str:
    b = chess.Board(m["fen_before"])
    played = chess.Move.from_uci(m["uci"])
    arrows = [Arrow(played.from_square, played.to_square, color="#dc3c3dcc")]
    best = m["best"][0]["uci"][0] if m["best"] and m["best"][0]["uci"] else None
    if best and best != m["uci"]:
        bm = chess.Move.from_uci(best)
        arrows.append(Arrow(bm.from_square, bm.to_square, color="#0aac23cc"))
    svg = chess.svg.board(b, orientation=chess.BLACK if flipped else chess.WHITE, arrows=arrows,
                          lastmove=None, size=340, coordinates=True)
    return svg.replace("<svg ", "<svg class='board' role='img' aria-label='Position before "
                       + E(m["san"]) + "' ", 1)


def eval_chart(white_wins: list[float], moves: list[dict], my_color: str) -> str:
    """Single-series line: the student's winning chances after every ply."""
    W, H, L, R, T, B = 900, 240, 40, 12, 12, 28
    n = len(white_wins) - 1
    mine = [w if my_color == "white" else round(100 - w, 1) for w in white_wins]
    xs = lambda i: L + (W - L - R) * (i / max(n, 1))
    ys = lambda v: T + (H - T - B) * (1 - v / 100)
    pts = " ".join(f"{xs(i):.1f},{ys(v):.1f}" for i, v in enumerate(mine))
    area = f"M{xs(0):.1f},{ys(50):.1f} L" + " L".join(
        f"{xs(i):.1f},{ys(v):.1f}" for i, v in enumerate(mine)) + f" L{xs(n):.1f},{ys(50):.1f} Z"
    DASH = ' stroke-dasharray="4 4"'
    grid = "".join(
        f"<line x1='{L}' x2='{W - R}' y1='{ys(v):.1f}' y2='{ys(v):.1f}' stroke='var(--grid)' "
        f"stroke-width='1'{DASH if v == 50 else ''}/>"
        f"<text x='{L - 6}' y='{ys(v) + 4:.1f}' text-anchor='end' font-size='11' "
        f"fill='var(--text-secondary)'>{v}%</text>" for v in (0, 25, 50, 75, 100))
    step = 10 if n <= 100 else 20
    xt = "".join(f"<text x='{xs(p):.1f}' y='{H - 8}' text-anchor='middle' font-size='11' "
                 f"fill='var(--text-secondary)'>{p // 2 + 1}</text>"
                 for p in range(0, n + 1, step))
    marks, labels, last_label_x = "", "", -1e9
    status = {"inaccuracy": "warning", "mistake": "serious", "blunder": "critical"}
    for m in moves:
        if m["is_mine"] and m["classification"]:
            x, y = xs(m["ply"]), ys(mine[m["ply"]])
            marks += (f"<circle cx='{x:.1f}' cy='{y:.1f}' r='5' fill='var(--{status[m['classification']]})' "
                      f"stroke='var(--surface-1)' stroke-width='2'/>")
            if x - last_label_x >= 24:  # skip labels that would collide; tooltip has them
                last_label_x = x
                labels += (f"<text x='{x:.1f}' y='{max(y - 9, T + 9):.1f}' text-anchor='middle' font-size='11' "
                           f"font-weight='600' fill='var(--text-primary)'>{m['move_no']}</text>")
    marks += labels
    data = [{"p": m["ply"], "l": f"{m['move_no']}{'.' if m['color'] == 'white' else '...'} {m['san']}",
             "w": mine[m["ply"]], "c": m["classification"] if m["is_mine"] else None} for m in moves]
    svg = (f"<svg viewBox='0 0 {W} {H}' role='img' aria-label='Your winning chances by move'>"
           f"{grid}{xt}<path d='{area}' fill='var(--series-1-fill)'/>"
           f"<polyline points='{pts}' fill='none' stroke='var(--series-1)' stroke-width='2' "
           f"stroke-linejoin='round'/>{marks}"
           f"<line id='xh' y1='{T}' y2='{H - B}' stroke='var(--text-secondary)' stroke-width='1' visibility='hidden'/>"
           f"<circle id='xd' r='4' fill='var(--series-1)' stroke='var(--surface-1)' stroke-width='2' visibility='hidden'/>"
           f"<rect id='hit' x='{L}' y='{T}' width='{W - L - R}' height='{H - T - B}' fill='transparent'/></svg>")
    js = f"""<script>(function(){{const D={json.dumps(data)},W={W},L={L},R={R},T={T},B={B},H={H},n={n};
const root=document.getElementById('evalchart'),svg=root.querySelector('svg'),tip=root.querySelector('.tip'),
xh=svg.getElementById('xh'),xd=svg.getElementById('xd'),hit=svg.getElementById('hit');
const X=i=>L+(W-L-R)*(i/Math.max(n,1)),Y=v=>T+(H-T-B)*(1-v/100);
function show(ev){{const r=svg.getBoundingClientRect(),sx=(ev.clientX-r.left)*W/r.width;
let i=Math.round((sx-L)/(W-L-R)*n);i=Math.max(1,Math.min(n,i));const d=D[i-1];if(!d)return;
xh.setAttribute('x1',X(i));xh.setAttribute('x2',X(i));xh.setAttribute('visibility','visible');
xd.setAttribute('cx',X(i));xd.setAttribute('cy',Y(d.w));xd.setAttribute('visibility','visible');
tip.replaceChildren();const s=document.createElement('strong');s.textContent=d.w.toFixed(0)+'%';
const sp=document.createElement('span');sp.textContent=' '+d.l+(d.c?' — '+d.c:'');tip.append(s,sp);
tip.style.display='block';const px=X(i)*r.width/W;tip.style.left=Math.min(px+12,r.width-tip.offsetWidth)+'px';
tip.style.top='8px';}}
function hide(){{tip.style.display='none';xh.setAttribute('visibility','hidden');xd.setAttribute('visibility','hidden');}}
hit.addEventListener('pointermove',show);hit.addEventListener('pointerleave',hide);}})();</script>"""
    legend = ("<div class='legend'><span><span class='dot d-inaccuracy'></span>Inaccuracy</span>"
              "<span><span class='dot d-mistake'></span>Mistake</span>"
              "<span><span class='dot d-blunder'></span>Blunder</span>"
              "<span>Labels are your move numbers · dashed line = equal</span></div>")
    return f"<div class='chart' id='evalchart'>{svg}<div class='tip'></div></div>{legend}", js


def _fmt_clock(s):
    if s is None:
        return "–"
    s = int(round(s))
    return f"{s // 60}:{s % 60:02d}"


def game_report(meta: dict, analysis: dict, opening: dict, coaching: dict, history: dict) -> Path:
    config.ensure_dirs()
    moves = analysis["moves"]
    by_ply = {m["ply"]: m for m in moves}
    flipped = meta["color"] == "black"
    side = "/black" if flipped else ""
    gurl = f"https://lichess.org/{meta['id']}{side}"
    when = dt.datetime.fromtimestamp(meta["played_at"] / 1000).strftime("%a %d %b %Y, %H:%M")
    mine = [m for m in moves if m["is_mine"]]
    cnt = {k: sum(1 for m in mine if m["classification"] == k) for k in CLASS_LABEL}

    head = (f"<h1>{E(meta['result'].capitalize())} as {E(meta['color'])} vs {E(meta['opponent'])} "
            f"({meta['opp_rating'] or '?'})</h1>"
            f"<div class='meta'><span>{E(when)}</span><span>{E(meta['speed'])} {E(meta['time_control'])}</span>"
            f"<span>{E(opening['name'])} ({E(opening['eco'])})</span><span>ended by {E(meta['status'])}</span>"
            f"<span><a href='{gurl}'>Open on Lichess</a></span></div>"
            f"<p class='headline'>{E(coaching.get('headline', ''))}</p>")
    tiles = "<div class='tiles'>" + "".join(
        f"<div class='tile'><div class='v'>{v}</div><div class='k'>{E(k)}</div></div>" for k, v in [
            ("Game rating (engine estimate)", _gr(moves, analysis)),
            ("Your accuracy", f"{analysis['accuracy_me']}%"),
            ("Opponent accuracy", f"{analysis['accuracy_opp']}%"),
            ("Inaccuracies / mistakes / blunders", f"{cnt['inaccuracy']} / {cnt['mistake']} / {cnt['blunder']}"),
            ("Your clock at the end", _fmt_clock(next((m['clock_after'] for m in reversed(mine)
                                                        if m['clock_after'] is not None), None))),
            ("Rating", f"{meta['my_rating']} ({meta['rating_diff']:+d})" if meta.get("rating_diff") is not None
             else str(meta["my_rating"])),
        ]) + "</div>"

    chart, js = eval_chart(analysis["white_wins"], moves, meta["color"])

    lessons_html = ""
    for i, les in enumerate(coaching.get("lessons", []), 1):
        ply = int(str(les.get("moment_id", "ply0")).replace("ply", "") or 0)
        m = by_ply.get(ply)
        if not m:
            continue
        cls = m["classification"]
        badge = (f"<span class='badge'><span class='dot d-{cls}'></span>{CLASS_LABEL[cls]}</span>"
                 if cls else "<span class='badge'>Missed chance</span>")
        move_label = f"{m['move_no']}{'.' if m['color'] == 'white' else '...'} {m['san']}"
        best_line = _numbered(m["fen_before"], m["best"][0]["san"]) if m["best"] else ""
        reply_line = _numbered(m["fen_after"], m["reply"]["san"]) if m.get("reply") else ""
        show = les.get("show_line", "best")
        lines = ""
        if best_line and m["uci"] != m["best"][0]["uci"][0]:
            lines += (f"<dt>Engine's line instead (green arrow) · {m['best'][0]['win']:.0f}% for you</dt>"
                      f"<dd class='line'>{E(best_line)}</dd>")
        if reply_line and (show == "reply" or not lines):
            lines += (f"<dt>What your move allowed · opponent's best reply</dt>"
                      f"<dd class='line'>{E(reply_line)}</dd>")
        alts = [l for l in m["best"][1:] if l["san"]]
        if alts:
            alt_txt = "; ".join(f"{_numbered(m['fen_before'], l['san'][:4])} ({l['win']:.0f}%)" for l in alts)
            lines += f"<dt>Other engine candidates</dt><dd class='line'>{E(alt_txt)}</dd>"
        clock = (f" · {_fmt_clock(m['clock_before'])} on the clock, spent {m['time_spent']:.0f}s"
                 if m.get("clock_before") is not None and m.get("time_spent") is not None else "")
        lessons_html += f"""
<section class='lesson'><div>{_board_svg(m, flipped, show == 'reply')}
<div class='note'>Red: your move. Green: engine's choice.
<a href='{gurl}#{m['ply']}'>Open at this move</a></div></div>
<div><h3>{i}. {E(les.get('title', ''))}</h3>
<div>{badge} <span class='muted'>{E(move_label)} · {m['phase']} · win {m['win_before']:.0f}% → {m['win_after']:.0f}%{clock}</span></div>
<dl><dt>What happened</dt><dd>{E(les.get('what_happened', ''))}</dd>
<dt>What the position needed</dt><dd>{E(les.get('what_the_position_needed', ''))}</dd>
<dt>Thinking habit</dt><dd>{E(les.get('thinking_habit', ''))}</dd>{lines}</dl></div></section>"""

    themes = coaching.get("puzzle_themes") or []
    puzzles = "".join(f"<li><a href='https://lichess.org/training/{t}'>{E(PUZZLE_THEMES[t])}</a></li>"
                      for t in themes if t in PUZZLE_THEMES)

    book = " ".join(opening.get("book_moves") or [])
    open_html = (f"<p>{E(coaching.get('opening', ''))}</p>"
                 f"<p class='note'>Book moves: {E(_numbered(chess.STARTING_FEN, opening.get('book_moves') or []) or '—')}"
                 f"{' · you left book at ply ' + str(opening['my_exit_ply']) if opening.get('my_exit_ply') else ''}"
                 f" · source: {E(opening['source'])}</p>") if book or coaching.get("opening") else ""

    phase_rows = ""
    for ph in ("opening", "middlegame", "endgame"):
        pm = [m for m in mine if m["phase"] == ph]
        if not pm:
            continue
        spent = sum(m["time_spent"] or 0 for m in pm)
        errs = sum(1 for m in pm if m["classification"])
        phase_rows += (f"<tr><td>{ph}</td><td class='num'>{len(pm)}</td><td class='num'>{spent:.0f}s</td>"
                       f"<td class='num'>{spent / len(pm):.1f}s</td><td class='num'>{errs}</td></tr>")
    time_html = (f"<p>{E(coaching.get('time', ''))}</p><table><tr><th>Phase</th><th class='num'>Your moves</th>"
                 f"<th class='num'>Time used</th><th class='num'>Per move</th><th class='num'>Errors</th></tr>"
                 f"{phase_rows}</table>")

    rows = "".join(
        f"<tr><td>{m['move_no']}{'.' if m['color'] == 'white' else '...'}</td><td>{E(m['san'])}</td>"
        f"<td>{E(m['best'][0]['san'][0]) if m['best'] and m['best'][0]['san'] else ''}</td>"
        f"<td class='num'>{m['win_before']:.0f}% → {m['win_after']:.0f}%</td>"
        f"<td>{CLASS_LABEL.get(m['classification'], '')}</td>"
        f"<td>{E(', '.join(MOTIF_TEXT.get(t, t) for t in m['motifs']))}</td>"
        f"<td class='num'>{_fmt_clock(m['clock_after'])}</td></tr>" for m in mine)
    table = (f"<details><summary>All your moves (table view)</summary><table><tr><th>#</th><th>Move</th>"
             f"<th>Engine</th><th class='num'>Win%</th><th>Class</th><th>Motifs</th><th class='num'>Clock</th></tr>"
             f"{rows}</table></details>")

    src = coaching.get("_source", "")
    foot = (f"<p class='note'>Engine: Stockfish depth {config.ENGINE_DEPTH}, MultiPV {config.ENGINE_MULTIPV}. "
            f"Every move sequence above comes from Stockfish and was replayed with python-chess. "
            f"Coaching: {'Claude (validated against engine lines)' if src == 'claude' else 'engine-only fallback'}"
            f"{' — some unverifiable sentences were removed' if coaching.get('_sanitised') else ''}.</p>")

    body = (head + tiles + "<h2>Your winning chances</h2>" + chart
            + "<h2>The lessons</h2>" + lessons_html
            + ("<h2>Opening</h2>" + open_html if open_html else "")
            + "<h2>Time use</h2>" + time_html
            + (f"<h2>Patterns across your games</h2><p>{E(coaching['recurring'])}</p>"
               if coaching.get("recurring") else "")
            + f"<h2>Next game</h2><p><strong>{E(coaching.get('next_game_focus', ''))}</strong></p>"
            + (f"<h2>Train it</h2><ul class='puzzles'>{puzzles}</ul>" if puzzles else "")
            + "<h2>Details</h2>" + table + foot)
    date = dt.datetime.fromtimestamp(meta["played_at"] / 1000).strftime("%Y-%m-%d")
    path = config.REPORTS_DIR / f"{date}_{meta['id']}.html"
    path.write_text(_page(f"Game review · {meta['id']}", body, js), encoding="utf-8")
    return path


def _link(path) -> str:
    return f'<a href="{Path(path).as_uri()}">report</a>' if path else ""


def weekly_report(week_start: str, stats: dict, plan: dict, games: list[dict]) -> Path:
    config.ensure_dirs()
    tiles = "<div class='tiles'>" + "".join(
        f"<div class='tile'><div class='v'>{E(str(v))}</div><div class='k'>{E(k)}</div></div>" for k, v in [
            ("Games", stats.get("games", 0)),
            ("Score", f"{stats.get('score_pct', '–')}%"),
            ("Avg accuracy", f"{stats.get('avg_accuracy', '–')}%"),
            ("Blunders / game", stats.get("errors_per_game", {}).get("blunders", "–")),
            ("Blunders in time trouble",
             f"{stats.get('time_pressure', {}).get('share_of_blunders_in_time_trouble_pct', 0)}%"),
        ]) + "</div>"
    pri = "".join(
        f"<section class='lesson' style='grid-template-columns:1fr'><div><h3>{i}. {E(p.get('title', ''))}</h3>"
        f"<p>{E(p.get('why', ''))}</p><p><strong>Drill:</strong> {E(p.get('drill', ''))}</p></div></section>"
        for i, p in enumerate(plan.get("priorities", []), 1))
    days = "".join(f"<tr><td>{E(d.get('day', ''))}</td><td>{E(d.get('task', ''))}</td></tr>"
                   for d in plan.get("schedule", []))
    themes = "".join(f"<li><a href='https://lichess.org/training/{t}'>{E(PUZZLE_THEMES[t])}</a></li>"
                     for t in plan.get("puzzle_themes", []) if t in PUZZLE_THEMES)
    motifs = "".join(f"<tr><td>{E(MOTIF_TEXT.get(k, k))}</td><td class='num'>{v}</td></tr>"
                     for k, v in stats.get("recurring_motifs", []))
    ops = "".join(f"<tr><td>{E(o['opening'])}</td><td>{o['color']}</td><td class='num'>{o['games']}</td>"
                  f"<td class='num'>{o['score_pct']}%</td><td class='num'>{o['avg_accuracy']}%</td></tr>"
                  for o in stats.get("openings", []))
    glist = "".join(
        f"<tr><td>{dt.datetime.fromtimestamp(g['played_at'] / 1000):%a %d %b}</td><td>{E(g['result'])}</td>"
        f"<td>{E(g['color'])}</td><td>{E(g['opening'] or '')}</td><td class='num'>{g['accuracy']}%</td>"
        f"<td>{_link(g.get('report_path'))}</td></tr>"
        for g in games)
    body = (f"<h1>Weekly review · week of {E(week_start)}</h1>"
            f"<p class='headline'>{E(plan.get('summary', ''))}</p>{tiles}"
            f"<h2>This week's training plan</h2>{pri}"
            + (f"<table><tr><th>Day</th><th>Task</th></tr>{days}</table>" if days else "")
            + (f"<h2>Puzzle themes for your weaknesses</h2><ul class='puzzles'>{themes}</ul>" if themes else "")
            + (f"<h2>Opening to study</h2><p>{E(plan.get('opening_advice', ''))}</p>" if plan.get("opening_advice") else "")
            + f"<h2>Recurring error types</h2><table><tr><th>Motif</th><th class='num'>Count</th></tr>{motifs}</table>"
            f"<h2>Openings</h2><table><tr><th>Opening</th><th>Colour</th><th class='num'>Games</th>"
            f"<th class='num'>Score</th><th class='num'>Accuracy</th></tr>{ops}</table>"
            f"<h2>Games</h2><table><tr><th>Date</th><th>Result</th><th>Colour</th><th>Opening</th>"
            f"<th class='num'>Accuracy</th><th></th></tr>{glist}</table>"
            f"<p class='note'>Plan source: {E(plan.get('_source', ''))}</p>")
    path = config.REPORTS_DIR / f"weekly_{week_start}.html"
    path.write_text(_page(f"Weekly review · {week_start}", body), encoding="utf-8")
    return path
