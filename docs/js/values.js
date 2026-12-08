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
