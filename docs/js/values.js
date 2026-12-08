// What each piece is worth right now, and what a move changes.
// A piece's textbook value (pawn 1, knight 3, bishop 3, rook 5, queen 9) is only an average.
// Here it is adjusted from the board: how many safe squares the piece reaches, and its square
// (outpost, open file, 7th rank, passed pawn, bad bishop...). These are rough board-based numbers,
// not Stockfish's evaluation; they show why one piece is better than another of the same kind.
import { Chess } from '../lib/chess.js';
import { grid, attacks, mobility, pawnAttackSet, isOutpost, isPassed, isolated, fileState, phaseOf, pawnsOf } from './pieces.js';
import { numbered } from './analysis.js';

const BASE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const LET = { p: '', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' };
const FILES = 'abcdefgh';
const other = (c) => (c === 'w' ? 'b' : 'w');
const rel = (r, c) => (c === 'w' ? r : 9 - r);
const ORD = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];
const dark = (s) => (FILES.indexOf(s[0]) + +s[1]) % 2 === 1;
const r1 = (x) => Math.round(x * 10) / 10;

function attackMap(g, c) {
  const m = {};
  for (const p of Object.values(g)) if (p.color === c) for (const s of attacks(g, p.square, p.type, c)) (m[s] = m[s] || []).push(p.type);
  return m;
}

export function pieceValues(fen) {
  const b = new Chess(fen), g = grid(b), fullmove = +fen.split(' ')[5], phase = phaseOf(g, fullmove);
  const epa = { w: pawnAttackSet(g, 'b'), b: pawnAttackSet(g, 'w') };
  const att = { w: attackMap(g, 'w'), b: attackMap(g, 'b') };
  const pieces = [];
  for (const p of Object.values(g)) {
    if (p.type === 'k') continue;
    const c = p.color, o = other(c), [f, r] = [FILES.indexOf(p.square[0]), +p.square[1]], rr = rel(r, c);
    const why = []; let v = BASE[p.type], mob = null;
    const home = c === 'w' ? 1 : 8;
    if (p.type === 'p') {
      if (isPassed(g, p)) {
        let bonus = ({ 4: 0.3, 5: 0.6, 6: 1.1, 7: 1.8 })[rr] || 0.1;
        if (phase === 'endgame') bonus *= 1.5;
        const ahead = g[FILES[f] + (r + (c === 'w' ? 1 : -1))];
        if (ahead && ahead.color === o) { bonus /= 2; why.push(`passed pawn on the ${ORD[rr]} rank, but blockaded on ${ahead.square}`); }
        else why.push(`passed pawn on the ${ORD[rr]} rank`);
        v += bonus;
      }
      if (isolated(g, p)) { v -= 0.2; why.push('isolated: no pawn can protect it'); }
      if (pawnsOf(g, c).filter((x) => x.square[0] === p.square[0]).length > 1) { v -= 0.15; why.push('doubled'); }
    } else {
      mob = mobility(g, p, epa[c]);
      if (p.type === 'n') {
        v = 3 * (0.8 + 0.4 * Math.min(mob, 8) / 8);
        if (isOutpost(g, p.square, c)) { v += 0.4; why.push('on an outpost: no enemy pawn can chase it away'); }
        else if (f === 0 || f === 7) why.push('on the rim');
      } else if (p.type === 'b') {
        v = 3 * (0.8 + 0.4 * Math.min(mob, 10) / 10);
        if (Object.values(g).filter((x) => x.type === 'b' && x.color === c).length === 2) { v += 0.25; why.push('part of the bishop pair'); }
        const fixed = pawnsOf(g, c).filter((x) => dark(x.square) === dark(p.square) && 'cdef'.includes(x.square[0])
          && (() => { const a = g[x.square[0] + (+x.square[1] + (c === 'w' ? 1 : -1))]; return a && a.type === 'p' && a.color === o; })());
        if (fixed.length >= 2) { v -= 0.3; why.push(`"bad" bishop: your pawns on ${fixed.map((x) => x.square).join(', ')} are fixed on its colour`); }
      } else if (p.type === 'r') {
        v = 5 * (0.85 + 0.3 * Math.min(mob, 12) / 12);
        const fs = fileState(g, f, c);
        if (rr === 7 && (pawnsOf(g, o).some((x) => rel(+x.square[1], c) === 7) || Object.values(g).some((x) => x.type === 'k' && x.color === o && rel(+x.square[1], c) === 8))) { v += 0.4; why.push('on the 7th rank'); }
        if (fs === 'open') { v += 0.3; why.push(`on the open ${FILES[f]}-file`); }
        else if (fs === 'half-open') { v += 0.15; why.push(`on the half-open ${FILES[f]}-file`); }
      } else if (p.type === 'q') v = 9 * (0.9 + 0.2 * Math.min(mob, 24) / 24);
      if ((p.type === 'n' || p.type === 'b') && r === home && fullmove > 8 && phase !== 'endgame') { v -= 0.2; why.push('still at home'); }
      why.unshift(`${mob} safe square${mob === 1 ? '' : 's'}`);
    }
    // loose: attacked, and either undefended or attacked by something cheaper
    const by = att[o][p.square], def = att[c][p.square];
    const cheaper = by && by.some((t) => (t === 'k' ? 99 : BASE[t]) < BASE[p.type]);
    const hanging = !!by && (!def || cheaper);
    if (hanging) why.push(cheaper ? `attacked by a ${NAME[by.find((t) => BASE[t] < BASE[p.type])]}` : 'attacked and not defended');
    pieces.push({ square: p.square, type: p.type, color: c, base: BASE[p.type], value: r1(v), mob, why, hanging });
  }
  const totals = {};
  for (const c of ['w', 'b']) {
    const ps = pieces.filter((x) => x.color === c);
    totals[c] = { material: ps.reduce((a, x) => a + x.base, 0), value: r1(ps.reduce((a, x) => a + x.value, 0)) };
  }
  return { pieces, totals, phase };
}
export const pieceTag = (p) => `${LET[p.type]}${p.square}`;
export const pieceName = (p) => `${NAME[p.type]} on ${p.square}`;
export const PNAME = NAME;

// Where each piece of the position before goes after the move (by square).
function track(m) {
  const map = {}, from = m.uci.slice(0, 2), to = m.uci.slice(2, 4);
  map[from] = to;
  if (/^O-O/.test(m.san)) { const rk = m.color === 'white' ? '1' : '8'; if (m.san.startsWith('O-O-O')) map['a' + rk] = 'd' + rk; else map['h' + rk] = 'f' + rk; }
  return map;
}

// What a move changes: the moved piece, the other pieces whose value moved most, and the
// "activity" of each side (value above textbook material).
export function moveValues(m) {
  if (!m || !m.fenBefore || !m.fenAfter) return null;
  const A = pieceValues(m.fenBefore), B = pieceValues(m.fenAfter), me = m.color[0], o = other(me), mv = track(m);
  const at = (V, s) => V.pieces.find((x) => x.square === s);
  const changes = [];
  for (const p of A.pieces) {
    const s2 = mv[p.square] || p.square, q = at(B, s2);
    if (!q || q.color !== p.color || (q.type !== p.type && !(p.type === 'p' && m.uci[4]))) {
      if (p.color === o) changes.push({ p, q: null, captured: true, d: -p.value });
      continue;
    }
    changes.push({ p, q, moved: s2 !== p.square, d: r1(q.value - p.value) });
  }
  const moved = changes.find((x) => x.moved && x.p.square === m.uci.slice(0, 2)) || null;
  const pick = (c) => changes.filter((x) => x.p.color === c && x !== moved && !x.captured && (Math.abs(x.d) >= 0.25 || x.p.hanging !== x.q.hanging))
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 3);
  const act = (V, c) => r1(V.totals[c].value - V.totals[c].material);
  return {
    me, moved, mine: pick(me), theirs: pick(o), captured: changes.find((x) => x.captured) || null,
    act: { meBefore: act(A, me), meAfter: act(B, me), themBefore: act(A, o), themAfter: act(B, o) },
    material: { before: A.totals[me].material - A.totals[o].material, after: B.totals[me].material - B.totals[o].material },
    after: B,
  };
}

// Stockfish's other candidate moves and the reply that refutes each (stored engine lines only).
export function alternatives(m, gap = 5) {
  if (!m.best || m.best.length < 2) return [];
  const top = m.best[0].win;
  const seen = new Set([m.uci]);
  return m.best.filter((l) => !seen.has(l.uci[0]) && seen.add(l.uci[0]) && l.win <= top - gap && l.san.length >= 2).slice(0, 2)
    .map((l) => ({ san: l.san[0], line: numbered(m.fenBefore, l.san.slice(0, 4)), win: Math.round(l.win) }));
}
export function continuation(m, n = 5) {
  return m.reply && m.reply.san && m.reply.san.length ? numbered(m.fenAfter, m.reply.san.slice(0, n)) : null;
}

// ------------------------------------------------------------------ sacrifices
// Follows Stockfish's line after the move until the captures stop, and reports what each
// side gave up, what each piece was worth where it stood, and what the mover gets in return
// (all from the board at the end of that line). Only Stockfish's own line is used.
const HOME_MINORS = { w: { b1: 'n', g1: 'n', c1: 'b', f1: 'b' }, b: { b8: 'n', g8: 'n', c8: 'b', f8: 'b' } };
function boardFacts(fen) {
  const b = new Chess(fen), g = grid(b), out = {};
  const rights = fen.split(' ')[2];
  for (const c of ['w', 'b']) {
    const k = Object.values(g).find((p) => p.type === 'k' && p.color === c);
    const homeRank = c === 'w' ? '1' : '8';
    out[c] = {
      undeveloped: Object.entries(HOME_MINORS[c]).filter(([s, t]) => g[s] && g[s].type === t && g[s].color === c).length,
      king: k ? k.square : null,
      kingCentre: !!k && 'def'.includes(k.square[0]) && rel(+k.square[1], c) <= 2,
      canCastle: c === 'w' ? /[KQ]/.test(rights) : /[kq]/.test(rights),
      castled: !!k && k.square[1] === homeRank && 'gcb'.includes(k.square[0]),
      bishops: Object.values(g).filter((p) => p.type === 'b' && p.color === c).map((p) => (dark(p.square) ? 'dark' : 'light')),
      passers: pawnsOf(g, c).filter((p) => isPassed(g, p)).map((p) => p.square),
    };
  }
  out.queens = Object.values(g).some((p) => p.type === 'q');
  return out;
}
export function sacrifice(m) {
  if (!m || !m.reply || !m.reply.san || !m.fenBefore) return null;
  const me = m.color[0], o = other(me);
  const b = new Chess(m.fenBefore);
  const origin = {}; for (const row of b.board()) for (const p of row) if (p) origin[p.square] = p.square;
  const lost = [], won = [];
  const play = (san) => {
    const mv = b.move(san); if (!mv) return null;
    const capSq = mv.flags.includes('e') ? mv.to[0] + mv.from[1] : mv.to;
    if (mv.captured) (mv.color === me ? won : lost).push({ type: mv.captured, from: origin[capSq], by: mv.piece, at: mv.to, ply: hist.length });
    origin[mv.to] = origin[mv.from]; delete origin[mv.from];
    if (mv.flags.includes('k') || mv.flags.includes('q')) { const r = mv.to[1], [rf, rt] = mv.flags.includes('k') ? ['h', 'f'] : ['a', 'd']; origin[rt + r] = origin[rf + r]; delete origin[rf + r]; }
    if (mv.promotion) (mv.color === me ? won : lost).push({ type: 'p', from: origin[mv.to], promo: mv.promotion, ply: hist.length });
    hist.push(mv); return mv;
  };
  const hist = [];
  try { if (!play(m.san)) return null; } catch { return null; }
  const line = m.reply.san;
  let i = 0;
  for (; i < line.length && i < 10; i++) {
    const next = (() => { try { const t = new Chess(b.fen()); return t.move(line[i]); } catch { return null; } })();
    if (!next) break;
    if (i >= 4 && !next.captured) break; // quiet after the opening exchanges
    if (i >= 6 && !lost.length) break;
    play(line[i]);
  }
  // stop at the last capture (plus the reply if it was ours to make)
  // only the immediate consequences: captures within two moves each
  const lastCap = Math.max(-1, ...[...lost, ...won].filter((x) => x.ply <= 4).map((x) => x.ply));
  if (lastCap < 0) return null;
  const val = (x) => (x.promo ? BASE[x.promo] - 1 : BASE[x.type]);
  const gave = lost.filter((x) => x.ply <= lastCap), got = won.filter((x) => x.ply <= lastCap);
  const net = got.reduce((a, x) => a + val(x), 0) - gave.reduce((a, x) => a + val(x), 0);
  if (net > -0.9) return null;
  // the position where the dust settles
  const t = new Chess(m.fenBefore); for (const mv of hist.slice(0, lastCap + 1)) t.move(mv.san);
  const fenS = t.fen(), sans = hist.slice(1, lastCap + 1).map((x) => x.san);
  const V0 = pieceValues(m.fenBefore), VS = pieceValues(fenS), F0 = boardFacts(m.fenBefore), FS = boardFacts(fenS);
  const at0 = (s) => V0.pieces.find((x) => x.square === s);
  const mFrom = m.uci.slice(0, 2), mTo = m.uci.slice(2, 4), shown = (sq) => (sq === mFrom ? mTo : sq); // the moved piece is named where it went
  const gaveV = gave.map((x) => ({ ...x, v: at0(x.from) })), gotV = got.map((x) => ({ ...x, v: at0(x.from) }));
  const kind = gave.some((x) => x.type === 'q') ? 'queen sacrifice' : gave.some((x) => x.type === 'r') && got.some((x) => 'nb'.includes(x.type)) && net >= -2.5 ? 'exchange sacrifice'
    : gave.some((x) => 'nbr'.includes(x.type)) ? 'piece sacrifice' : 'pawn sacrifice';
  // what you get back
  const comp = [];
  const realGave = gaveV.reduce((a, x) => a + (x.v ? x.v.value : BASE[x.type]), 0), realGot = gotV.reduce((a, x) => a + (x.v ? x.v.value : BASE[x.type]), 0);
  const matS = VS.totals[me].material - VS.totals[o].material, valS = r1(VS.totals[me].value - VS.totals[o].value);
  if (valS - matS >= 0.4) comp.push(`Counting where the pieces stand, you are ${valS >= 0 ? `ahead by ${valS.toFixed(1)}` : `down only ${Math.abs(valS).toFixed(1)}`} instead of ${matS >= 0 ? `+${matS}` : `−${-matS}`} on the textbook count: your pieces are the more active ones.`);
  if (FS[o].undeveloped - FS[me].undeveloped >= 1) comp.push(`A lead in development: they still have ${FS[o].undeveloped} minor piece${FS[o].undeveloped > 1 ? 's' : ''} at home, you have ${FS[me].undeveloped}.`);
  if (FS.queens && FS[o].kingCentre && !FS[o].castled) comp.push(`Their king is still in the centre (${FS[o].king})${FS[o].canCastle ? '' : ' and can no longer castle'}, with queens on the board.`);
  for (const col of ['light', 'dark']) if (F0[o].bishops.includes(col) && !FS[o].bishops.includes(col) && got.some((x) => x.type === 'b'))
    comp.push(`They no longer have a ${col}-squared bishop, so the ${col} squares are yours${FS[me].bishops.includes(col) ? ' and your own ' + col + '-squared bishop has no rival' : ''}.`);
  if (FS[me].bishops.length === 2 && F0[me].bishops.length === 2 && FS[o].bishops.length < 2) comp.push('You keep the bishop pair, which grows stronger as the position opens.');
  const newPass = FS[me].passers.filter((s) => !F0[me].passers.includes(s)); if (newPass.length) comp.push(`A new passed pawn on ${newPass.join(', ')}.`);
  for (const x of gotV) if (x.v && x.v.value >= x.v.base + 0.3) comp.push(`Their ${NAME[x.type]} on ${x.from} was one of their best pieces (≈${x.v.value.toFixed(1)}: ${x.v.why.filter((w) => !/^attacked/.test(w)).slice(0, 2).join(', ')}).`);
  for (const x of gaveV) if (x.v && x.v.value <= x.v.base - 0.3) comp.push(`Your ${NAME[x.type]} on ${shown(x.from)} wasn't doing much (≈${x.v.value.toFixed(1)}: ${x.v.why.filter((w) => !/^attacked/.test(w)).slice(0, 2).join(', ')}).`);
  return {
    kind, net, line: numbered(m.fenAfter, sans), settledFen: fenS,
    gave: gaveV.map((x) => ({ type: x.type, square: shown(x.from), value: x.v ? x.v.value : BASE[x.type], attacked: !!(x.v && x.v.hanging) && x.from !== mFrom })),
    got: gotV.map((x) => ({ type: x.type, square: x.from, value: x.v ? x.v.value : BASE[x.type] })),
    real: r1(realGot - realGave), comp,
    saves: (m.best || []).filter((l) => l.uci[0] !== m.uci && gaveV.some((x) => x.v && x.v.hanging && x.from !== mFrom && l.uci[0].slice(0, 2) === x.from))
      .slice(0, 1).map((l) => ({ line: numbered(m.fenBefore, l.san.slice(0, 3)), win: Math.round(l.win) })),
  };
}
