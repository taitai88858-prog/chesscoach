// Strategy and theory: which named pawn structure or theoretical endgame is on the board, and
// the standard plans for each side. Recognition is pure geometry (pawns and material), so it
// never invents moves; the plans are the textbook ideas for that structure, phrased for you.
import { Chess } from '../lib/chess.js';

const FILES = 'abcdefgh';
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const other = (c) => (c === 'w' ? 'b' : 'w');
const sqColour = (s) => ((FILES.indexOf(s[0]) + +s[1]) % 2 === 1 ? 'dark' : 'light');

function setup(fen) {
  const b = new Chess(fen), all = b.board().flat().filter(Boolean);
  const P = { w: new Set(), b: new Set() };
  for (const p of all) if (p.type === 'p') P[p.color].add(p.square);
  const pieces = (c) => all.filter((p) => p.color === c && !'pk'.includes(p.type));
  const king = (c) => all.find((p) => p.type === 'k' && p.color === c).square;
  return { b, all, P, pieces, king };
}
// does colour c have a pawn on the square named from ITS side (rank 1 = its back rank)?
// (ranks below are always counted from that side: d4 for White is d5 for Black, both "4")
const has = (P, c, file, relRank) => P[c].has(file + (c === 'w' ? relRank : 9 - relRank));
const noFile = (P, c, file) => ![...P[c]].some((s) => s[0] === file);
const material = (s, c) => s.all.filter((p) => p.color === c).reduce((t, p) => t + VAL[p.type], 0);

// ------------------------------------------------------------------ named pawn structures
// Each detector gets (s, c) and says whether side c "owns" the structure (the side whose pawns
// define it). Plans are written for the owner and for the other side.
const STRUCTURES = [
  {
    key: 'iqp', name: 'Isolated queen\'s pawn (IQP)', theme: 'middlegame',
    test: (s, c) => [4, 5].some((r) => has(s.P, c, 'd', r)) && noFile(s.P, c, 'c') && noFile(s.P, c, 'e'),
    idea: 'One side has a d-pawn with no c- or e-pawn beside it. It gives that side space and outposts, but the pawn itself can never be defended by another pawn.',
    owner: ['Play for activity and attack now, while there are pieces on the board: the IQP is strongest in the middlegame.',
      'Use the outposts beside the pawn (e5 and c5 for White, e4 and c4 for Black) for your knights.',
      'Avoid trades: every exchange brings you closer to an endgame where the pawn is just weak.',
      'The thematic break is pushing the pawn (d4-d5 / ...d5-d4) when your pieces are ready, to open lines.'],
    other: ['Blockade the square in front of the pawn with a piece; a knight there is ideal.',
      'Trade pieces, especially their attacking minor pieces, and head for an endgame.',
      'Pile up on the pawn later (rooks on the d-file); first neutralise their initiative.'],
  },
  {
    key: 'hanging', name: 'Hanging pawns', theme: 'middlegame',
    test: (s, c) => [4, 5].some((r) => has(s.P, c, 'c', r) && has(s.P, c, 'd', r)) && noFile(s.P, c, 'b') && noFile(s.P, c, 'e'),
    idea: 'A c- and d-pawn side by side with no pawns on the b- and e-files. Together they control a lot of central squares; once one advances, the other can become a target.',
    owner: ['Keep them side by side as long as possible, and support them with rooks on the c- and d-files.',
      'Advance one only to open lines for an attack or to win a concrete point, not because you are pushed.',
      'Use the space they give you to attack.'],
    other: ['Put pressure on them (rooks on the c- and d-files, a bishop aimed at them) to provoke one to advance.',
      'Once one advances, blockade the square in front of the pawn left behind and attack it.',
      'Trades usually help you: hanging pawns get weaker as the board empties.'],
  },
  {
    key: 'carlsbad', side: 'w', name: 'Carlsbad structure (Queen\'s Gambit Exchange)', theme: 'queensideAttack',
    test: (s, c) => { const o = other(c); return has(s.P, c, 'd', 4) && noFile(s.P, c, 'c') && has(s.P, o, 'd', 4) && has(s.P, o, 'c', 3) && noFile(s.P, o, 'e'); },
    idea: 'One side has d4 (and an e-pawn) against d5 and c6, with the c-file half-open for the first side. A classic queenside-versus-kingside structure.',
    owner: ['The minority attack: push your b-pawn (b4-b5, with the a-pawn if needed) to trade on c6 and leave them a weak pawn on c6 or d5.',
      'Put a rook on the c-file and a knight heading for c5 or e5.',
      'The other plan is a central push with f3 and e4, once your pieces are ready.'],
    other: ['Your counterplay is on the kingside: knight to e4, pieces toward their king, sometimes ...f5.',
      'Answer the minority attack with ...a5 or by preparing a recapture that keeps the c-pawn healthy.',
      'Use the e4 square: it is an outpost for your knight.'],
  },
  {
    key: 'maroczy', side: 'w', name: 'Maroczy bind', theme: 'middlegame',
    test: (s, c) => { const o = other(c); return has(s.P, c, 'c', 4) && has(s.P, c, 'e', 4) && noFile(s.P, c, 'd') && has(s.P, o, 'd', 3) && noFile(s.P, o, 'c'); },
    idea: 'Pawns on c4 and e4 (no d-pawn) clamp the d5 square against a pawn on d6. One side has space; the other is cramped but solid.',
    owner: ['Keep the bind: stop the freeing breaks ...b5 and ...d5 (a4 and pieces on d5 help).',
      'Use your extra space slowly: there is no need to hurry, they have few active ideas.',
      'Avoid trades that free them: the cramped side wants exchanges.'],
    other: ['Trade pieces: you are cramped, and every exchange gives your pieces more room.',
      'Prepare a freeing break: ...b5 or ...d5 (sometimes ...f5) to strike at the bind.',
      'Use the dark squares, especially d4 for a knight.'],
  },
  {
    key: 'french', side: 'w', name: 'French chain (advance centre)', theme: 'kingsideAttack',
    test: (s, c) => { const o = other(c); return has(s.P, c, 'd', 4) && has(s.P, c, 'e', 5) && has(s.P, o, 'd', 4) && has(s.P, o, 'e', 3); },
    idea: 'A locked pawn chain d4-e5 against d5-e6. Each side attacks where its pawns point, and the rule is: attack the base of the enemy chain.',
    owner: ['Your chain points to the kingside: that is where you attack (f4-f5, pieces toward their king).',
      'Keep d4 (the base of your chain) well protected: it is what they will hit with ...c5, ...Nc6 and ...Qb6.',
      'Their light-squared bishop is often bad, locked behind its own pawns: try to keep it that way.'],
    other: ['Attack the base of their chain: ...c5, then pile up on d4 (...Nc6, ...Qb6).',
      'The second break is ...f6, hitting the head of the chain at e5.',
      'Your play is on the queenside; your light-squared bishop is the problem piece, so trade it or get it outside the chain (...b6 and ...Ba6).'],
  },
  {
    key: 'kid', side: 'w', name: 'King\'s Indian chain (closed centre)', theme: 'kingsideAttack',
    test: (s, c) => { const o = other(c); return has(s.P, c, 'd', 5) && has(s.P, c, 'e', 4) && has(s.P, o, 'd', 3) && has(s.P, o, 'e', 4); },
    idea: 'A locked centre d5-e4 against d6-e5. The centre is closed, so the game is a race on the wings: each side attacks where its pawns point.',
    owner: ['Your chain points to the queenside: play c4-c5 (and b4) to open lines there, and attack the base of their chain at d6.',
      'You have more space in the centre; keep it closed while you break through on the queenside.'],
    other: ['Your chain points to the kingside: the plan is ...f5 (and later ...f4, ...g5-g4) to attack their king.',
      'Speed matters more than a pawn on the queenside: get your kingside attack going before their queenside play arrives.'],
  },
  {
    key: 'stonewall', name: 'Stonewall', theme: 'kingsideAttack',
    test: (s, c) => has(s.P, c, 'd', 4) && has(s.P, c, 'e', 3) && has(s.P, c, 'f', 4),
    idea: 'Pawns on d4, e3 and f4 (or d5, e6, f5 for Black): a solid wall that controls e5, but it leaves a hole on e4 and makes the bishop on the dark squares bad.',
    owner: ['Put a knight on the outpost in front of your wall (e5 for White, e4 for Black).',
      'Attack on the kingside: rook lift via the third rank, g4-g5 pawn storm.',
      'Your dark-squared bishop is locked behind your pawns: try to trade it.'],
    other: ['The square in front of their e-pawn (e4 against White, e5 against Black) is a hole: put a knight there.',
      'Trade off their good bishop and leave them with the bad one.',
      'Play in the centre and on the queenside (a pawn break with c-pawn), away from their attack.'],
  },
  {
    key: 'sicilian', side: 'w', name: 'Open Sicilian structure', theme: 'middlegame',
    test: (s, c) => { const o = other(c); return has(s.P, c, 'e', 4) && noFile(s.P, c, 'd') && noFile(s.P, o, 'c') && [2, 3].some((r) => has(s.P, o, 'd', r)) && [2, 3].some((r) => has(s.P, o, 'e', r)); },
    idea: 'One side has traded its d-pawn for the other\'s c-pawn. That side gets space and attacking chances; the other gets the half-open c-file and a solid central pawn majority.',
    owner: ['Use your space to attack the king: f4, f5 or a g4-g5 pawn storm are the standard ideas.',
      'The d5 square is a key outpost; a knight jump there is often strong.',
      'Watch for their sacrifice on c3 (rook for knight) that wrecks your queenside.'],
    other: ['Your play is on the c-file and the queenside: rook to c8, ...b5-b4 to chase their knight.',
      'The freeing break is ...d5: when it works, you are usually fine.',
      'Your central majority (d- and e-pawns) is a long-term asset in the endgame.'],
  },
];

// ------------------------------------------------------------------ endgame theory
function endgame(s, me, fen) {
  const o = other(me), mp = s.pieces(me), op = s.pieces(o);
  const total = mp.length + op.length;
  if (total > 4) return null;
  const types = (ps) => ps.map((p) => p.type).sort().join('');
  const mt = types(mp), ot = types(op), pm = s.P[me].size, po = s.P[o].size;
  const diff = material(s, me) - material(s, o);
  const out = { key: null, name: '', theory: [], tips: [], theme: 'endgame' };
  const ahead = diff >= 2, behind = diff <= -2;

  if (!mt && !ot) {
    out.key = 'pawn'; out.name = 'Pawn endgame'; out.theme = 'pawnEndgame';
    out.theory = ['King activity decides: the king is a strong piece now. Bring it to the centre and in front of the pawns.',
      'Opposition: when the kings stand facing each other with one square between them, the side that does NOT have to move holds the opposition and keeps its ground.',
      'Rule of the square: a passed pawn queens if the enemy king cannot step into the square drawn from the pawn to its queening rank.',
      'An outside passed pawn (far from the other pawns) wins: it drags the enemy king away while your king eats the rest.',
      'Count tempi before you trade into a pawn ending: one tempo is often the whole game.'];
    // rule of the square for lone passed pawns (no pieces on the board, so only kings can stop them)
    for (const c of [me, o]) {
      for (const sq of s.P[c]) {
        const f = FILES.indexOf(sq[0]), r = +sq[1];
        const blocked = c === 'w' ? [...s.P[other(c)]].some((x) => Math.abs(FILES.indexOf(x[0]) - f) <= 1 && +x[1] > r) : [...s.P[other(c)]].some((x) => Math.abs(FILES.indexOf(x[0]) - f) <= 1 && +x[1] < r);
        if (blocked) continue; // not passed
        const promo = c === 'w' ? 8 : 1, start = c === 'w' ? 2 : 7;
        const dist = Math.min(Math.abs(promo - r), Math.abs(promo - (r === start ? r + (c === 'w' ? 1 : -1) : r)));
        const k = s.king(other(c)), kd = Math.max(Math.abs(FILES.indexOf(k[0]) - f), Math.abs(+k[1] - promo));
        const defenderToMove = s.b.turn() !== c;
        // the king catches it if it can reach the queening square, or the square next to it and take the new queen
        const catches = kd <= dist + (defenderToMove ? 1 : 0);
        out.tips.push(c === me
          ? (catches ? `Your passed pawn on ${sq}: their king is inside the square and can catch it on its own. Support it with your king.` : `Your passed pawn on ${sq}: their king is outside the square, so by the rule of the square it cannot catch the pawn on its own. Count it out before pushing.`)
          : (catches ? `Their passed pawn on ${sq}: your king is inside the square and can catch it.` : `Their passed pawn on ${sq}: your king is outside the square and cannot catch it alone. Counter-attack or create your own passed pawn faster.`));
        if (out.tips.length >= 2) break;
      }
    }
  } else if (mt === 'r' && ot === 'r') {
    out.key = 'rook'; out.name = 'Rook endgame'; out.theme = 'rookEndgame';
    out.theory = ['Rook activity is worth about a pawn: an active rook attacking pawns beats a passive rook defending them.',
      'Tarrasch\'s rule: rooks belong behind passed pawns, your own and your opponent\'s.',
      'Cut the enemy king off: a rook on a file or rank between their king and the pawns is often decisive.',
      'Many rook endgames are drawn: four pawns against three on the same side usually is.'];
    if (pm === 1 && po === 0) out.tips.push('Rook and pawn against rook: if your king reaches the square in front of your pawn, win with the Lucena position: "build a bridge" by putting your rook on the fourth rank to block the checks.');
    if (po === 1 && pm === 0) out.tips.push('Rook against rook and pawn: hold the draw with the Philidor position. Keep your king in front of the pawn and your rook on your third rank (stopping their king coming forward); when the pawn advances, swing the rook back and check from behind.');
  } else if (mt === 'b' && ot === 'b') {
    const mb = mp[0].square, ob = op[0].square;
    if (sqColour(mb) !== sqColour(ob)) {
      out.key = 'ocb'; out.name = 'Opposite-coloured bishops'; out.theme = 'bishopEndgame';
      out.theory = ['These endgames are very drawish: even two pawns up can be a draw.',
        'To win you usually need two passed pawns far apart (at least two files between them), so one bishop cannot stop both.',
        'The defender blockades the pawns on the squares of their bishop\'s colour, and puts the king in front of the pawns.'];
      if (ahead) out.tips.push('You are ahead, but this is drawish: create a second passed pawn on the other wing.');
      if (behind) out.tips.push('You are behind, but this is drawish: blockade their pawns on your bishop\'s colour and you will usually hold.');
    } else {
      out.key = 'bishops'; out.name = 'Same-coloured bishops'; out.theme = 'bishopEndgame';
      out.theory = ['Put your pawns on the opposite colour to your bishop, so they cannot be attacked by the enemy bishop and your bishop stays free.',
        'King activity and a passed pawn decide most of these endings.'];
    }
  } else if ((mt === 'b' && ot === 'n') || (mt === 'n' && ot === 'b')) {
    out.key = 'bn'; out.name = 'Bishop against knight'; out.theme = 'endgame';
    const files = [...s.P.w, ...s.P.b].map((x) => x[0]);
    const both = files.some((f) => 'abc'.includes(f)) && files.some((f) => 'fgh'.includes(f));
    out.theory = ['With pawns on both wings the bishop is better: it can help on both sides at once, and the knight is slow.',
      'With all the pawns on one wing, or a locked structure, the knight is at least as good.',
      'The side with the bishop keeps its pawns on the opposite colour to it; the side with the knight looks for pawns fixed on the bishop\'s colour to attack.'];
    out.tips.push(both ? (mt === 'b' ? 'Pawns are on both wings: your bishop is the better piece here. Create play on both sides.' : 'Pawns are on both wings, which favours their bishop: try to keep the play on one wing and fix their pawns.')
      : (mt === 'n' ? 'The pawns are on one wing: your knight is fully as good as their bishop.' : 'The pawns are on one wing, so their knight is as good as your bishop: rely on your king.'));
  } else if (mt === 'n' && ot === 'n') {
    out.key = 'knights'; out.name = 'Knight endgame'; out.theme = 'knightEndgame';
    out.theory = ['Knight endgames are like pawn endgames: king activity and passed pawns decide, and an outside passed pawn is a big advantage.',
      'A knight struggles against a rook pawn and against far-apart passed pawns.'];
  } else if (mt === 'q' && ot === 'q') {
    out.key = 'queens'; out.name = 'Queen endgame'; out.theme = 'queenEndgame';
    out.theory = ['The passed pawn is everything: the further advanced, the better.',
      'King safety still matters: the defender looks for perpetual check, so keep your king sheltered (often in front of your own pawn).',
      'Centralise your queen: from the centre it both checks and defends.'];
  } else if ((mt === 'b' && !ot && pm && !po) || (ot === 'b' && !mt && po && !pm)) {
    const c = mt === 'b' ? me : o, bp = (mt === 'b' ? mp : op)[0].square;
    const files = [...new Set([...s.P[c]].map((x) => x[0]))];
    if (files.length === 1 && 'ah'.includes(files[0])) {
      const promo = files[0] + (c === 'w' ? 8 : 1);
      if (sqColour(promo) !== sqColour(bp)) {
        out.key = 'wrongrook'; out.name = 'Bishop and the wrong rook pawn'; out.theme = 'endgame';
        out.theory = [`The ${files[0]}-pawn queens on ${promo}, a ${sqColour(promo)} square, but the bishop runs on ${sqColour(bp)} squares and can never control it.`,
          'If the defending king reaches the corner in front of the pawn, it is a draw, however many rook pawns there are.'];
        out.tips.push(c === me ? `Keep their king out of the corner (${promo}) at all costs: once it gets there, it's a draw.` : `Run your king to the corner (${promo}): once you are there, it's a draw.`);
      }
    }
  }
  if (!out.key) {
    out.key = 'endgame'; out.name = 'Mixed-piece endgame'; out.theme = 'endgame';
    out.theory = ['Activate your king: in the endgame it is a fighting piece.', 'Passed pawns must be pushed (yours) or blockaded (theirs).'];
  }
  if (ahead) out.tips.push('You are ahead in material: trade pieces, not pawns. Every piece trade brings you closer to a simple win.');
  else if (behind) out.tips.push('You are behind in material: trade pawns, not pieces. Fewer pawns means more drawing chances.');
  return out;
}

// ------------------------------------------------------------------ the report
// fen: position; me: 'w' | 'b'. Returns { structure, endgame } (either may be null).
export function strategyReport(fen, me) {
  const s = setup(fen);
  const eg = endgame(s, me, fen);
  let structure = null;
  if (!eg || eg.key === 'queens') {
    for (const st of STRUCTURES) {
      // structures whose plans name White's usual moves are only recognised the usual way round
      const owner = [me, other(me)].find((c) => (!st.side || st.side === c) && st.test(s, c));
      if (!owner) continue;
      structure = { key: st.key, name: st.name, idea: st.idea, theme: st.theme, mine: owner === me,
        plans: owner === me ? st.owner : st.other, theirs: owner === me ? st.other : st.owner };
      break;
    }
  }
  return { structure, endgame: eg };
}

// For the study plan: one bucket key for a position (structure or endgame type, else the phase).
export function strategyKey(fen, me) {
  const r = strategyReport(fen, me);
  if (r.endgame) return { key: 'eg_' + r.endgame.key, name: r.endgame.name, theme: r.endgame.theme };
  if (r.structure) return { key: 'st_' + r.structure.key, name: r.structure.name, theme: r.structure.theme };
  return null;
}

export const STRUCTURE_NAMES = Object.fromEntries(STRUCTURES.map((x) => [x.key, x.name]));
