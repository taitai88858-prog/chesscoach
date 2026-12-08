// Principle check: for one move, which chess principles it follows and which it breaks, and why.
// Everything here is a fact read off the board (chess.js) or from Stockfish output already stored
// on the move (best lines, the reply, motif tags). Nothing is guessed.
//
// principleCheck(m, uci?) -> [{ cat, status: 'ok' | 'bad' | 'bent', key, title, why }]
//   m:   an analysed move (fenBefore, uci, best, reply, motifs, phase, drop, clockBefore, spent ...)
//   uci: check this move instead of the one played (used for the engine's best move: only 'ok' items)
import { Chess } from '../lib/chess.js';
import { loose, PRINCIPLES } from './coach.js';
import { isOutpost } from './pieces.js';

const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const FILES = 'abcdefgh';
const other = (c) => (c === 'w' ? 'b' : 'w');
const toObj = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
const grid = (b) => { const g = {}; for (const row of b.board()) for (const p of row) if (p) g[p.square] = p; return g; };
const pieces = (b, c) => b.board().flat().filter((p) => p && (!c || p.color === c));
const material = (b, c) => pieces(b, c).reduce((s, p) => s + VAL[p.type], 0);
const fi = (sq) => FILES.indexOf(sq[0]);
const rk = (sq) => +sq[1];
const dist = (a, b) => Math.max(Math.abs(fi(a) - fi(b)), Math.abs(rk(a) - rk(b)));
const centreDist = (sq) => Math.max(Math.abs(3.5 - fi(sq)), Math.abs(4.5 - rk(sq)));
const homeRank = (c) => (c === 'w' ? 1 : 8);
const lightSq = (sq) => (fi(sq) + rk(sq)) % 2 === 1;

export const CATS = {
  tactics: 'Tactics', opening: 'Opening', king: 'King safety', pieces: 'Piece placement',
  pawns: 'Pawn structure', endgame: 'Endgame', technique: 'Winning technique', clock: 'Clock',
};

function undeveloped(b, c) {
  const home = c === 'w' ? { b1: 'n', g1: 'n', c1: 'b', f1: 'b' } : { b8: 'n', g8: 'n', c8: 'b', f8: 'b' };
  return Object.entries(home).filter(([sq, t]) => { const p = b.get(sq); return p && p.type === t && p.color === c; }).map(([sq]) => sq);
}
function passers(b, c) {
  const mine = pieces(b, c).filter((p) => p.type === 'p'), theirs = pieces(b, other(c)).filter((p) => p.type === 'p');
  const dir = c === 'w' ? 1 : -1;
  return mine.filter((p) => !theirs.some((q) => Math.abs(fi(q.square) - fi(p.square)) <= 1 && (rk(q.square) - rk(p.square)) * dir > 0)).map((p) => p.square);
}
function pawnFiles(b, c) { const f = {}; for (const p of pieces(b, c)) if (p.type === 'p') (f[p.square[0]] ||= []).push(rk(p.square)); return f; }
function isolatedFiles(b, c) { const pf = pawnFiles(b, c); return Object.keys(pf).filter((f) => !pf[FILES[FILES.indexOf(f) - 1]] && !pf[FILES[FILES.indexOf(f) + 1]]); }
function doubledFiles(b, c) { const pf = pawnFiles(b, c); return Object.keys(pf).filter((f) => pf[f].length > 1); }
const kingSq = (b, c) => (pieces(b, c).find((p) => p.type === 'k') || {}).square;
const hasQueen = (b, c) => pieces(b, c).some((p) => p.type === 'q');
const castled = (ksq, c) => ksq && rk(ksq) === homeRank(c) && 'abcgh'.includes(ksq[0]);
const castleRights = (fen, c) => { const r = fen.split(' ')[2] || '-'; return c === 'w' ? /[KQ]/.test(r) : /[kq]/.test(r); };
const openFile = (b, f) => !pieces(b).some((p) => p.type === 'p' && p.square[0] === f);

// An enemy knight, bishop or pawn move that would attack this square next (developing with tempo).
function tempoOn(a, sq, by) {
  if (a.turn() !== by) return null;
  for (const mv of a.moves({ verbose: true })) {
    if (!'pnb'.includes(mv.piece) || mv.captured) continue;
    const c = new Chess(a.fen()); c.move(mv);
    if (c.attackers(sq, by).includes(mv.to)) return mv.san;
  }
  return null;
}

// Board facts about one move from fen.
function facts(fen, uci) {
  const B = new Chess(fen), side = B.turn(), opp = other(side);
  const target = B.get(uci.slice(2, 4));
  const A = new Chess(fen);
  let mv; try { mv = A.move(toObj(uci)); } catch { return null; }
  return { B, A, side, opp, mv, piece: mv.piece, from: mv.from, to: mv.to, san: mv.san,
    captured: target ? target.type : mv.captured || null, castle: /^O-O/.test(mv.san), check: A.inCheck() };
}

// The checks. `played` is true for the move actually played (engine tags and costs available).
function check(m, f, played) {
  const out = [], { B, A, side, opp, piece, from, to } = f;
  const add = (cat, status, key, title, why) => out.push({ cat, status, key, title: title || (PRINCIPLES[key] && PRINCIPLES[key].title) || '', why });
  const costly = played && m.drop >= 3; // the engine says this move cost something
  const soft = played ? (costly ? 'bad' : 'bent') : null; // a broken rule that the engine says didn't matter here is "bent"
  const t = new Set(played ? m.motifs || [] : []);
  const reply = played && m.reply && m.reply.san && m.reply.san[0];
  const best = m.best && m.best[0];
  const bestSan = best && best.san && best.san[0];
  const opening = m.phase === 'opening' || (+m.fenBefore.split(' ')[5] <= 10 && m.phase !== 'endgame');
  const endgame = m.phase === 'endgame' || (!hasQueen(B, 'w') && !hasQueen(B, 'b') && pieces(B).filter((p) => !'kp'.includes(p.type)).length <= 6);

  // ---------------- tactics
  if (played) {
    if (t.has('allowed_mate')) add('tactics', 'bad', t.has('back_rank') ? 'king_safety' : 'blunder_check', t.has('back_rank') ? 'Watch your back rank' : null,
      `It allows a forced mate${reply ? `, starting with ${reply}` : ''}${t.has('back_rank') ? ' on your back rank: your king had no escape square' : ''}.`);
    if (t.has('hanging_piece') || t.has('allowed_fork') || t.has('allowed_tactic')) {
      const r = m.reply.uci[0], sq = r.slice(2, 4), victim = A.get(sq);
      const wasLoose = victim && victim.color === side && sq !== to && loose(B, side).some((x) => x.square === sq);
      if (wasLoose) add('tactics', 'bad', 'opponent_threat', null, `Your ${NAME[victim.type]} on ${sq} was already under attack before this move, and ${f.san} didn't deal with it: ${reply} takes it.`);
      else if (t.has('allowed_fork')) add('tactics', 'bad', 'blunder_check', null, `After ${f.san}, ${reply} attacks two of your pieces at once (a fork).`);
      else if (victim && victim.color === side) add('tactics', 'bad', 'blunder_check', null, `After ${f.san} your ${NAME[victim.type]} on ${sq} can be taken: ${reply}.`);
      else add('tactics', 'bad', 'blunder_check', null, `It allows a tactic starting with ${reply}.`);
    }
    if (t.has('missed_mate')) add('tactics', 'bad', 'forcing_first', null, `You had a forced mate in ${best.mate}${bestSan ? `, starting with ${bestSan}` : ''}. Checks first!`);
    else if (t.has('missed_free_material')) add('tactics', 'bad', 'forcing_first', null, `${bestSan} simply won material: the piece on ${best.uci[0].slice(2, 4)} was not defended.`);
    else if (t.has('missed_fork')) add('tactics', 'bad', 'forcing_first', null, `${bestSan} was a fork, attacking two pieces at once.`);
    else if (t.has('missed_tactic') && !(endgame && best && /^([a-h]\d|K[a-h]\d)[+#]?$/.test(bestSan || ''))) add('tactics', 'bad', 'forcing_first', null, `There was a tactic: ${bestSan} wins material by force.`);
    if (t.has('missed_punish')) add('tactics', 'bad', 'punish', null, 'Your opponent had just made a mistake, and this move let them off the hook.');
  }
  // the move itself: what it saves or wins (good habits)
  const looseB = loose(B, side).map((p) => p.square), looseA = loose(A, side).map((p) => p.square);
  if (looseB.includes(from) && !looseA.includes(to)) add('tactics', 'ok', 'opponent_threat', 'Answer the threat', `It moves your ${NAME[piece]} out of danger.`);
  const saved = looseB.filter((s) => s !== from && !looseA.includes(s));
  if (saved.length) add('tactics', 'ok', 'opponent_threat', 'Answer the threat', `It protects your ${NAME[B.get(saved[0]).type]} on ${saved[0]}, which was under attack.`);
  if (f.captured && !A.isAttacked(to, opp)) add('tactics', 'ok', 'forcing_first', null, `It takes a ${NAME[f.captured]} for free.`);
  if (A.isCheckmate()) add('tactics', 'ok', 'forcing_first', null, 'Checkmate.');
  // a piece left loose by this move (not tagged by the engine: the static check)
  const newLoose = looseA.filter((s) => !looseB.includes(s) || s === to).filter((s) => !(s === to && f.captured && VAL[f.captured] >= VAL[piece]));
  if (played && newLoose.length && !out.some((x) => x.status === 'bad' && x.cat === 'tactics')) {
    const p = A.get(newLoose[0]);
    if (costly) add('tactics', 'bad', 'blunder_check', null, `After ${f.san} your ${NAME[p.type]} on ${newLoose[0]} is loose (${loose(A, side).find((x) => x.square === newLoose[0]).how}).`);
  }

  // ---------------- opening
  if (opening && !f.captured) {
    const und = undeveloped(B, side), ksq0 = kingSq(B, side);
    if ('nb'.includes(piece) && rk(from) === homeRank(side)) add('opening', 'ok', 'develop', null, `It develops your ${NAME[piece]}.`);
    if (f.castle) add('opening', 'ok', 'castle', null, 'It castles: your king is safe and your rook joins the game.');
    if (piece === 'p' && ['d4', 'e4', 'd5', 'e5', 'c4', 'c5', 'f4', 'f5'].includes(to) && 'cdef'.includes(from[0])) add('opening', 'ok', 'centre', null, `It puts a pawn on ${to}, fighting for the centre.`);
    {
      if (piece === 'q' && und.length >= 2 && !f.check) {
        const tempo = tempoOn(A, to, opp);
        if (played) add('opening', tempo ? 'bad' : soft, 'queen_early', null, `Your queen comes out with ${und.length} minor pieces still at home${tempo ? `, and ${tempo} would attack it while developing` : ''}.`);
      }
      const uncastled = !castled(ksq0, side) && castleRights(m.fenBefore, side);
      if ('nb'.includes(piece) && rk(from) !== homeRank(side) && (und.length >= 2 || (und.length && uncastled)) && !looseB.includes(from) && !f.check && played)
        add('opening', soft, 'develop', 'Don\'t move the same piece twice in the opening', `Your ${NAME[piece]} moves again while ${und.map((s) => `the ${NAME[B.get(s).type]} on ${s}`).join(', ')} ${und.length > 1 ? 'are' : 'is'} still at home${uncastled ? ' and your king hasn\'t castled' : ''}.`);
      if ('nb'.includes(piece) && rk(to) === homeRank(side) && rk(from) !== homeRank(side) && !looseB.includes(from) && played)
        add('opening', soft, 'develop', 'Don\'t undevelop', `Your ${NAME[piece]} goes back to ${to}, its starting rank.`);
      if (piece === 'p' && 'ah'.includes(from[0]) && und.length >= 2 && played)
        add('opening', soft, 'develop', null, `An edge-pawn move (${f.san}) while ${und.length} minor pieces are undeveloped.`);
      if (piece === 'k' && !f.castle && castleRights(m.fenBefore, side) && played)
        add('opening', soft, 'castle', null, 'Your king moves, so it can never castle.');
      if (piece === 'r' && rk(from) === homeRank(side) && 'ah'.includes(from[0]) && castleRights(m.fenBefore, side) && !castled(kingSq(B, side), side) && played)
        add('opening', soft, 'castle', null, 'This rook move gives up castling on that side.');
      if (played && !f.castle && best && best.uci[0] && /^O-O/.test(bestSan || '') && costly)
        add('opening', 'bad', 'castle', null, `Castling (${bestSan}) was the move: your king is still in the centre.`);
      if (piece === 'p' && ['f3', 'f6'].includes(to) && !castled(kingSq(B, side), side) && played)
        add('king', soft, 'king_safety', null, `${f.san} weakens the diagonal to your uncastled king (${side === 'w' ? 'e1-h4' : 'e8-h5'}) and takes the best square from your knight.`);
    }
  }

  // ---------------- king safety
  const ksq = kingSq(B, side);
  if (!endgame && piece === 'p' && !f.captured && castled(ksq, side) && hasQueen(B, opp) && Math.abs(fi(from) - fi(ksq)) <= 1 && Math.abs(rk(from) - rk(ksq)) <= 2 && played)
    add('king', soft, 'king_safety', 'Don\'t loosen the pawns in front of your king', `${f.san} moves a pawn from in front of your king on ${ksq}${openFile(A, from[0]) ? `, and the ${from[0]}-file is now open` : ''}.`);
  if (!endgame && piece === 'k' && !f.castle && hasQueen(B, opp) && played && !B.inCheck())
    add('king', soft, 'king_safety', null, `With their queen on the board, your king steps to ${to}.`);

  // ---------------- piece placement
  if (piece === 'n' && !f.captured) {
    if (isOutpost(grid(A), to, side)) add('pieces', 'ok', 'outpost', null, `Your knight lands on an outpost on ${to}: no enemy pawn can chase it away.`);
    else if ('ah'.includes(to[0]) && !'ah'.includes(from[0]) && !endgame && played) add('pieces', soft, 'rim_knight', null, `On ${to} your knight reaches only ${knightSquares(to)} squares (up to 8 in the centre).`);
  }
  if (piece === 'r' && openFile(A, to[0]) && !(openFile(B, from[0]) && from[0] === to[0]) && from[0] !== to[0]) add('pieces', 'ok', 'active_rook', 'Rooks belong on open files', `Your rook takes the open ${to[0]}-file.`);
  if (piece === 'r' && rk(to) === (side === 'w' ? 7 : 2) && rk(from) !== rk(to)) add('pieces', 'ok', 'active_rook', 'A rook on the 7th rank', `Your rook reaches the ${side === 'w' ? '7th' : '2nd'} rank, attacking pawns from the side.`);
  if (piece === 'p' && !f.captured && played) {
    const bishops = pieces(A, side).filter((p) => p.type === 'b');
    const blocked = A.get(`${to[0]}${rk(to) + (side === 'w' ? 1 : -1)}`);
    if (bishops.length === 1 && lightSq(bishops[0].square) === lightSq(to) && blocked && blocked.type === 'p' && blocked.color === opp && 'cdef'.includes(to[0]))
      add('pieces', soft, 'bad_bishop', null, `${to} is the same colour as your bishop on ${bishops[0].square}, and the pawn is now blocked there: it shuts in your own bishop.`);
  }

  // ---------------- pawn structure
  if (piece === 'p' || f.captured === 'p' || (f.captured && piece === 'p')) {
    const isoB = isolatedFiles(B, side), isoA = isolatedFiles(A, side), dblB = doubledFiles(B, side), dblA = doubledFiles(A, side);
    const newIso = isoA.filter((x) => !isoB.includes(x)), newDbl = dblA.filter((x) => !dblB.includes(x));
    if (played && (newIso.length || newDbl.length)) add('pawns', soft, 'pawn_structure', null,
      [newIso.length ? `it leaves you an isolated pawn on the ${newIso.join(', ')}-file` : '', newDbl.length ? `it doubles your pawns on the ${newDbl.join(', ')}-file` : ''].filter(Boolean).join(', and ').replace(/^./, (c) => c.toUpperCase()) + '.');
    const pB = passers(B, side), pA = passers(A, side);
    const newPass = pA.filter((s) => !pB.includes(s) && !(s === to && pB.includes(from)));
    if (newPass.length) add('pawns', 'ok', 'passed_pawn', 'Create a passed pawn', `You now have a passed pawn on ${newPass[0]}.`);
  }

  // ---------------- endgame
  if (endgame) {
    if (piece === 'p' && passers(B, side).includes(from)) add('endgame', 'ok', 'passed_pawn', null, `It pushes your passed pawn to ${to}.`);
    if (piece === 'k' && !f.castle) {
      const tp = passers(B, opp);
      if (tp.some((s) => dist(to, s) < dist(from, s))) add('endgame', 'ok', 'king_active', null, `Your king heads for their passed pawn on ${tp.find((s) => dist(to, s) < dist(from, s))}.`);
      else if (centreDist(to) < centreDist(from)) add('endgame', 'ok', 'king_active', null, 'Your king moves toward the centre.');
      else if (played && centreDist(to) > centreDist(from) && !B.inCheck()) add('endgame', soft, 'king_active', null, `Your king moves away from the centre, to ${to}.`);
    }
    if (piece === 'r') {
      const dir = side === 'w' ? 1 : -1;
      const behind = [...passers(A, side), ...passers(A, opp)].find((s) => s[0] === to[0] && (rk(s) - rk(to)) * (passers(A, side).includes(s) ? dir : -dir) > 0);
      if (behind) add('endgame', 'ok', 'active_rook', 'Rooks behind passed pawns', `Your rook gets behind the passed pawn on ${behind}.`);
    }
    if (played && costly && best && best.uci[0]) {
      const bf = facts(m.fenBefore, best.uci[0]);
      if (bf && bf.piece === 'p' && passers(B, side).includes(bf.from) && piece !== 'p') add('endgame', 'bad', 'passed_pawn', null, `${bestSan} pushed your passed pawn on ${bf.from}; you played something else.`);
      else if (bf && bf.piece === 'k' && bf.to !== to) {
        const tp = passers(B, opp), near = (sq) => (tp.length ? Math.min(...tp.map((s) => dist(sq, s))) : centreDist(sq));
        if (piece !== 'k' || near(bf.to) < near(to)) add('endgame', 'bad', 'king_active', null,
          `${bestSan} brought your king ${tp.length ? `toward their passed pawn on ${tp[0]}` : 'toward the centre'}; ${f.san} ${piece === 'k' ? 'doesn\'t' : 'leaves it out of play'}.`);
      }
    }
  }

  // ---------------- winning technique (trades)
  const diff = material(B, side) - material(B, opp);
  if (f.captured && f.captured !== 'p' && VAL[f.captured] === VAL[piece] && A.isAttacked(to, opp)) {
    if (diff >= 2) add('technique', 'ok', 'convert', 'Ahead? Trade pieces', 'You are ahead in material, and trading pieces brings you closer to a won endgame.');
    else if (diff <= -2 && played) add('technique', soft, 'convert', 'Behind? Avoid trades', 'You are behind in material: every trade makes their extra material count more.');
  }
  if (played && t.has('missed_win') && !t.has('missed_mate')) add('technique', 'bad', 'convert', null, `You were winning (${Math.round(m.winBefore)}%) and this let it slip to ${Math.round(m.winAfter)}%.`);

  // ---------------- clock
  if (played && m.cls && (m.cls === 'mistake' || m.cls === 'blunder')) {
    if (m.spent !== null && m.spent !== undefined && m.spent <= 2 && m.clockBefore >= 30)
      add('clock', 'bad', 'blunder_check', 'Slow down at critical moments', `You spent ${m.spent}s on this move with ${clockText(m.clockBefore)} on your clock.`);
    else if (t.has('time_pressure')) add('clock', 'bad', 'clock', null, `You had ${clockText(m.clockBefore)} left: time pressure.`);
  }
  return out;
}

function knightSquares(sq) {
  let n = 0;
  for (const [a, b] of [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]]) { const f = fi(sq) + a, r = rk(sq) + b; if (f >= 0 && f < 8 && r >= 1 && r <= 8) n++; }
  return n;
}
function clockText(s) { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

const ORDER = { bad: 0, bent: 1, ok: 2 };
export function principleCheck(m, uci = null) {
  const played = !uci || uci === m.uci;
  const f = facts(m.fenBefore, uci || m.uci);
  if (!f) return [];
  let items = check(m, f, played);
  if (!played) items = items.filter((x) => x.status === 'ok');
  // one line per principle and status
  const seen = new Set();
  items = items.filter((x) => { const k = x.status + x.key + x.title; if (seen.has(k)) return false; seen.add(k); return true; });
  return items.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
}

// The principles you broke across a game: [{ key, title, cat, plies: [..], lost: the costliest one }], costliest first.
export function brokenInGame(an) {
  const map = new Map();
  for (const m of an.moves) {
    if (!m.isMine) continue;
    let items; try { items = principleCheck(m); } catch { continue; }
    for (const x of items.filter((i) => i.status === 'bad')) {
      const k = x.title;
      const e = map.get(k) || { key: x.key, title: x.title, cat: x.cat, plies: [], lost: 0 };
      if (!e.plies.includes(m.ply)) { e.plies.push(m.ply); e.lost = Math.max(e.lost, m.drop); }
      map.set(k, e);
    }
  }
  return [...map.values()].sort((a, b) => b.lost - a.lost);
}
