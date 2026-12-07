// Game analysis: a port of coach/engine.py so the phone and the computer agree.
// Win% (Lichess formula) per position; moves classified by the drop in the mover's
// winning chances: inaccuracy >= 10, mistake >= 20, blunder >= 30.
import { Chess } from '../lib/chess.js';

export const INACCURACY = 10, MISTAKE = 20, BLUNDER = 30;
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// centipawns clamped like Lichess's ACPL (mate counts as +/-1000)
export const cpOf = (score) => (score.mate !== null && score.mate !== undefined ? (score.mate > 0 ? 1000 : -1000) : Math.max(-1000, Math.min(1000, score.cp)));
// Winning chances from an engine score. k sets how quickly an advantage turns into a win:
// LICHESS_K is the Lichess formula (used for accuracy and the game rating); a smaller k is
// "at your level": the chances a player of a given rating actually scores from that eval.
export const LICHESS_K = 0.00368208;
let viewK = LICHESS_K; // what the screens show (set per review)
export const setViewK = (k) => { viewK = k || LICHESS_K; };
export const getViewK = () => viewK;
export function winPct(score, k = viewK) { // score: {cp, mate} from the POV we care about
  let cp;
  if (score.mate !== null && score.mate !== undefined) cp = score.mate > 0 ? 1000 : -1000;
  else cp = Math.max(-1000, Math.min(1000, score.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-k * cp)) - 1);
}
const neg = (s) => ({ cp: s.cp === null ? null : -s.cp, mate: s.mate === null ? null : (s.mate === 0 ? 0.0001 : -s.mate) });
// mate 0 = side to move is mated; from the other side that is a delivered mate (+)

export function moveAccuracy(drop) {
  if (drop <= 0) return 100;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * drop) - 3.166924740191411;
  return Math.max(0, Math.min(100, raw + 1));
}

function pstdev(xs) {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
}

export function gameAccuracy(whiteWins, drops, moverIsWhite, white) {
  const n = drops.length;
  if (!n) return null;
  const w = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const windows = [];
  for (let i = 0; i < Math.max(0, Math.min(w, whiteWins.length) - 2); i++) windows.push(whiteWins.slice(0, w));
  for (let i = 0; i + w <= whiteWins.length; i++) windows.push(whiteWins.slice(i, i + w));
  const weights = windows.map((x) => Math.max(0.5, Math.min(12, pstdev(x))));
  const accs = [], ws = [];
  for (let i = 0; i < n; i++) {
    if (moverIsWhite[i] !== white) continue;
    accs.push(moveAccuracy(drops[i]));
    ws.push(weights[i] ?? 1);
  }
  if (!accs.length) return null;
  const weighted = accs.reduce((a, x, i) => a + x * ws[i], 0) / ws.reduce((a, b) => a + b, 0);
  const harmonic = accs.length / accs.reduce((a, x) => a + 1 / Math.max(x, 0.01), 0);
  return Math.round(((weighted + harmonic) / 2) * 10) / 10;
}

// ---------------------------------------------------------------- board helpers
export function sanLine(fen, uciMoves, max = 10) {
  const b = new Chess(fen), out = [];
  for (const u of uciMoves.slice(0, max)) {
    try { out.push(b.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); }
    catch { break; } // never show a move we cannot replay
  }
  return out;
}

export function numbered(fen, sans) {
  const parts = fen.split(' ');
  let no = +parts[5], white = parts[1] === 'w';
  const out = [];
  sans.forEach((s, i) => {
    if (white) out.push(no + '.' + s);
    else out.push(i === 0 ? no + '...' + s : s);
    if (!white) no++;
    white = !white;
  });
  return out.join(' ');
}

function balance(b, me) {
  let s = 0;
  for (const row of b.board()) for (const p of row) if (p) s += (p.color === me ? 1 : -1) * VAL[p.type];
  return s;
}

function pvSwing(fen, pv, me, plies = 6) {
  const b = new Chess(fen), start = balance(b, me);
  for (let i = 0; i < pv.length; i++) {
    const u = pv[i];
    const mv = { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] };
    const isCap = !!b.get(mv.to);
    if (i >= plies && !(i < plies + 3 && isCap)) break;
    try { b.move(mv); } catch { break; }
  }
  return balance(b, me) - start;
}

function forkTargets(b, sq) {
  const piece = b.get(sq);
  if (!piece) return [];
  const out = [];
  for (const row of b.board()) for (const t of row) {
    if (!t || t.color === piece.color) continue;
    if (!b.attackers(t.square, piece.color).includes(sq)) continue;
    if (t.type === 'k') out.push(t.square);
    else if (VAL[t.type] >= 3 && (VAL[t.type] > VAL[piece.type] || !b.isAttacked(t.square, t.color))) out.push(t.square);
  }
  return out;
}

function isFork(fen, uci) {
  const b = new Chess(fen);
  try { b.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return false; }
  return forkTargets(b, uci.slice(2, 4)).length >= 2;
}

function majorsMinors(b) {
  let n = 0;
  for (const row of b.board()) for (const p of row) if (p && p.type !== 'p' && p.type !== 'k') n++;
  return n;
}

function phaseOf(i, b, division) {
  if (division && (division.middle || division.end)) {
    if (division.end && i >= division.end) return 'endgame';
    if (division.middle && i >= division.middle) return 'middlegame';
    return division.middle ? 'opening' : (i < 20 ? 'opening' : 'middlegame');
  }
  const mm = majorsMinors(b);
  if (mm <= 6) return 'endgame';
  if (i < 20 && mm >= 12) return 'opening';
  return 'middlegame';
}

// ---------------------------------------------------------------- main
// game: Lichess game JSON. engine: Engine. onProgress(done, total, partial)
export async function analyseGame(game, me, engine, { nodes = 150000, deepNodes = 1000000, onProgress } = {}) {
  const b = new Chess();
  const fens = [b.fen()], sans = [], ucis = [];
  for (const san of (game.moves || '').split(' ').filter(Boolean)) {
    const m = b.move(san);
    sans.push(m.san); ucis.push(m.from + m.to + (m.promotion || ''));
    fens.push(b.fen());
  }
  const terminal = fens.map((f) => { const x = new Chess(f); return x.isCheckmate() ? 'mate' : x.isGameOver() ? 'draw' : null; });
  const infos = new Array(fens.length).fill(null);
  const search = async (i, n) => {
    if (terminal[i]) return [];
    return engine.analyse(fens[i], { multipv: 3, nodes: n });
  };
  const best = (i) => terminal[i] === 'mate' ? { cp: null, mate: 0 } : terminal[i] === 'draw' ? { cp: 0, mate: null }
    : (infos[i][0] || { cp: 0, mate: null });

  const total = fens.length;
  for (let i = 0; i < fens.length; i++) {
    infos[i] = await search(i, nodes);
    onProgress && onProgress(i + 1, total, () => build());
  }

  function build() {
    const initial = game.clock ? game.clock.initial : null, inc = game.clock ? game.clock.increment : 0;
    const clocks = game.clocks || [];
    const whiteWins = fens.map((f, i) => {
      if (!infos[i] && !terminal[i]) return null;
      const s = best(i); const stmWhite = f.split(' ')[1] === 'w';
      return Math.round(winPct(stmWhite ? s : neg(s), LICHESS_K) * 10) / 10;
    });
    const moves = [];
    const last = { w: initial, b: initial };
    for (let k = 0; k < sans.length; k++) {
      if (!(infos[k] || terminal[k]) || !(infos[k + 1] || terminal[k + 1])) break;
      const mover = fens[k].split(' ')[1];
      const clk = clocks[k] !== undefined ? clocks[k] / 100 : null;
      const clkBefore = last[mover];
      const spent = clk !== null && clkBefore !== null ? Math.max(0, Math.round((clkBefore - clk + inc) * 10) / 10) : null;
      if (clk !== null) last[mover] = clk;
      const m = judge({ fenBefore: fens[k], uci: ucis[k], infosBefore: infos[k] || [], infosAfter: infos[k + 1] || [],
        phase: phaseOf(k, new Chess(fens[k]), game.division), clockBefore: clkBefore, clockAfter: clk, spent,
        initial, prev: moves[moves.length - 1], ply: k + 1, isMine: mover === me[0] });
      moves.push(m);
    }
    const drops = moves.map((m) => m.drop), isW = moves.map((m) => m.color === 'white');
    const ww = whiteWins.slice(0, moves.length + 1);
    const acc = gameAccuracy(ww, drops, isW, me === 'white');
    const accOpp = gameAccuracy(ww, drops, isW, me !== 'white');
    const bad = moves.filter((m) => m.isMine && m.drop >= INACCURACY);
    const crit = bad.reduce((a, m) => (!a || m.drop > a.drop ? m : a), null);
    if (crit) crit.critical = true;
    return { moves, whiteWins: ww, accuracy: acc, accuracyOpp: accOpp, criticalPly: crit ? crit.ply : null,
             complete: moves.length === sans.length, initial, increment: inc };
  }

  // Deep pass: re-search the positions around your biggest errors
  let res = build();
  const targets = res.moves.filter((m) => m.isMine && (m.cls || m.missedWin)).sort((a, b) => b.drop - a.drop).slice(0, 6);
  const idx = [...new Set(targets.flatMap((m) => [m.ply - 1, m.ply]))].sort((a, b) => a - b);
  for (let j = 0; j < idx.length; j++) {
    infos[idx[j]] = await search(idx[j], deepNodes);
    onProgress && onProgress(total, total, null, { deep: j + 1, of: idx.length });
  }
  res = build();
  res.depthNote = `Stockfish 19 lite · ${Math.round(nodes / 1000)}k nodes per move, ${Math.round(deepNodes / 1000)}k on key moments`;
  return res;
}

// Judge one move from engine output for the position before it (MultiPV) and after it.
// Used for every game move and for every move you try on the board.
export function judge({ fenBefore, uci, infosBefore, infosAfter, phase, clockBefore = null, clockAfter = null,
                        spent = null, initial = null, prev = null, ply = null, isMine = true, k = LICHESS_K }) {
  const b = new Chess(fenBefore);
  const mv = b.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const fenAfter = b.fen();
  const terminalAfter = b.isCheckmate() ? 'mate' : b.isGameOver() ? 'draw' : null;
  const mover = fenBefore.split(' ')[1];
  const lines = (infosBefore || []).map((l) => ({ uci: l.pv.slice(0, 10), san: sanLine(fenBefore, l.pv), cp: l.cp, mate: l.mate,
    win: Math.round(winPct(l, k) * 10) / 10 })).filter((l) => l.san.length);
  const sb = (infosBefore && infosBefore[0]) || { cp: 0, mate: null };
  const sa = terminalAfter === 'mate' ? { cp: null, mate: 0.0001 } : terminalAfter === 'draw' ? { cp: 0, mate: null }
    : neg((infosAfter && infosAfter[0]) || { cp: 0, mate: null });
  const winB = winPct(sb, k), winA = winPct(sa, k);
  let drop = winB - winA;
  const isBest = !!lines[0] && lines[0].uci[0] === uci;
  const inTop = lines.find((l) => l.uci[0] === uci);
  if (inTop) drop = Math.min(drop, lines[0].win - inTop.win);
  drop = Math.max(0, Math.round(drop * 10) / 10);
  let cpLoss = cpOf(sb) - cpOf(sa);
  if (inTop) cpLoss = Math.min(cpLoss, cpOf(infosBefore[0]) - cpOf(infosBefore.find((l) => l.pv[0] === uci) || infosBefore[0]));
  cpLoss = Math.max(0, Math.round(cpLoss));
  const replyInfo = terminalAfter ? null : (infosAfter || [])[0];
  const no = +fenBefore.split(' ')[5];
  const m = {
    ply, moveNo: no, color: mover === 'w' ? 'white' : 'black', isMine, san: mv.san, uci, fenBefore, fenAfter,
    phase: phase || phaseOf(ply || 30, new Chess(fenBefore), null),
    winBefore: Math.round(winB * 10) / 10, winAfter: Math.round(winA * 10) / 10, drop,
    best: lines, reply: replyInfo ? { uci: replyInfo.pv.slice(0, 10), san: sanLine(fenAfter, replyInfo.pv),
      cp: replyInfo.cp, mate: replyInfo.mate } : null,
    cls: drop >= BLUNDER ? 'blunder' : drop >= MISTAKE ? 'mistake' : drop >= INACCURACY ? 'inaccuracy' : null,
    accuracy: Math.round(moveAccuracy(drop) * 10) / 10, cpLoss, clockBefore, clockAfter, spent,
    motifs: [], missedWin: false, missedChance: false, isBest, critical: false, deliveredMate: terminalAfter === 'mate',
  };
  tagMotifs(m, sb, replyInfo, initial, prev, terminalAfter === 'mate', k);
  return m;
}

export function phaseFor(fen, plyIndex) { return phaseOf(plyIndex, new Chess(fen), null); }

function tagMotifs(m, bestScore, replyInfo, initial, prev, deliveredMate, k = LICHESS_K) {
  const t = m.motifs;
  const meC = m.color[0];
  if (m.clockBefore !== null && m.clockBefore !== undefined && m.clockBefore <= Math.max(20, (initial || 0) * 0.1)) t.push('time_pressure');
  if (!deliveredMate) {
    const bestWin = winPct(bestScore, k);
    const afterMate = replyInfo && replyInfo.mate !== null && replyInfo.mate < 0; // reply side is getting mated
    if (bestScore.mate !== null && bestScore.mate > 0 && bestScore.mate <= 5 && !afterMate) { t.push('missed_mate'); m.missedWin = true; }
    else if (bestWin >= 75 && m.winAfter < 60) { t.push('missed_win'); m.missedWin = true; }
  }
  if (prev && prev.drop >= MISTAKE && m.drop >= INACCURACY) { m.missedChance = true; t.push('missed_punish'); }
  if (m.drop < INACCURACY) return;

  const reply = replyInfo ? replyInfo.pv : [];
  if (replyInfo && replyInfo.mate !== null && replyInfo.mate > 0) {
    t.push('allowed_mate');
    const b = new Chess(m.fenAfter);
    for (const u of reply) { try { b.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; } }
    if (b.isCheckmate()) {
      const hist = b.history({ verbose: true }); const last = hist[hist.length - 1];
      const back = meC === 'w' ? '1' : '8';
      const ksq = b.board().flat().find((p) => p && p.type === 'k' && p.color === meC);
      if (ksq && ksq.square[1] === back && last && 'rq'.includes(last.piece) && last.to[1] === back) t.push('back_rank');
    }
  }
  if (reply.length) {
    const a = new Chess(m.fenAfter);
    const r = reply[0], to = r.slice(2, 4);
    const victim = a.get(to), attacker = a.get(r.slice(0, 2));
    if (victim && victim.color === meC && victim.type !== 'p' && attacker) {
      const defended = a.isAttacked(to, meC);
      if (!defended || VAL[attacker.type] < VAL[victim.type]) t.push('hanging_piece');
    }
    if (isFork(m.fenAfter, r)) t.push('allowed_fork');
    if (pvSwing(m.fenAfter, reply, meC) <= -2 && !t.some((x) => ['hanging_piece', 'allowed_fork', 'allowed_mate'].includes(x))) t.push('allowed_tactic');
  }
  const bl = m.best[0];
  if (bl && bl.uci[0] !== m.uci) {
    if (isFork(m.fenBefore, bl.uci[0])) t.push('missed_fork');
    if (pvSwing(m.fenBefore, bl.uci, meC) >= 2) {
      const b = new Chess(m.fenBefore); const to = bl.uci[0].slice(2, 4);
      const target = b.get(to);
      if (target && !b.isAttacked(to, meC === 'w' ? 'b' : 'w')) t.push('missed_free_material');
      else t.push('missed_tactic');
    }
  }
  if (m.phase === 'opening' && !t.length) t.push('opening_inaccuracy');
  if (!t.filter((x) => x !== 'time_pressure').length) t.push('positional');
}

// ---------------------------------------------------------------- "at your level"
// Re-judge stored moves with another win curve (k), from the engine numbers saved on each move.
// The Lichess-scale values stay on m.lichess (accuracy and game rating are calibrated on them).
const r1 = (x) => Math.round(x * 10) / 10;
export function relevelMove(m, prev, k, initial = null) {
  if (!m || !m.best || !m.best.length) return m;
  const base = m.lichess || { winBefore: m.winBefore, winAfter: m.winAfter, drop: m.drop, cls: m.cls };
  const best = m.best.map((l) => ({ ...l, win: r1(winPct(l, k)) }));
  const sb = m.best[0];
  const sa = m.deliveredMate ? { cp: null, mate: 0.0001 } : m.reply ? neg({ cp: m.reply.cp ?? null, mate: m.reply.mate ?? null }) : { cp: 0, mate: null };
  const winB = winPct(sb, k), winA = winPct(sa, k);
  let drop = winB - winA;
  const inTop = best.find((l) => l.uci[0] === m.uci);
  if (inTop) drop = Math.min(drop, best[0].win - inTop.win);
  drop = Math.max(0, r1(drop));
  const n = { ...m, best, winBefore: r1(winB), winAfter: r1(winA), drop, lichess: base,
    cls: drop >= BLUNDER ? 'blunder' : drop >= MISTAKE ? 'mistake' : drop >= INACCURACY ? 'inaccuracy' : null,
    motifs: [], missedWin: false, missedChance: false, critical: false };
  const replyInfo = m.reply ? { pv: m.reply.uci, cp: m.reply.cp, mate: m.reply.mate } : null;
  tagMotifs(n, sb, replyInfo, initial, prev, !!m.deliveredMate, k);
  return n;
}
const cpOfLichessWin = (w) => { const x = Math.max(-0.9999, Math.min(0.9999, (w - 50) / 50)); return Math.max(-1000, Math.min(1000, Math.log((1 + x) / (1 - x)) / LICHESS_K)); };
export function relevel(an, k) {
  if (!an || !an.moves || !k || Math.abs(k - LICHESS_K) < 1e-7) return an;
  const moves = [];
  for (const m of an.moves) moves.push(relevelMove(m, moves[moves.length - 1], k, an.initial ?? null));
  const crit = moves.filter((m) => m.isMine && m.drop >= INACCURACY).reduce((a, m) => (!a || m.drop > a.drop ? m : a), null);
  if (crit) crit.critical = true;
  const whiteWins = (an.whiteWins || []).map((w) => (w === null || w === undefined ? w : r1(winPct({ cp: cpOfLichessWin(w), mate: null }, k))));
  return { ...an, moves, whiteWins, criticalPly: crit ? crit.ply : null, levelK: k };
}
