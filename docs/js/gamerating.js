// Game rating: an engine estimate of the rating you played at.
// Fitted on 8624 analysed rated Lichess blitz games (3325 players, ratings
// 500-3100, collected 2026-12-07). It combines accuracy, average
// centipawn loss and your error rate (blunders + half your mistakes per move, Lichess
// thresholds: 15/10 win% points) into one score, then maps the score to the rating at which it is
// typical. Only your own moves count, not your opponent's. Held-out check on players not used in the fit: one game
// is typically 558 points off; the median of 10 games is typically 259 off.
export const MODEL = { beta: [2936.1198, 7.6111, -455.4681, 26.4252], cal: [[550, 1416.76], [650, 1477.23], [750, 1544.68], [850, 1581.46], [950, 1587.9], [1050, 1602.29], [1150, 1608.37], [1250, 1640.08], [1350, 1641.35], [1450, 1641.35], [1550, 1655.13], [1650, 1682.92], [1750, 1720.9], [1850, 1736.34], [1950, 1748.08], [2050, 1768.08], [2150, 1793.07], [2250, 1840.11], [2350, 1860.58], [2450, 1894.55], [2550, 1902.59], [2650, 1928.24], [2750, 1952.97], [2850, 2006.45], [2950, 2034.24], [3050, 2116.85]], oneGameErr: 558, tenGameErr: 259,
  errByMoves: [[0, 700.0], [25, 580.0], [40, 490.0]], // [from your move count, typical error]
};
// Checked on 51 player-games analysed both by this app (quick strength) and by Lichess:
// accuracy correlates 0.98, centipawn loss 0.96, the final score 0.96, and the mean score
// differs by 6 points. So the app's numbers are used as they are.

const cpOfWin = (w) => { // inverse of the Lichess win% formula, clamped like ACPL
  const x = Math.max(-0.9999, Math.min(0.9999, (w - 50) / 50));
  return Math.max(-1000, Math.min(1000, Math.log((1 + x) / (1 - x)) / 0.00368208));
};
function side(moves, mine) {
  const ms = moves.filter((m) => m.isMine === mine).map((m) => (m.lichess ? { ...m, ...m.lichess } : m)); // always the Lichess scale
  if (!ms.length) return null;
  const loss = ms.map((m) => (m.cpLoss !== undefined ? m.cpLoss : Math.max(0, cpOfWin(m.winBefore) - cpOfWin(m.winAfter))));
  const n = (lo, hi) => ms.filter((m) => m.drop >= lo && m.drop < hi).length;
  return { moves: ms.length, acpl: loss.reduce((a, b) => a + b, 0) / ms.length, blun: n(15, 999), mist: n(10, 15), inacc: n(5, 10) };
}
// The score for one game (your side), or null if the game is too short to say anything.
export function gameScore(an) {
  if (!an || !an.moves || an.accuracy === null || an.accuracy === undefined) return null;
  const me = side(an.moves, true);
  if (!me || me.moves < 8) return null;
  const mv = me.moves, b = MODEL.beta;
  const f = [1, an.accuracy, Math.log1p(me.acpl), (me.blun + 0.5 * me.mist) / mv * 10];
  return f.reduce((s, x, i) => s + x * b[i], 0);
}
export function scoreToRating(score) {
  const c = MODEL.cal;
  if (score <= c[0][1]) return { rating: c[0][0], floor: true };
  for (let i = 1; i < c.length; i++) {
    if (score > c[i][1]) continue;
    const span = c[i][1] - c[i - 1][1];
    return { rating: span > 0 ? c[i - 1][0] + (c[i][0] - c[i - 1][0]) * (score - c[i - 1][1]) / span : (c[i - 1][0] + c[i][0]) / 2 };
  }
  return { rating: c[c.length - 1][0], ceiling: true };
}
const r50 = (x) => Math.round(x / 50) * 50;
// One game: { rating, floor, ceiling, err }
export function gameRating(an) {
  const s = gameScore(an); if (s === null) return null;
  const mv = an.moves.filter((m) => m.isMine).length;
  const err = MODEL.errByMoves.filter(([from]) => mv >= from).pop()[1];
  const me = side(an.moves, true);
  const r = scoreToRating(s); return { ...r, rating: r50(r.rating), err, short: mv < 25, acc: an.accuracy, acpl: Math.round(me.acpl), blunders: me.blun, mistakes: me.mist, moves: mv };
}
// Several games (at least 5): the median game score, so one fluke game can't skew it.
// Held-out check: 5 games typically within 343, 10 games within 259.
export function formRating(ans) {
  const ss = ans.map(gameScore).filter((x) => x !== null).sort((a, b) => a - b);
  if (ss.length < 5) return null;
  const mid = ss.length % 2 ? ss[(ss.length - 1) / 2] : (ss[ss.length / 2 - 1] + ss[ss.length / 2]) / 2;
  const r = scoreToRating(mid);
  return { ...r, rating: r50(r.rating), games: ss.length, err: ss.length >= 10 ? 259 : 343 };
}
// One game is too noisy for extreme claims: show at most "2400+" ("2000+" under 25 of your moves).
const CAP = (g) => (g.games ? 9999 : g.short ? 2000 : 2400);
export const ratingText = (g) => (!g ? '–' : g.rating > CAP(g) ? `${CAP(g)}+` : g.floor ? `<${g.rating + 50}` : g.ceiling ? `${g.rating - 50}+` : `~${g.rating}`);
