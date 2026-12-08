// Game rating: an engine estimate of the rating you played at.
// Fitted on 8624 analysed rated Lichess blitz games (3325 players, ratings
// 500-3100, collected 2026-12-07). It combines accuracy, average
// centipawn loss and your error rate (blunders + half your mistakes per move, Lichess
// thresholds: 15/10 win% points) into one score. Only your own moves count.
// The score rises only slowly with rating and one game is noisy, so a single great game
// says less than it seems. Rather than reading off "the rating where this score is typical"
// (which turned one 85% game into 2400+), we ask "given this score, which rating most likely
// played it?": the average over ratings, weighted by how common each rating is on Lichess
// (prior ~1525 ± 330) and by how well the score fits it (mu = typical score at each rating,
// noise var = va + vc / your moves). Held-out check: one game is typically 229 points off,
// 10 games 211 off (it was 848 and 463 with the old mapping).
export const MODEL = { beta: [2936.1198, 7.6111, -455.4681, 26.4252],
  mu: [[550, 1436.22], [650, 1481.92], [750, 1555.4], [850, 1583.16], [950, 1595.05], [1050, 1603.76], [1150, 1619.27], [1250, 1654.37], [1350, 1654.37], [1450, 1654.37], [1550, 1668.63], [1650, 1701.84], [1750, 1741.8], [1850, 1757.79], [1950, 1766.59], [2050, 1784.59], [2150, 1814.86], [2250, 1856.6], [2350, 1883.05], [2450, 1915.09], [2550, 1929.8], [2650, 1957.36], [2750, 1992.78], [2850, 2045.67], [2950, 2073.26], [3050, 2131.76]],
  va: 41793, vc: 2066200, prior: [1525, 330],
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
function muAt(R) {
  const c = MODEL.mu;
  if (R <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) if (R <= c[i][0]) return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * (R - c[i - 1][0]) / (c[i][0] - c[i - 1][0]);
  return c[c.length - 1][1];
}
const GRID = []; for (let R = 400; R <= 3100; R += 10) GRID.push([R, muAt(R)]);
// Posterior over rating for one or more games: [[score, your moves], ...] -> { rating, sd }
export function posteriorRating(games) {
  const [pm, ps] = MODEL.prior;
  const lw = GRID.map(([R, mu]) => games.reduce((l, [s, mv]) => l - 0.5 * (s - mu) ** 2 / (MODEL.va + MODEL.vc / Math.max(8, mv)), -0.5 * ((R - pm) / ps) ** 2));
  const mx = Math.max(...lw), w = lw.map((x) => Math.exp(x - mx)), z = w.reduce((a, b) => a + b, 0);
  const mean = GRID.reduce((a, [R], i) => a + R * w[i], 0) / z;
  const sd = Math.sqrt(GRID.reduce((a, [R], i) => a + (R - mean) ** 2 * w[i], 0) / z);
  return { rating: mean, sd };
}
const r50 = (x) => Math.round(x / 50) * 50;
const myMoves = (an) => an.moves.filter((m) => m.isMine).length;
// One game: { rating, err, ... }
export function gameRating(an) {
  const s = gameScore(an); if (s === null) return null;
  const mv = myMoves(an), me = side(an.moves, true);
  const r = posteriorRating([[s, mv]]);
  return { rating: r50(r.rating), err: 229, sd: Math.round(r.sd), short: mv < 25, acc: an.accuracy, acpl: Math.round(me.acpl), blunders: me.blun, mistakes: me.mist, moves: mv };
}
// Several games (at least 5), combined: each game adds evidence, so the estimate moves
// further from the average player the more games agree.
export function formRating(ans) {
  const gs = ans.filter(Boolean).map((an) => [gameScore(an), an.moves ? myMoves(an) : 0]).filter(([s]) => s !== null);
  if (gs.length < 5) return null;
  const r = posteriorRating(gs);
  return { rating: r50(r.rating), games: gs.length, err: 211, sd: Math.round(r.sd) };
}
export const ratingText = (g) => (!g ? '–' : `~${g.rating}`);
