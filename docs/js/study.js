// Your study plan: where your winning chances actually go, across your saved reviews.
// Every error of yours (a move that cost 10% or more) is put in one bucket: the named pawn
// structure or endgame type on the board (strategy.js), else the phase. Errors are also split
// into tactical (a tactic was missed or allowed) and strategic (no tactic involved).
import { strategyKey } from './strategy.js';

const TACTICAL = new Set(['hanging_piece', 'missed_free_material', 'allowed_fork', 'missed_fork', 'allowed_pin', 'allowed_mate',
  'missed_mate', 'back_rank', 'missed_tactic', 'allowed_tactic']);

export const STUDY = {
  eg_pawn: { tip: 'Learn the opposition, the key squares in front of a pawn and the rule of the square. Pawn endgames are pure calculation: count every tempo.', theme: 'pawnEndgame' },
  eg_rook: { tip: 'Learn the Lucena (winning) and Philidor (drawing) positions. Keep your rook active, put it behind passed pawns, and cut off the enemy king.', theme: 'rookEndgame' },
  eg_ocb: { tip: 'Opposite-coloured bishops: the defender blockades on its bishop\'s colour; the attacker needs two passed pawns far apart.', theme: 'bishopEndgame' },
  eg_bishops: { tip: 'Bishop endgames: keep your pawns off your bishop\'s colour, activate your king, create a passed pawn.', theme: 'bishopEndgame' },
  eg_bn: { tip: 'Bishop against knight: pawns on both wings favour the bishop; a locked, one-wing position favours the knight.', theme: 'endgame' },
  eg_knights: { tip: 'Knight endgames play like pawn endgames: king activity and outside passed pawns decide.', theme: 'knightEndgame' },
  eg_queens: { tip: 'Queen endgames: push the passed pawn, centralise the queen and keep your king sheltered from perpetual check.', theme: 'queenEndgame' },
  eg_wrongrook: { tip: 'Bishop and the wrong rook pawn: if the defending king reaches the corner, it is a draw. Know it from both sides.', theme: 'endgame' },
  eg_endgame: { tip: 'Endgame basics: activate your king, push passed pawns, and when ahead trade pieces, not pawns.', theme: 'endgame' },
  st_iqp: { tip: 'Isolated queen\'s pawn: with it, attack and avoid trades; against it, blockade the square in front and trade pieces.', theme: 'middlegame' },
  st_hanging: { tip: 'Hanging pawns: keep them side by side and use them to attack; against them, provoke one forward and blockade.', theme: 'middlegame' },
  st_carlsbad: { tip: 'Carlsbad: the minority attack (b4-b5) for White, kingside play and the e4 outpost for Black.', theme: 'queensideAttack' },
  st_maroczy: { tip: 'Maroczy bind: the side with space stops ...b5 and ...d5; the cramped side trades pieces and prepares a break.', theme: 'middlegame' },
  st_french: { tip: 'French chain: attack the base of the enemy chain (...c5 against d4), and attack on the side your pawns point to.', theme: 'kingsideAttack' },
  st_kid: { tip: 'King\'s Indian chain: White breaks with c4-c5 on the queenside, Black storms with ...f5-f4 and ...g5 on the kingside.', theme: 'kingsideAttack' },
  st_stonewall: { tip: 'Stonewall: use the outpost in front of the wall and attack on the kingside; against it, take the hole on e4/e5.', theme: 'kingsideAttack' },
  st_sicilian: { tip: 'Open Sicilian: White attacks with f4/g4 and uses d5; Black uses the c-file, ...b5 and the ...d5 break.', theme: 'middlegame' },
  ph_opening: { tip: 'Opening: develop knights and bishops, castle, fight for the centre, and learn the first 6-8 moves of the two openings you play most.', theme: 'opening' },
  ph_middlegame: { tip: 'Middlegame: before each move, check what your opponent threatens and what is loose. Then pick a plan from the pawn structure.', theme: 'middlegame' },
  ph_endgame: { tip: 'Endgame: activate your king and push passed pawns.', theme: 'endgame' },
};
const PHASE_NAME = { opening: 'Opening', middlegame: 'Middlegame (no named structure)', endgame: 'Endgame with several pieces left' };

// reviews: [{ id, meta: { color }, an: { moves } }], your own games only.
export function studyPlan(reviews) {
  const buckets = new Map();
  let tactical = 0, strategic = 0, games = 0;
  for (const x of reviews) {
    if (!x.an || !x.an.moves) continue;
    games++;
    const me = x.meta.color[0];
    for (const m of x.an.moves) {
      if (!m.isMine || !m.cls) continue;
      let k = null;
      try { k = strategyKey(m.fenBefore, me); } catch { /* bad position: use the phase */ }
      if (!k) k = { key: 'ph_' + m.phase, name: PHASE_NAME[m.phase] || m.phase };
      const b = buckets.get(k.key) || { key: k.key, name: k.name, errors: 0, lost: 0, games: new Set(), worst: null };
      b.errors++; b.lost += m.drop; b.games.add(x.id);
      if (!b.worst || m.drop > b.worst.drop) b.worst = { id: x.id, ply: m.ply, drop: m.drop, san: m.san, moveNo: m.moveNo, color: m.color };
      buckets.set(k.key, b);
      if ((m.motifs || []).some((t) => TACTICAL.has(t))) tactical += m.drop; else strategic += m.drop;
    }
  }
  const list = [...buckets.values()].map((b) => ({ ...b, games: b.games.size, lost: Math.round(b.lost), ...(STUDY[b.key] || STUDY['ph_' + (b.key.split('_')[1] || 'middlegame')] || {}) }))
    .sort((a, b) => b.lost - a.lost);
  const total = tactical + strategic;
  return { games, buckets: list, tacticalShare: total ? Math.round(tactical / total * 100) : null };
}
