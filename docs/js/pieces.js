// Piece placement and plans: what each of your pieces is doing, which one is worst and
// where it wants to go, and what the pawn structure says you should play for.
// Everything is computed from the board (geometry and pawn structure); routes and pawn
// breaks are ideas, and they are matched against Stockfish's line where one is given.
import { Chess } from '../lib/chess.js';

const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const LETTER = { n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K', p: '' };
const MAXMOB = { n: 8, b: 13, r: 14, q: 27 };
const FILES = 'abcdefgh';
const other = (c) => (c === 'w' ? 'b' : 'w');
const sq = (f, r) => FILES[f] + r;
const fr = (s) => [FILES.indexOf(s[0]), +s[1]];
const on = (f, r) => f >= 0 && f < 8 && r >= 1 && r <= 8;
const dark = (s) => { const [f, r] = fr(s); return (f + r) % 2 === 1; };
const rel = (r, c) => (c === 'w' ? r : 9 - r); // rank from that side's point of view

function grid(b) {
  const g = {};
  for (const row of b.board()) for (const p of row) if (p) g[p.square] = p;
  return g;
}
const DIRS = { n: [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]],
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]], k: [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]] };
DIRS.q = [...DIRS.b, ...DIRS.r];
function attacks(g, s, type, color) {
  const [f, r] = fr(s), out = [];
  if (type === 'p') { const d = color === 'w' ? 1 : -1; for (const df of [-1, 1]) if (on(f + df, r + d)) out.push(sq(f + df, r + d)); return out; }
  const slide = 'brq'.includes(type);
  for (const [df, dr] of DIRS[type]) {
    let x = f + df, y = r + dr;
    while (on(x, y)) { out.push(sq(x, y)); if (!slide || g[sq(x, y)]) break; x += df; y += dr; }
  }
  return out;
}
function pawnAttackSet(g, color) {
  const s = new Set();
  for (const p of Object.values(g)) if (p.type === 'p' && p.color === color) attacks(g, p.square, 'p', color).forEach((x) => s.add(x));
  return s;
}
function mobility(g, p, enemyPawnAtt) {
  return attacks(g, p.square, p.type, p.color).filter((x) => !(g[x] && g[x].color === p.color) && !enemyPawnAtt.has(x)).length;
}
const pawnsOf = (g, c) => Object.values(g).filter((p) => p.type === 'p' && p.color === c);
const filePawns = (g, c, f) => pawnsOf(g, c).filter((p) => p.square[0] === FILES[f]);

// A square the enemy can never chase a piece from with a pawn, in the enemy half,
// protected by one of our pawns.
function isOutpost(g, s, c) {
  const [f, r] = fr(s);
  if (rel(r, c) < 4 || rel(r, c) > 6) return false;
  if (!pawnAttackSet(g, c).has(s)) return false;
  const o = other(c);
  return ![-1, 1].some((df) => on(f + df, r) && filePawns(g, o, f + df).some((p) => (c === 'w' ? +p.square[1] > r : +p.square[1] < r)));
}
function isPassed(g, p) {
  const [f, r] = fr(p.square), o = other(p.color);
  return ![-1, 0, 1].some((df) => on(f + df, r) && filePawns(g, o, f + df).some((q) => (p.color === 'w' ? +q.square[1] > r : +q.square[1] < r)));
}
function isolated(g, p) { const f = FILES.indexOf(p.square[0]); return ![-1, 1].some((df) => on(f + df, 1) && filePawns(g, p.color, f + df).length); }
function phaseOf(g, fullmove) {
  const mm = Object.values(g).filter((p) => !'pk'.includes(p.type)).length;
  if (mm <= 6) return 'endgame';
  return fullmove <= 12 && mm >= 12 ? 'opening' : 'middlegame';
}
const fileState = (g, f, c) => (!filePawns(g, c, f).length ? (!filePawns(g, other(c), f).length ? 'open' : 'half-open') : 'closed');

// ------------------------------------------------------------------ per-piece notes
function pieceNotes(g, p, ctx) {
  const { phase, fullmove, epa } = ctx, c = p.color, o = other(c);
  const [f, r] = fr(p.square), mob = 'nbrq'.includes(p.type) ? mobility(g, p, epa) : null;
  const tag = `${LETTER[p.type]}${p.square}`;
  const home = c === 'w' ? 1 : 8;
  const notes = [];
  const add = (good, text, weight = 1) => { if (!notes.length) notes.push({ good, text, weight }); }; // one note per piece: the most important
  if (p.type === 'n') {
    if (r === home && fullmove > 8 && phase !== 'endgame') add(false, 'still at home: it is not taking part in the game yet', 2);
    if (isOutpost(g, p.square, c)) add(true, `on an outpost: a pawn protects it and no enemy pawn can ever chase it away`, 2);
    else if (f === 0 || f === 7) add(false, `on the rim, where it controls only ${mob} safe squares ("a knight on the rim is dim")`, 2.5);
    else if (f >= 2 && f <= 5 && rel(r, c) >= 3 && rel(r, c) <= 6 && mob >= 4) add(true, `centralised, covering ${mob} safe squares`);
  } else if (p.type === 'b') {
    if (r === home && fullmove > 8 && phase !== 'endgame') add(false, 'still at home: develop it', 2);
    // bad bishop: your central pawns are fixed (blocked by an enemy pawn) on its colour, and it is passive
    const fixed = pawnsOf(g, c).filter((x) => dark(x.square) === dark(p.square) && 'cdef'.includes(x.square[0]) && (() => {
      const ahead = g[sq(FILES.indexOf(x.square[0]), +x.square[1] + (c === 'w' ? 1 : -1))]; return ahead && ahead.type === 'p' && ahead.color === o; })());
    if (fixed.length >= 2 && mob <= 4 || fixed.length >= 1 && mob <= 2 && r !== home) {
      add(false, `a "bad" bishop: your pawns on ${fixed.map((x) => x.square).join(' and ')} are fixed on its colour, so it bites on its own pawns (${mob} safe squares)`, 2);
    } else if (mob <= 2 && r !== home) add(false, `hemmed in: only ${mob} safe squares`, 1.5);
    else if ((f === r - 1 || f + r === 8) && mob >= 6) add(true, `on the long diagonal, reaching ${mob} squares`);
    else if (mob >= 7) add(true, `active, reaching ${mob} squares`);
  } else if (p.type === 'r') {
    const st = fileState(g, f, c);
    const kingHome = Object.values(g).some((x) => x.type === 'k' && x.color === c && x.square === (c === 'w' ? 'e1' : 'e8'));
    const early = r === home && (phase === 'opening' || ctx.undeveloped > 0 || kingHome);
    if (rel(r, c) === 7 && (pawnsOf(g, o).some((x) => rel(+x.square[1], c) === 7) || Object.values(g).some((x) => x.type === 'k' && x.color === o && rel(+x.square[1], c) === 8)))
      add(true, 'on the 7th rank, attacking pawns and boxing in the king', 2);
    else if (st === 'open') add(true, `on the open ${FILES[f]}-file`, 1.5);
    else if (st === 'half-open') add(true, `on the half-open ${FILES[f]}-file, pressing their pawn`, 1);
    else if (!early && mob <= 3) add(false, `passive: blocked by its own pawns (${mob} safe squares). Rooks need open files`, 1.5);
    const passers = pawnsOf(g, c).filter((x) => isPassed(g, x));
    if (passers.some((x) => x.square[0] === p.square[0] && (c === 'w' ? r < +x.square[1] : r > +x.square[1]))) add(true, 'behind its own passed pawn, the ideal spot');
  } else if (p.type === 'q') {
    if (fullmove <= 10 && r !== home && ctx.undeveloped >= 2) add(false, `out early while ${ctx.undeveloped} minor pieces are still at home: it can be chased around with tempo`, 1.5);
    else if (mob >= 15) add(true, `active, reaching ${mob} squares`);
  } else if (p.type === 'k') {
    const queens = Object.values(g).some((x) => x.type === 'q');
    const centreDist = Math.max(Math.abs(3.5 - f), Math.abs(4.5 - r));
    if (phase !== 'endgame' && queens && 'def'.includes(p.square[0]) && fullmove >= 10 && r === home) add(false, 'still in the centre: castle soon, before the centre opens', 2);
    else if (phase === 'endgame' && centreDist >= 3) add(false, 'passive in an endgame: the king is a strong piece now, bring it to the centre', 2);
    else if (phase === 'endgame' && centreDist <= 1.5) add(true, 'active in the centre, where an endgame king belongs');
  }
  return { square: p.square, type: p.type, tag, mob, notes };
}

// ------------------------------------------------------------------ routes for the worst piece
function enemyAttacks(g, c) {
  const s = new Set();
  for (const p of Object.values(g)) if (p && p.color === other(c)) attacks(g, p.square, p.type, p.color).forEach((x) => s.add(x));
  return s;
}
function knightRoute(g, from, c, epa) {
  const ea = enemyAttacks(g, c);
  const target = (s) => isOutpost(g, s, c) && !g[s];
  const seen = new Map([[from, null]]); let frontier = [from];
  for (let depth = 1; depth <= 3; depth++) {
    const next = [];
    for (const s of frontier) for (const t of attacks(g, s, 'n', c)) {
      if (seen.has(t) || g[t] || epa.has(t)) continue;
      if (!target(t) && ea.has(t)) continue; // stepping stones must be safe
      seen.set(t, s); next.push(t);
      if (target(t)) { const path = [t]; let x = s; while (x && x !== from) { path.unshift(x); x = seen.get(x); } return { to: t, path, why: 'an outpost' }; }
    }
    frontier = next;
  }
  // otherwise the best central square within two moves
  let best = null;
  for (const [t, prev] of seen) {
    if (t === from) continue;
    const [f, r] = fr(t); if (f < 2 || f > 5 || rel(r, c) < 3 || rel(r, c) > 6) continue;
    const m = attacks(g, t, 'n', c).filter((x) => !(g[x] && g[x].color === c)).length;
    const path = [t]; let x = prev; while (x && x !== from) { path.unshift(x); x = seen.get(x); }
    if (path.length <= 2 && (!best || m > best.m || (m === best.m && path.length < best.path.length))) best = { to: t, path, m, why: 'a central square' };
  }
  return best;
}
function slideTarget(g, p, c, epa, ok) {
  let best = null;
  for (const t of attacks(g, p.square, p.type, c)) {
    if (g[t] || epa.has(t)) continue;
    if (ok && !ok(t)) continue;
    const m = mobility({ ...g, [p.square]: undefined, [t]: { ...p, square: t } }, { ...p, square: t }, epa);
    if (!best || m > best.m) best = { to: t, path: [t], m };
  }
  return best && best.m > mobility(g, p, epa) + 1 ? best : null;
}

// ------------------------------------------------------------------ structure and plans
function plans(g, b, me, phase, engineFirst) {
  const o = other(me), out = [];
  const mine = pawnsOf(g, me), theirs = pawnsOf(g, o);
  const queens = Object.values(g).some((x) => x.type === 'q');
  // isolated queen's pawn
  for (const [c, who] of [[me, 'you'], [o, 'they']]) {
    const d = pawnsOf(g, c).find((p) => p.square[0] === 'd' && isolated(g, p));
    if (d && phase !== 'endgame') {
      const front = sq(3, +d.square[1] + (c === 'w' ? 1 : -1));
      out.push(c === me
        ? { key: 'iqp', text: `You have an isolated d-pawn (${d.square}). It gives you space and outposts (${c === 'w' ? 'e5 and c5' : 'e4 and c4'}): play actively and attack, and avoid trading pieces. In an endgame it becomes a weakness.` }
        : { key: 'iqp', text: `They have an isolated d-pawn (${d.square}). Put a piece on ${front}, the square in front of it (a knight is ideal), trade pieces, and win the pawn later.` });
      break;
    }
  }
  // opposite-side castling
  const k = (c) => Object.values(g).find((x) => x.type === 'k' && x.color === c);
  const wing = (s) => ('abc'.includes(s[0]) ? 'q' : 'fgh'.includes(s[0]) ? 'k' : null);
  if (queens && phase !== 'endgame' && wing(k(me).square) && wing(k(o).square) && wing(k(me).square) !== wing(k(o).square))
    out.push({ key: 'race', text: `The kings are on opposite wings: it's a race. Push your pawns at their king (${wing(k(o).square) === 'k' ? 'f, g and h' : 'a, b and c'}-pawns); speed matters more than a pawn.` });
  // weak enemy pawn on a half-open file
  for (const p of theirs) {
    const f = FILES.indexOf(p.square[0]);
    if (out.some((x) => x.key === 'iqp' && x.text.includes(p.square))) continue;
    if (fileState(g, f, me) === 'half-open' && (isolated(g, p) || !isPassed(g, p) && ![-1, 1].some((df) => on(f + df, 1) && filePawns(g, o, f + df).some((q) => (o === 'w' ? +q.square[1] <= +p.square[1] : +q.square[1] >= +p.square[1])))) && !'ah'.includes(p.square[0])) {
      out.push({ key: 'target', text: `Their pawn on ${p.square} is weak (${isolated(g, p) ? 'isolated' : 'backward'}) and stands on a half-open file. Target it: line up your rooks (and queen) on the ${p.square[0]}-file.` });
      break;
    }
  }
  // open file nobody holds
  for (let f = 1; f < 7 && phase !== 'endgame'; f++) {
    if (fileState(g, f, me) !== 'open') continue;
    const rooks = Object.values(g).filter((x) => 'rq'.includes(x.type) && x.square[0] === FILES[f]);
    if (!rooks.length && Object.values(g).some((x) => x.type === 'r' && x.color === me)) { out.push({ key: 'file', text: `The ${FILES[f]}-file is open and nobody controls it yet. The first rook to get there usually owns it.` }); break; }
  }
  // bishop pair
  const bish = (c) => Object.values(g).filter((x) => x.type === 'b' && x.color === c);
  if (bish(me).length === 2 && bish(o).length < 2) out.push({ key: 'pair', text: 'You have the bishop pair. Open the position (trade pawns, open diagonals): two bishops love open boards.' });
  if (bish(o).length === 2 && bish(me).length < 2) out.push({ key: 'pair', text: 'They have the bishop pair. Keep the position closed, and aim for outposts for your knights.' });
  // space
  const space = (c) => pawnsOf(g, c).filter((p) => 'cdef'.includes(p.square[0]) && rel(+p.square[1], c) >= 5).length;
  if (phase !== 'endgame' && space(me) - space(o) >= 2) out.push({ key: 'space', text: 'You have more space in the centre. Keep pieces on the board: the cramped side wants to trade.' });
  else if (phase !== 'endgame' && space(o) - space(me) >= 2) out.push({ key: 'space', text: 'You are a bit cramped. Trade pieces to free your position, and look for a pawn break to challenge their centre.' });
  // passed pawns
  const myPass = mine.filter((p) => isPassed(g, p)), theirPass = theirs.filter((p) => isPassed(g, p));
  if (myPass.length) out.push({ key: 'passer', text: `Your passed pawn on ${myPass.sort((a, c) => rel(+c.square[1], me) - rel(+a.square[1], me))[0].square} is a long-term trump. Push it, and support it with your king or a rook behind it.` });
  if (theirPass.length) { const tp = theirPass.sort((a, c) => rel(+c.square[1], o) - rel(+a.square[1], o))[0]; out.push({ key: 'blockade', text: `Their passed pawn on ${tp.square} must be stopped: put a piece on the square in front of it (${sq(FILES.indexOf(tp.square[0]), +tp.square[1] + (o === 'w' ? 1 : -1))}), a blockade. Knights are the best blockaders.` }); }
  // pawn majority (no passer yet)
  if (!myPass.length && (phase === 'endgame' || !queens)) {
    const side = (ps, files) => ps.filter((p) => files.includes(p.square[0])).length;
    for (const [files, name] of [['abc', 'queenside'], ['fgh', 'kingside']]) {
      if (side(mine, files) > side(theirs, files)) { out.push({ key: 'majority', text: `You have more pawns on the ${name} (${side(mine, files)} against ${side(theirs, files)}). Advance that majority to make a passed pawn: candidate pawn first.` }); break; }
    }
  }
  // pawn breaks: a one-step pawn move that attacks an enemy pawn (only when it's your move)
  if (b.turn() === me && phase !== 'endgame') {
    for (const m of b.moves({ verbose: true })) {
      if (m.piece !== 'p' || m.captured || m.promotion) continue;
      const hits = attacks(g, m.to, 'p', me).filter((x) => g[x] && g[x].type === 'p' && g[x].color === o);
      if (hits.length && 'bcdefg'.includes(m.to[0]) && engineFirst.includes(m.from + m.to)) { out.push({ key: 'break', move: m.san, uci: m.from + m.to, text: `Pawn break: ${m.san}, hitting their pawn on ${hits[0]} to open lines for your pieces. Stockfish rates it among its top moves here.` }); break; }
    }
  }
  return out;
}

// ------------------------------------------------------------------ the report
// fen: position; me: 'w' | 'b'; best: Stockfish's best line (uci list), optional;
// firsts: first moves of Stockfish's top lines (uci), optional
export function pieceReport(fen, me, best, firsts = []) {
  const b = new Chess(fen), g = grid(b);
  const fullmove = +fen.split(' ')[5], phase = phaseOf(g, fullmove);
  const epa = pawnAttackSet(g, other(me));
  const home = me === 'w' ? 1 : 8;
  const undeveloped = Object.values(g).filter((p) => p.color === me && 'nb'.includes(p.type) && +p.square[1] === home).length;
  const ctx = { phase, fullmove, epa, undeveloped };
  const list = Object.values(g).filter((p) => p.color === me && p.type !== 'p').map((p) => pieceNotes(g, p, ctx));
  // worst piece: most negative weight, then lowest relative mobility
  const score = (x) => x.notes.reduce((s, n) => s + (n.good ? n.weight : -n.weight), 0) + (x.mob !== null && MAXMOB[x.type] ? x.mob / MAXMOB[x.type] : 0.5);
  const cands = list.filter((x) => 'nbrq'.includes(x.type)).sort((a, c) => score(a) - score(c));
  let worst = cands[0] && cands[0].notes.some((n) => !n.good) ? cands[0] : null;
  if (!worst && cands[0] && cands[0].mob !== null && cands[0].mob / MAXMOB[cands[0].type] < 0.3 && phase !== 'opening') worst = { ...cands[0], notes: [{ good: false, text: `your least active piece (${cands[0].mob} safe squares)`, weight: 1 }] };
  if (worst) {
    const p = g[worst.square];
    let route = null;
    if (p.type === 'n') route = knightRoute(g, p.square, me, epa);
    else if (p.type === 'r') route = slideTarget(g, p, me, epa, (t) => fileState(g, FILES.indexOf(t[0]), me) !== 'closed' && t[0] !== p.square[0]);
    else if ((p.type === 'b' && !/bad/.test(worst.notes[0].text)) || p.type === 'q') route = slideTarget(g, p, me, epa);
    const bad = worst.notes.find((n) => !n.good);
    let idea = '';
    if (route) idea = route.path.length > 1
      ? `Reroute it: ${LETTER[p.type]}${p.square} → ${route.path.join(' → ')}, heading for ${route.why} on ${route.to}.`
      : `${/still at home/.test(worst.notes[0].text) ? 'Develop it' : 'Improve it'}: ${LETTER[p.type]}${route.to}${route.why ? `, ${route.why}` : ''}${route.m ? ` (${route.m} squares from there instead of ${mobility(g, p, epa)})` : ''}.`;
    if (p.type === 'b' && /bad/.test(bad.text)) idea = 'Plan: trade it for one of their pieces (offer a bishop trade), or bring it outside your pawn chain, in front of the pawns.';
    const engineMove = best && best[0];
    const agrees = engineMove && engineMove.slice(0, 2) === p.square && (!route || route.path[0] === engineMove.slice(2, 4) || route.to === engineMove.slice(2, 4));
    const engineMoves = engineMove && engineMove.slice(0, 2) === p.square;
    worst = { ...worst, why: bad ? bad.text : '', idea, route, engine: agrees ? 'agrees' : engineMoves ? 'moves it' : best ? 'other' : null };
  }
  const king = list.find((x) => x.type === 'k');
  if (king && king.notes.some((n) => !n.good) && (!worst || worst.type !== 'k')) {
    // a badly placed king outranks a slightly passive piece
    const kn = king.notes.find((n) => !n.good);
    const canCastle = b.turn() === me && b.moves().find((m) => m.startsWith('O-O'));
    const kidea = /centre: castle/.test(kn.text) ? (canCastle ? `Castle now (${canCastle}).` : 'Get ready to castle: clear the pieces between king and rook.')
      : 'Walk it toward the centre and the pawns, one square at a time.';
    if (!worst || kn.weight >= 2) worst = { ...king, why: kn.text, idea: kidea, engine: best && best[0] && best[0].slice(0, 2) === king.square ? 'agrees' : best ? 'other' : null };
  }
  const pl = plans(g, b, me, phase, firsts);
  let engineSan = null;
  if (best && best[0]) { try { engineSan = new Chess(fen).move({ from: best[0].slice(0, 2), to: best[0].slice(2, 4), promotion: best[0][4] }).san; } catch { /* not legal here */ } }
  if (worst) worst.engineSan = engineSan;
  return { phase, pieces: list.filter((x) => x.notes.length), worst, plans: pl, engineSan, myTurn: b.turn() === me };
}

export const PIECE_NAME = NAME;
export { isOutpost, grid, attacks, mobility, pawnAttackSet, isPassed, isolated, fileState, phaseOf, pawnsOf };

// The coach's principle for the worst piece
export function worstPrinciple(w) {
  if (!w) return null;
  const t = w.why || '';
  if (/rim/.test(t)) return 'rim_knight';
  if (/bad/.test(t)) return 'bad_bishop';
  if (/centre: castle/.test(t)) return 'castle';
  if (w.type === 'k') return 'king_active';
  if (/still at home/.test(t)) return 'develop';
  if (w.type === 'r') return 'active_rook';
  if (w.type === 'n' && w.route && w.route.why === 'an outpost') return 'outpost';
  return 'activity';
}
