// "At your level": how quickly an engine advantage turns into a win depends on the players' rating.
//
// Fitted on 6,271 Lichess games with server analysis (blitz and rapid, ratings 500 to 2800):
// for each rating band, the score players actually got from positions with a given Stockfish
// eval, as P = 1 / (1 + exp(-k * cp)). Fitted k (90% bootstrap interval, by game):
//   500-699 0.00165 [0.00150, 0.00186]   600-999  ~0.00189      1000-2599 ~0.0023 (flat)
//   2600+   0.00290 [0.00270, 0.00304]
// Games that get analysed are messier than average, so every band runs low; the curve is used
// relative to the top band, which is anchored to the Lichess formula (k = 0.00368208).
import { LICHESS_K } from './analysis.js';

const CURVE = [[600, 0.57], [900, 0.66], [1100, 0.80], [2400, 0.84], [2700, 1.0]]; // Lichess rating -> share of LICHESS_K

export function levelK(rating) {
  const r = Math.max(CURVE[0][0], Math.min(CURVE[CURVE.length - 1][0], rating));
  for (let i = 1; i < CURVE.length; i++) {
    const [r1, f1] = CURVE[i], [r0, f0] = CURVE[i - 1];
    if (r <= r1) return LICHESS_K * (f0 + (f1 - f0) * (r - r0) / (r1 - r0));
  }
  return LICHESS_K;
}

// Chess.com blitz ratings run lower than Lichess: about 300 points at club level (this app's own
// user: Chess.com 703, Lichess 998), shrinking toward the top.
export function toLichessRating(cc) {
  const off = cc <= 1200 ? 300 : cc >= 2400 ? 0 : 300 * (2400 - cc) / 1200;
  return Math.round(cc + off);
}
