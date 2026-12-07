// Chess.com games, through Chess.com's free public API (api.chess.com/pub: no account, no key).
// Games are converted to the same shape as Lichess games, so the whole coach works on them:
// Stockfish on this phone, badges, strategy, chat. Chess.com has no public engine API; when a
// game was reviewed on Chess.com, its own accuracy numbers come along and are shown beside ours.
import { Chess } from '../lib/chess.js';

const PUB = 'https://api.chess.com/pub';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

async function get(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let r;
    try { r = await fetch(url, { headers: { Accept: 'application/json' } }); }
    catch { if (attempt === 2) throw new Error('No connection to Chess.com'); await new Promise((ok) => setTimeout(ok, 2000)); continue; }
    if (r.status === 404 || r.status === 410) return null;
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 5000)); continue; }
    if (!r.ok) throw new Error('Chess.com error ' + r.status);
    return r.json();
  }
  return null;
}

// "Modern-Defense-3.Nc3-Bg7-4.Nf3-Nc6" -> name, and how many plies the named line covers
export function openingFromUrl(url) {
  const slug = (url || '').split('/openings/')[1];
  if (!slug) return { name: '', ply: null };
  // "Indian-Game...3.e3-d5": the move list is glued to the name with "..."
  const toks = slug.replace(/([A-Za-z])\.\.\.(\d)/g, '$1-$2').split('-');
  const first = toks.findIndex((t) => /^\d+\.(\.\.)?/.test(t));
  const name = (first < 0 ? toks : toks.slice(0, first)).join(' ').replace(/\s+/g, ' ').trim();
  let ply = null;
  if (first >= 0) {
    let lastNo = 0, afterNumbered = 0, blackStart = false;
    for (const t of toks.slice(first)) {
      const m = t.match(/^(\d+)\.(\.\.)?/);
      if (m) { lastNo = +m[1]; blackStart = !!m[2]; afterNumbered = 0; } else afterNumbered++;
    }
    ply = blackStart ? lastNo * 2 : lastNo * 2 - 1 + Math.min(1, afterNumbered);
  }
  const line = first >= 0 ? toks.slice(first).join(' ') : '';
  return { name: line ? `${name}: ${line}` : name, ply };
}

const STATUS = { checkmated: 'mate', resigned: 'resign', timeout: 'outoftime', abandoned: 'timeout', agreed: 'draw', repetition: 'draw',
  stalemate: 'stalemate', insufficient: 'draw', '50move': 'draw', timevsinsufficient: 'draw' };

// Chess.com game JSON -> the Lichess-shaped game the coach uses. null for variants / odd starts.
export function convert(cg) {
  if (!cg || cg.rules !== 'chess' || !cg.pgn) return null;
  if (cg.initial_setup && cg.initial_setup !== START) return null;
  const c = new Chess();
  try { c.loadPgn(cg.pgn); } catch { return null; }
  const sans = c.history();
  if (!sans.length) return null;
  const clocks = [...cg.pgn.matchAll(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/g)].map((m) => Math.round((+m[1] * 3600 + +m[2] * 60 + +m[3]) * 100));
  const tc = String(cg.time_control || '');
  const [base, inc] = tc.includes('/') ? [null, null] : tc.split('+').map(Number);
  const id = 'c' + (cg.url || '').split('/').pop();
  const side = (p) => ({ user: { id: p.username.toLowerCase(), name: p.username }, rating: p.rating, result: p.result });
  const winner = cg.white.result === 'win' ? 'white' : cg.black.result === 'win' ? 'black' : undefined;
  const loserRes = winner ? cg[winner === 'white' ? 'black' : 'white'].result : cg.white.result;
  const op = openingFromUrl(cg.eco);
  const eco = (cg.pgn.match(/\[ECO "([^"]+)"\]/) || [])[1] || '';
  const t = (cg.end_time || 0) * 1000;
  return {
    id, source: 'chesscom', url: cg.url, rated: cg.rated, speed: cg.time_class,
    players: { white: side(cg.white), black: side(cg.black) }, winner, status: STATUS[loserRes] || loserRes || 'unknown',
    moves: sans.join(' '), clocks: clocks.length >= sans.length - 1 ? clocks.slice(0, sans.length) : undefined,
    clock: base ? { initial: base, increment: inc || 0 } : undefined,
    opening: op.name || eco ? { name: op.name, eco, ply: op.ply } : undefined,
    createdAt: t, lastMoveAt: t, accuracies: cg.accuracies || null,
  };
}

// A player's recent games, newest first, month by month. state: { months, i } from the last call.
export async function ccGames(name, state = null, want = 15) {
  if (!state) {
    const a = await get(`${PUB}/player/${encodeURIComponent(name.toLowerCase())}/games/archives`);
    if (!a) return null;
    state = { months: (a.archives || []).slice().reverse(), i: 0, buffer: [] };
  }
  const out = [];
  while (out.length < want) {
    if (!state.buffer.length) {
      if (state.i >= state.months.length) break;
      const m = await get(state.months[state.i++]);
      state.buffer = ((m && m.games) || []).slice().reverse(); // converted only when shown (PGN parsing is slow)
      continue;
    }
    const g = convert(state.buffer.shift());
    if (g) out.push(g);
  }
  return { games: out, state, done: !state.buffer.length && state.i >= state.months.length };
}

// Find one game by id (for links and reloads): look through the player's last few months.
export async function ccGame(name, id, months = 6) {
  const a = await get(`${PUB}/player/${encodeURIComponent(name.toLowerCase())}/games/archives`);
  if (!a) return null;
  for (const url of (a.archives || []).slice(-months).reverse()) {
    const m = await get(url);
    const hit = ((m && m.games) || []).find((g) => (g.url || '').endsWith('/' + id.replace(/^c/, '')));
    if (hit) return convert(hit);
  }
  return null;
}

export async function ccExists(name) {
  return !!(await get(`${PUB}/player/${encodeURIComponent(name.toLowerCase())}`));
}
