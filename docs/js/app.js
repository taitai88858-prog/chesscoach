// Chess Coach (phone): fetch your finished Lichess game, review it with Stockfish on
// the phone, and coach you on an interactive board: every move you try is judged and
// explained, and every position is explained (who's better and why, threats, plan).
import { Chessground } from '../lib/chessground.min.js';
import { Chess } from '../lib/chess.js';
import { Engine } from './engine.js';
import { analyseGame, judge, numbered, sanLine, winPct, phaseFor, relevel, relevelMove, setViewK, LICHESS_K } from './analysis.js';
import { levelK, toLichessRating } from './level.js';
import { explainMove, explainPosition, lessons, summary, fmtClock, PRINCIPLES, THEME_NAME, label, coachPrompt,
  nullMoveFen, evalText } from './coach.js';
import { gameRating, formRating, ratingText } from './gamerating.js';
import { moveBadge, BADGES, BADGE_ORDER, missedBrilliant } from './coach.js';
import { questions, answer, gameQuestions, gameAnswer, bridge, textHtml, chatContext, bestExplain, bestHtml, piecesCardHtml, strategyHtml } from './chat.js';
import { pieceReport } from './pieces.js';
import { pieceValues, moveValues, alternatives, continuation, pieceName, sacrifice, PNAME } from './values.js';
import { strategyReport } from './strategy.js';
import { studyPlan } from './study.js';
import { principleCheck, brokenInGame, CATS } from './principles.js';
import { ccGames, ccGame, ccExists } from './chesscom.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem('coach.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('coach.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const STRENGTH = { quick: { nodes: 120000, deep: 800000, live: 500000 }, thorough: { nodes: 400000, deep: 2500000, live: 1200000 } };
const strength = () => STRENGTH[LS.get('strength', 'quick')] || STRENGTH.quick;
// Judge moves at the player's level (default) or by the engine standard (Lichess win%).
// Coach level: 'me' (the player's rating in that game), a fixed level (a Lichess rating), or 'engine'.
const LEVELS = [['Beginner', 400], ['Novice', 600], ['Improving', 800], ['Club player', 1000], ['Intermediate', 1200],
  ['Strong club', 1500], ['Advanced', 1800], ['Expert', 2100]].map(([name, cc]) => ({ name, cc, li: toLichessRating(cc) }));
const levelSetting = () => { const v = String(LS.get('level', 'me')); return v === 'engine' || /^\d{3,4}$/.test(v) ? v : 'me'; };
const levelRating = (meta, id) => { const r = meta && meta.myRating; return r ? (String(id).startsWith('c') ? toLichessRating(r) : r) : null; };
const kFor = (meta, id) => {
  const v = levelSetting();
  if (v === 'engine') return LICHESS_K;
  if (v !== 'me') return levelK(+v);
  const r = levelRating(meta, id); return r ? levelK(r) : LICHESS_K;
};
const levelOptions = (auto = 'My rating (automatic)') => { const v = levelSetting();
  return [`<option value="me"${v === 'me' ? ' selected' : ''}>${esc(auto)}</option>`,
    ...LEVELS.map((l) => `<option value="${l.li}"${v === String(l.li) ? ' selected' : ''}>${esc(l.name)} · Chess.com ${l.cc} · Lichess ${l.li}</option>`),
    `<option value="engine"${v === 'engine' ? ' selected' : ''}>Engine (perfect play)</option>`].join(''); };
const lvCache = new Map();
function lvAn(x) { // a saved review, judged at its player's level
  const k = kFor(x.meta, x.id), key = `${x.id}:${x.savedAt || 0}:${k}`;
  if (!lvCache.has(key)) lvCache.set(key, relevel(x.an, k));
  return lvCache.get(key);
}

function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------------------------------------------------------------- storage (IndexedDB)
const db = {
  open() {
    return (this.p ||= new Promise((res, rej) => {
      const r = indexedDB.open('chess-coach', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('games', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }));
  },
  async tx(mode, fn) { const d = await this.open(); return new Promise((res, rej) => { const t = d.transaction('games', mode); const s = t.objectStore('games'); const r = fn(s); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); },
  get(id) { return this.tx('readonly', (s) => s.get(id)).catch(() => null); },
  put(o) { return this.tx('readwrite', (s) => s.put(o)).catch(() => null); },
  all() { return this.tx('readonly', (s) => s.getAll()).catch(() => []); },
};

// ---------------------------------------------------------------- Lichess
const API = 'https://lichess.org';
const GAME_Q = 'clocks=true&opening=true&division=true&evals=false';
async function lichess(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let r;
    try { r = await fetch(API + path, { headers: { Accept: 'application/json' } }); }
    catch { if (attempt === 2) throw new Error('No connection to Lichess'); await sleep(3000); continue; }
    if (r.status === 429) { toast('Lichess asked us to slow down. Retrying in a minute.'); await sleep(61000); continue; }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Lichess error ' + r.status);
    const txt = await r.text();
    return txt.trim() ? JSON.parse(txt) : null;
  }
  return null;
}
// A player's recent games (NDJSON: one game per line)
async function lichessGames(name, { max = 15, until } = {}) {
  const q = `max=${max}&${GAME_Q}&moves=true${until ? `&until=${until}` : ''}`;
  for (const path of [`/api/games/user/${encodeURIComponent(name)}?${q}`, `/games/export/${encodeURIComponent(name)}?${q}`]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try { r = await fetch(API + path, { headers: { Accept: 'application/x-ndjson' } }); } catch { break; }
      if (r.status === 429) { toast('Lichess asked us to slow down. Retrying in a minute.'); await sleep(61000); continue; }
      if (!r.ok) break;
      const txt = await r.text();
      try { return txt.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { break; }
    }
  }
  return null;
}
const gameCache = new Map(); // id -> game JSON fetched in a list (saves a request when you open it)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const finished = (g) => g && !['created', 'started'].includes(g.status);

function meta(g, user) {
  const me = (user || '').toLowerCase();
  const pid = (c) => ((g.players[c].user || {}).id || '').toLowerCase();
  const color = pid('white') === me ? 'white' : pid('black') === me ? 'black' : 'white';
  const spectator = pid('white') !== me && pid('black') !== me;
  const name = (p) => (p.user && p.user.name) || (p.aiLevel ? `Stockfish level ${p.aiLevel}` : 'Anonymous');
  const mine = g.players[color], opp = g.players[color === 'white' ? 'black' : 'white'];
  return { id: g.id, color, spectator, player: spectator ? name(g.players.white) : name(mine), opponent: name(opp),
    oppRating: opp.rating, myRating: mine.rating, ratingDiff: mine.ratingDiff,
    result: !g.winner ? 'draw' : g.winner === color ? 'win' : 'loss', status: g.status, speed: g.speed,
    tc: g.clock ? `${Math.round(g.clock.initial / 60)}+${g.clock.increment}` : g.source === 'chesscom' ? 'daily' : 'correspondence',
    opening: g.opening ? g.opening.name : '', eco: g.opening ? g.opening.eco : '', openingPly: g.opening ? g.opening.ply : null,
    playedAt: g.lastMoveAt || g.createdAt };
}

// ---------------------------------------------------------------- engine
let engine = null;
async function getEngine() {
  if (!engine) { engine = new Engine('engine/stockfish-19-lite-single.js'); await engine.init(); }
  return engine;
}
const cache = new Map(); // fen|multipv -> {nodes, lines}
async function lines(fen, multipv, nodes) {
  const k = fen + '|' + multipv, c = cache.get(k);
  if (c && c.nodes >= nodes) return c.lines;
  const e = await getEngine();
  const res = await e.analyse(fen, { multipv, nodes });
  cache.set(k, { nodes, lines: res });
  return res;
}

// Lichess cloud analysis: deep evaluations (often depth 40-60) of positions Lichess has stored,
// mostly openings. Free, no account. Scores come from White's side, so flip them to the side to move.
const cloudCache = new Map();
async function cloudLines(fen) {
  if (cloudCache.has(fen)) return cloudCache.get(fen);
  let out = null;
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(`https://lichess.org/api/cloud-eval?fen=${encodeURIComponent(fen)}&multiPv=3`, { signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) {
      const j = await r.json(), flip = fen.split(' ')[1] === 'b' ? -1 : 1;
      const ls = (j.pvs || []).map((p, i) => ({ multipv: i + 1, depth: j.depth, cp: p.mate === undefined ? p.cp * flip : null,
        mate: p.mate === undefined ? null : p.mate * flip, pv: p.moves.split(' ') })).filter((l) => l.pv.length);
      // only use it when it is deeper than the phone would get, and every move is legal here
      if (j.depth >= 25 && ls.length && ls.every((l) => { try { const c = new Chess(fen); return !!c.move({ from: l.pv[0].slice(0, 2), to: l.pv[0].slice(2, 4), promotion: l.pv[0][4] }); } catch { return false; } }))
        out = { depth: j.depth, lines: ls };
    }
  } catch { /* offline or not in the cloud: use the phone's engine */ }
  cloudCache.set(fen, out);
  return out;
}

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* not supported */ }
}

// ---------------------------------------------------------------- routing
const user = () => LS.get('user', '');            // Lichess username
const ccUser = () => LS.get('ccUser', '');        // Chess.com username
const isMe = (n) => !!n && [user(), ccUser()].some((u) => u && u.toLowerCase() === n.toLowerCase());
// which site's games the home screen shows
const source = () => { const s = LS.get('source', ''); return s === 'chesscom' && ccUser() ? 'chesscom' : s === 'lichess' && user() ? 'lichess' : user() ? 'lichess' : 'chesscom'; };
const meOn = (src) => (src === 'chesscom' ? ccUser() : user());
const SITE = { lichess: 'Lichess', chesscom: 'Chess.com' };
// Chess.com games have ids "c<number>" and live at #c-<number>; Lichess games at #g-<id>
const gameHash = (id, player) => (String(id).startsWith('c') ? `#c-${String(id).slice(1)}` : `#g-${id}`) + (player && !isMe(player) ? '/' + encodeURIComponent(player) : '');
function show(id) {
  for (const s of ['#setup', '#home', '#review']) $(s).classList.toggle('hidden', s !== id);
  document.body.classList.toggle('reviewing', id === '#review');
}
// Review tabs: the board stays put, the analysis switches. The tab you pick sticks as you move through the game.
let tab = 'move';
function setTab(t) {
  tab = t;
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  for (const p of document.querySelectorAll('.panels [data-panel]')) p.classList.toggle('on', p.dataset.panel === t);
  if (t === 'game' && R) drawGraph(R);
}
const MOVE_PANELS = ['#tMove', '#tPos', '#tPieces'];
const setPanels = (move, pos, pieces) => { for (const [id, h] of [['#tMove', move], ['#tPos', pos], ['#tPieces', pieces]]) if (h !== undefined) $(id).innerHTML = h; };
// iPhone: never leave the page zoomed or shifted sideways (it hides half the board).
const fitView = (() => {
  const vv = window.visualViewport, meta = document.querySelector('meta[name=viewport]');
  if (!vv || !meta) return () => {};
  const base = meta.content;
  let t = null;
  const unshift = () => { if (vv.scale <= 1.01 && (window.scrollX || vv.offsetLeft)) window.scrollTo(0, window.scrollY); };
  for (const ev of ['resize', 'scroll']) vv.addEventListener(ev, () => { clearTimeout(t); t = setTimeout(unshift, 200); });
  return () => { // snap back to 100%
    if (Math.abs(vv.scale - 1) < 0.01 && !window.scrollX && !vv.offsetLeft) return;
    meta.content = base + ', user-scalable=no';
    setTimeout(() => { meta.content = base; window.scrollTo(0, window.scrollY); }, 80);
  };
})();

async function route() {
  fitView();
  $('#userChip').textContent = [user(), ccUser()].filter(Boolean).join(' · ') || 'Set username';
  if (!user() && !ccUser()) { show('#setup'); $('#userInput').focus(); return; }
  const h = decodeURIComponent(location.hash);
  // #g-<lichess id> or #c-<chess.com number>, then /player if not you, then @ply to open a move
  const m = h.match(/^#(?:g-([A-Za-z0-9]{8})|c-(\d{4,15}))(?:\/([A-Za-z0-9_-]{2,30}))?(?:@(\d{1,3}))?$/);
  if (m) { clearTimeout(pollTimer); show('#review'); openReview(m[1] || 'c' + m[2], m[3] || (m[1] ? user() : ccUser()), m[4] ? +m[4] : null); return; }
  const p = h.match(/^#([pq])-([A-Za-z0-9_-]{2,30})$/); // p: Lichess player, q: Chess.com player
  const src = p ? (p[1] === 'q' ? 'chesscom' : 'lichess') : source();
  show('#home'); stopReview(); renderHome(p ? p[2] : meOn(src), src);
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- home
let pollTimer = null;
async function renderHome(player, src = source()) {
  clearTimeout(pollTimer);
  const sw = $('#srcSwitch');
  sw.innerHTML = ['lichess', 'chesscom'].map((k) => (meOn(k) ? `<button class="chip" data-src="${k}" aria-pressed="${k === src}">${SITE[k]}</button>`
    : `<button class="chip" data-add="${k}">+ ${SITE[k]}</button>`)).join('');
  for (const b of sw.querySelectorAll('[data-src]')) b.onclick = () => { LS.set('source', b.dataset.src); if (location.hash === '' || location.hash === '#') route(); else location.hash = '#'; };
  for (const b of sw.querySelectorAll('[data-add]')) b.onclick = () => { $('#userChip').click(); $(b.dataset.add === 'chesscom' ? '#ccInput' : '#userInput').focus(); };
  $('#autoReview').checked = LS.get('autoReview', true);
  $('#strength').value = LS.get('strength', 'quick');
  $('#level').innerHTML = levelOptions();
  renderBridge();
  const mine = player.toLowerCase() === meOn(src).toLowerCase();
  $('#latest').classList.toggle('hidden', !mine);
  $('#gamesTitle').textContent = mine ? `Your ${SITE[src]} games` : `${player}'s ${SITE[src]} games`;
  $('#playerBack').classList.toggle('hidden', mine);
  renderHistory();
  renderGames(player, false, src);
  if (mine) checkLatest(src);
}

let gamesState = null;
async function renderGames(player, more = false, src = 'lichess') {
  if (!more || !gamesState || gamesState.player !== player || gamesState.src !== src) gamesState = { player, src, games: [], done: false, cc: null };
  const st = gamesState, el = $('#games');
  if (!more) el.innerHTML = `<li class="muted small">Loading games from ${SITE[src]}…</li>`;
  $('#moreGames').classList.add('hidden');
  const last = st.games[st.games.length - 1];
  let got;
  if (src === 'chesscom') {
    let res = null; try { res = await ccGames(player, st.cc, 15); } catch { res = null; }
    if (gamesState !== st) return;
    got = res && res.games; if (res) { st.cc = res.state; st.done = res.done; }
  } else got = await lichessGames(player, { max: 15, until: last ? (last.createdAt - 1) : undefined });
  if (gamesState !== st) return;
  if (!got) { el.innerHTML = `<li class="muted small">Couldn't load ${esc(player)}'s games from ${SITE[src]}${src === 'chesscom' ? ' (check the username)' : ''}. Paste a game link above instead.</li>`; return; }
  const fresh = got.filter((g) => g.moves);
  st.games.push(...fresh);
  if (src !== 'chesscom') st.done = got.length < 15;
  for (const g of fresh) if (finished(g)) gameCache.set(g.id, g);
  const saved = new Map((await db.all()).filter((x) => x.an).map((x) => [x.id, x]));
  if (gamesState !== st) return;
  el.innerHTML = st.games.length ? st.games.map((g) => {
    const mt = meta(g, player), sv = saved.get(g.id), live = !finished(g);
    const href = gameHash(g.id, player);
    return `<li><a href="${live ? `https://lichess.org/${esc(g.id)}` : esc(href)}"><span class="res ${mt.result}">${live ? 'Playing' : esc(cap(mt.result))}</span> ${esc(mt.color === 'white' ? '♔' : '♚')} vs ${esc(mt.opponent)} <span class="muted">(${esc(mt.oppRating ?? '?')})</span>
      <div class="muted small">${esc(mt.opening || 'Unknown opening')} · ${esc(mt.tc)} · ${esc(ago(mt.playedAt))}</div></a>
      <span class="small ${sv ? '' : 'muted'}" style="text-align:right">${sv ? `${esc(sv.an.accuracy ?? '–')}%<br><span class="muted">${esc(ratingText(gameRating(sv.an)))}</span>${starsHtml(sv)}` : live ? '' : 'Review'}</span></li>`;
  }).join('') : `<li class="muted small">No games found for ${esc(player)}.</li>`;
  $('#moreGames').classList.toggle('hidden', st.done || !st.games.length);
}

async function checkLatest(src = source()) {
  const box = $('#latest');
  let g;
  const me = meOn(src), token = checkLatest.token = (checkLatest.token || 0) + 1; // a newer call (site switch) wins
  if (box.dataset.src !== src) { box.dataset.src = src; box.innerHTML = `<p class="muted" style="margin:0">Checking your latest ${SITE[src]} game…</p>`; }
  try {
    if (src === 'chesscom') { const res = await ccGames(me, null, 1); g = res && res.games[0]; if (g) gameCache.set(g.id, g); }
    else g = await lichess(`/api/user/${encodeURIComponent(me)}/current-game?${GAME_Q}`);
  } catch (e) { if (token === checkLatest.token) box.innerHTML = `<p style="margin:0">Couldn't reach ${SITE[src]}: ${esc(e.message)}</p>`; return; }
  if (token !== checkLatest.token) return;
  if (!g) { box.innerHTML = `<p style="margin:0">No games found for <b>${esc(me)}</b> on ${SITE[src]}.</p>`; return; }
  const mt = meta(g, me);
  if (!finished(g)) {
    box.innerHTML = `<h3>Game in progress vs ${esc(mt.opponent)}</h3><p class="muted small" style="margin:0">Keep this open: the review starts the moment your game ends.</p>`;
    if (!$('#home').classList.contains('hidden')) pollTimer = setTimeout(checkLatest, 5000);
    return;
  }
  const saved = await db.get(g.id);
  if (token !== checkLatest.token) return;
  const fresh = Date.now() - mt.playedAt < 3 * 3600 * 1000;
  box.innerHTML = `<div class="row" style="justify-content:space-between"><div><span class="res ${mt.result}">${esc(cap(mt.result))}</span> as ${esc(mt.color)} vs ${esc(mt.opponent)} (${esc(mt.oppRating ?? '?')})
    <div class="muted small">${esc(mt.opening)} · ${esc(mt.tc)} · ${esc(ago(mt.playedAt))}</div></div></div>
    <a class="btn primary" href="${esc(gameHash(g.id))}">${saved ? 'Open review' : 'Review this game'}</a>`;
  if (!saved && fresh && LS.get('autoReview', true) && !checkLatest.started?.has(g.id)) {
    (checkLatest.started ||= new Set()).add(g.id);
    location.hash = gameHash(g.id);
  }
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function ago(ms) { const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ms).toLocaleDateString(); }

// Your brilliant and great moves (and missed brilliancies) in a saved review, worked out once per review.
const starCache = new Map();
function stars(x) {
  const k = kFor(x.meta, x.id), key = x.id + ':' + (x.savedAt || 0) + ':' + k;
  if (starCache.has(key)) return starCache.get(key);
  const r = { brilliant: [], great: [], missed: 0 };
  try {
    for (const m of lvAn(x).moves) {
      if (!m.isMine) continue;
      const k = moveBadge(m, { book: !!(x.meta.openingPly && m.ply <= x.meta.openingPly) }).key;
      if (k === 'brilliant' || k === 'great') r[k].push(m);
      if (missedBrilliant(m)) r.missed++;
    }
  } catch { /* an old review without the move details */ }
  starCache.set(key, r);
  return r;
}
const starsHtml = (x) => { const s = stars(x), b = s.brilliant.length, g = s.great.length;
  return b || g ? `<br><span class="stars">${b ? `<span class="nag" style="background:${BADGES.brilliant.color}">!!</span>${b} ` : ''}${g ? `<span class="nag" style="background:${BADGES.great.color}">!</span>${g}` : ''}</span>` : ''; };

async function renderHistory() {
  const everything = (await db.all()).filter((x) => x.an).sort((a, b) => b.meta.playedAt - a.meta.playedAt);
  const isMine = (x) => !x.meta.spectator && (!x.meta.player || isMe(x.meta.player));
  const all = everything.filter(isMine);
  $('#savedCount').textContent = everything.length ? `(${everything.length})` : '';
  $('#history').innerHTML = everything.length ? everything.slice(0, 40).map((x) => `<li><a href="${esc(gameHash(x.id, x.meta.spectator || !isMine(x) ? x.meta.player || '' : null))}"><span class="res ${x.meta.result}">${esc(cap(x.meta.result))}</span> ${isMine(x) ? '' : esc(x.meta.player || '') + ' '}vs ${esc(x.meta.opponent)}
    <div class="muted small">${String(x.id).startsWith('c') ? 'Chess.com · ' : ''}${esc(x.meta.opening || '')} · ${esc(new Date(x.meta.playedAt).toLocaleDateString())}</div></a><span class="small" style="text-align:right">${esc(x.an.accuracy ?? '–')}%<br><span class="muted">${esc(ratingText(gameRating(x.an)))}</span>${starsHtml(x)}</span></li>`).join('')
    : '<li class="muted small">Reviews you run are saved here, on this phone.</li>';
  // principles that keep costing you points
  const count = {};
  for (const x of all) for (const { e } of lessons(lvAn(x))) if (e.principleKey) count[e.principleKey] = (count[e.principleKey] || 0) + 1;
  const top = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const last = all.slice(0, 10), form = formRating(last.map((x) => x.an));
  const avgOn = (cc) => { const r = last.filter((x) => x.meta.myRating && String(x.id).startsWith('c') === cc); return r.length ? Math.round(r.reduce((a, x) => a + x.meta.myRating, 0) / r.length / 10) * 10 : null; };
  const rl = avgOn(false), rc = avgOn(true);
  const avgR = rl || rc ? [rl ? `${rl} on Lichess` : '', rc ? `${rc} on Chess.com` : ''].filter(Boolean).join(', ') : null;
  const trend = form ? `<div class="card"><h3>Your form rating: ${esc(ratingText(form))}</h3>
    <p style="margin:0">Putting your last ${form.games} reviews together, you played like a <b>${esc(ratingText(form).replace('~', ''))}</b> player, usually accurate to about ±${form.err} (on the Lichess rating scale)${avgR ? `. Your rating in those games: about ${avgR}` : ''}.</p>
    <p class="small muted" style="margin:8px 0 0">Game by game: ${last.map((x) => esc(ratingText(gameRating(x.an)))).join(' · ')}</p></div>`
    : all.length ? `<p class="small muted">Review ${5 - Math.min(4, all.length)} more of your games to see your form rating: the engine's estimate of the level you play at.</p>` : '';
  const recent = all.slice(0, 30), st30 = recent.map((x) => ({ x, s: stars(x) }));
  const nB = st30.reduce((a, { s }) => a + s.brilliant.length, 0), nG = st30.reduce((a, { s }) => a + s.great.length, 0), nM = st30.reduce((a, { s }) => a + s.missed, 0);
  const shine = st30.flatMap(({ x, s }) => [...s.brilliant.map((m) => ({ x, m, k: 'brilliant' })), ...s.great.map((m) => ({ x, m, k: 'great' }))]).slice(0, 8);
  const best = recent.length ? `<div class="card"><h3>Your brilliant and great moves</h3>
    <div class="starsum">
      <span><span class="nag" style="background:${BADGES.brilliant.color}">!!</span><b>${nB}</b> brilliant</span>
      <span><span class="nag" style="background:${BADGES.great.color}">!</span><b>${nG}</b> great</span>
      <span class="muted"><span class="nag" style="background:${BADGES.brilliant.color};opacity:.55">!!</span>${nM} missed brilliancies</span></div>
    <p class="small muted" style="margin:0">In your last ${recent.length} reviewed game${recent.length === 1 ? '' : 's'} (Lichess and Chess.com). Brilliant: a good piece sacrifice. Great: the only move that keeps your advantage.${nM ? ' A missed brilliancy is a winning sacrifice you didn\'t play: open the game to see it.' : ''}</p>
    ${shine.length ? `<p class="small" style="margin:8px 0 0">${shine.map(({ x, m, k }) => `<a href="${esc(gameHash(x.id))}@${m.ply}"><span class="nag" style="background:${BADGES[k].color}">${esc(BADGES[k].sym)}</span>${esc(m.moveNo)}${m.color === 'white' ? '.' : '...'}${esc(m.san)}</a> <span class="muted">vs ${esc(x.meta.opponent)}</span>`).join(' · ')}</p>` : ''}</div>` : '';
  let plan = '';
  const sp = all.length >= 3 ? studyPlan(all.slice(0, 30).map((x) => ({ ...x, an: lvAn(x) }))) : null;
  if (sp && sp.buckets.length) {
    const tac = sp.tacticalShare;
    plan = `<h2>Your study plan</h2>
      <p style="margin:0 0 8px">From your last ${sp.games} reviewed games: ${tac !== null ? `<b>${tac}%</b> of the winning chances you gave away came from tactics (a tactic you missed or allowed), ${100 - tac}% from strategy and technique.` : ''}
      ${tac >= 60 ? ' Tactics first, then: 15 minutes of puzzles a day will move your rating faster than anything else. Then the topics below, in order.' : tac !== null ? ' Your errors are mostly strategic: the topics below are where your rating points are.' : ''}</p>
      ${sp.buckets.slice(0, 3).map((b, i) => `<div class="lesson"><h3>${i + 1}. ${esc(b.name)}</h3>
        <div class="small muted">${b.errors} error${b.errors === 1 ? '' : 's'} in ${b.games} game${b.games === 1 ? '' : 's'}, each costing you about ${Math.round(b.lost / b.errors)}% winning chances</div>
        <p>${esc(b.tip || '')}</p>
        <p class="small">${b.theme ? `<a href="https://lichess.org/training/${esc(b.theme)}">Practise: puzzles on this</a> · ` : ''}<a href="${esc(gameHash(b.worst.id))}@${b.worst.ply}">Your costliest moment: ${esc(b.worst.moveNo)}${b.worst.color === 'white' ? '.' : '...'}${esc(b.worst.san)} (−${Math.round(b.worst.drop)}%)</a></p></div>`).join('')}`;
  } else if (all.length) plan = `<p class="small muted">Review ${3 - all.length} more of your games to get your study plan: where your winning chances actually go.</p>`;
  $('#patterns').innerHTML = trend + best + plan + (top.length ? `<h2>Principles to work on</h2>` : '') + top.map(([k, n]) => {
    const p = PRINCIPLES[k];
    return `<div class="card"><h3>${esc(p.title)}</h3><p class="small muted" style="margin:0 0 6px">Key lesson in ${n} of your last ${Math.min(all.length, 30)} games</p>
      <p style="margin:0">${esc(p.rule)}</p><p class="small" style="margin:8px 0 0"><a href="https://lichess.org/training/${esc(p.theme)}">Practise: ${esc(THEME_NAME[p.theme] || p.theme)} puzzles</a></p></div>`;
  }).join('');
}

// ---------------------------------------------------------------- review
let R = null;
function stopReview() { if (R) { R.dead = true; R = null; } keepAwake(false); }

async function openReview(id, player, startPly = null) {
  if (R && R.id === id && R.player === player) { if (startPly !== null && R.fens) { goto(startPly); setTab('move'); } return; }
  stopReview();
  const st = R = { id, player, dead: false, ply: 0, variation: [], queue: [], token: 0, orientation: 'white', chat: [], startPly };
  $('#ghead').innerHTML = '<p class="muted">Loading game…</p>';
  $('#results').innerHTML = ''; $('#movesExtra').innerHTML = ''; $('#graph').innerHTML = ''; setPanels('', '', ''); $('#chat').innerHTML = '';
  const saved = await db.get(id);
  let g = (saved && saved.game) || gameCache.get(id);
  if (!g && id.startsWith('c')) {
    try { g = await ccGame(player, id); } catch (e) { $('#ghead').innerHTML = `<p>${esc(e.message)}</p>`; return; }
    if (!g) { $('#ghead').innerHTML = `<p>Game not found in ${esc(player)}'s Chess.com games of the last 6 months. Open it from the games list instead.</p>`; return; }
  } else if (!g) {
    try { g = await lichess(`/game/export/${id}?${GAME_Q}`); } catch (e) { $('#ghead').innerHTML = `<p>${esc(e.message)}</p>`; return; }
    if (!g) { $('#ghead').innerHTML = '<p>Game not found on Lichess.</p>'; return; }
  }
  if (st.dead) return;
  st.game = g; st.meta = meta(g, player);
  st.k = kFor(st.meta, id); setViewK(st.k);
  if (saved && saved.an && saved.meta && saved.meta.color !== st.meta.color) saved.an = null; // reviewed from the other side
  st.orientation = st.meta.color;
  const b = new Chess(); st.fens = [b.fen()]; st.ucis = []; st.sans = [];
  for (const san of (g.moves || '').split(' ').filter(Boolean)) { const m = b.move(san); st.ucis.push(m.from + m.to + (m.promotion || '')); st.sans.push(m.san); st.fens.push(b.fen()); }
  const mt = st.meta;
  $('#ghead').innerHTML = `<div>${mt.spectator ? `${esc(mt.player)} vs ${esc(mt.opponent)} · <span class="muted">coaching White's side</span>`
    : `${!isMe(player) ? esc(mt.player) + ': ' : ''}<span class="res ${mt.result}">${esc(cap(mt.result))}</span> as ${esc(mt.color)} (${esc(mt.myRating ?? '?')}${mt.ratingDiff ? `, <span class="${mt.ratingDiff > 0 ? 'up' : 'down'}">${mt.ratingDiff > 0 ? '+' : '−'}${Math.abs(mt.ratingDiff)}</span>` : ''}) vs ${esc(mt.opponent)} (${esc(mt.oppRating ?? '?')})`}</div>
    <div class="muted small">${esc(mt.opening)} · ${esc(mt.tc)} · ${g.source === 'chesscom' ? `<a href="${esc(g.url)}">Chess.com</a>` : `<a href="https://lichess.org/${esc(id)}${mt.color === 'black' ? '/black' : ''}">Lichess</a>`}</div>`;
  initBoard(st);
  st.ply = st.fens.length - 1;
  renderMoves(st);
  setTab('game');
  if (saved && saved.an) { st.raw = saved.an; st.an = relevel(st.raw, st.k); finishReview(st); goto(startPly ?? st.ply); if (startPly !== null) setTab('move'); return; }
  $('#results').innerHTML = '<p class="small muted">The game summary, key moments and your game rating appear here when the review finishes. You can already step through the moves.</p>';
  goto(st.ply);
  runAnalysis(st);
}

async function runAnalysis(st) {
  $('#prog').classList.remove('hidden');
  $('#progText').textContent = 'Starting Stockfish…';
  keepAwake(true);
  try { await getEngine(); } catch (e) { $('#progText').textContent = 'Stockfish failed to start: ' + e.message; return; }
  const t0 = Date.now(), s = strength();
  st.busy = true;
  try {
    st.raw = await analyseGame(st.game, st.meta.color, engine, {
      nodes: s.nodes, deepNodes: s.deep,
      onProgress: (done, total, partial, deep) => {
        if (st.dead) return;
        $('#progBar').style.width = `${Math.round((deep ? 0.85 + 0.15 * deep.deep / deep.of : 0.85 * done / total) * 100)}%`;
        $('#progText').textContent = deep ? `Double-checking your key moments (${deep.deep}/${deep.of})…` : `Analysing position ${done} of ${total}…`;
        if (partial && done % 8 === 0) { st.partial = relevel(partial(), st.k); drawGraph(st); }
      },
    });
  } catch (e) { $('#progText').textContent = 'Analysis failed: ' + e.message; st.busy = false; keepAwake(false); return; }
  st.busy = false; keepAwake(false);
  if (st.dead) return;
  st.an = relevel(st.raw, st.k);
  $('#prog').classList.add('hidden');
  const { pgn, ...gameLite } = st.game;
  await db.put({ id: st.id, meta: st.meta, game: gameLite, an: st.raw, savedAt: Date.now(), seconds: Math.round((Date.now() - t0) / 1000) });
  finishReview(st);
  const crit = st.an.criticalPly;
  goto(st.startPly ?? (crit || st.ply));
  setTab(st.startPly !== null ? 'move' : 'game');
}

// ---------------------------------------------------------------- board
function dests(fen) {
  const c = new Chess(fen), d = new Map();
  for (const m of c.moves({ verbose: true })) { if (!d.has(m.from)) d.set(m.from, []); d.get(m.from).push(m.to); }
  return d;
}
const turnColor = (fen) => (fen.split(' ')[1] === 'w' ? 'white' : 'black');

function initBoard(st) {
  $('#board').innerHTML = '';
  st.cg = Chessground($('#board'), {
    orientation: st.orientation, coordinates: true, animation: { duration: 150 },
    highlight: { lastMove: true, check: true }, premovable: { enabled: false },
    draggable: { showGhost: true }, drawable: { enabled: true, visible: true },
    movable: { free: false, showDests: true, events: { after: (o, d) => userMove(st, o, d) } },
  });
  $('#evalbar').classList.toggle('flipped', st.orientation === 'black');
}

function curFen(st) { return st.variation.length ? st.variation[st.variation.length - 1].fenAfter : st.fens[st.ply]; }

function goto(ply) {
  const st = R; if (!st) return;
  st.variation = []; st.queue = [];
  st.ply = Math.max(0, Math.min(st.fens.length - 1, ply));
  refresh(st);
}

function refresh(st) {
  const fen = curFen(st);
  const c = new Chess(fen);
  const last = st.variation.length ? st.variation[st.variation.length - 1].uci : st.ucis[st.ply - 1];
  st.cg.set({ fen, turnColor: turnColor(fen), check: c.inCheck(), lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : undefined,
    movable: { color: turnColor(fen), dests: dests(fen) } });
  $('#explore').classList.toggle('hidden', !st.variation.length);
  if (st.variation.length) $('#exploreText').textContent = 'Exploring: ' + numbered(st.fens[st.ply], st.variation.map((v) => v.san)) +
    (st.queue.length ? ` (▶ for the next move, ${st.queue.length} left)` : '');
  highlightMove(st);
  drawGraph(st);
  coachHere(st);
}

// The coach for the current board: judge the last move, explain the position.
async function coachHere(st) {
  const token = ++st.token;
  const fen = curFen(st);
  const gameMove = !st.variation.length && st.ply > 0 && st.an ? st.an.moves[st.ply - 1] : null;
  const varMove = st.variation.length ? st.variation[st.variation.length - 1] : null;
  // 1) immediate: stored analysis for game moves
  let moveCard = '';
  const key = fen + '|' + st.variation.length;
  if (st.chatKey !== key) { st.chatKey = key; st.chat = []; $('#chat').innerHTML = '<p class="small muted">Reading the position…</p>'; for (const id of MOVE_PANELS) $(id).scrollTop = 0; }
  if (gameMove) moveCard = moveHtml(gameMove, explainMove(gameMove), gameMove.isMine ? 'Your move' : 'Their move', badgeOf(st, gameMove));
  setBadge(st, gameMove, gameMove && badgeOf(st, gameMove));
  const bindBest = (mm) => { const btn = $('#tMove [data-best]'); if (btn && mm) btn.onclick = () => playLine(st, { fen: mm.fenBefore, ucis: mm.best[0].uci.slice(0, 8) }); };
  shapes(st, gameMove);
  const none = varMove ? '' : st.ply === 0 ? '<p class="muted">Starting position. Step forward with ▶, or pick a move in the Moves tab.</p>'
    : !st.an ? '<p class="small muted">The verdict on each move (and the best move) appears here when the game review finishes.</p>' : '';
  if (st.busy) {
    const wait = `<p class="small muted">${varMove ? 'Your move will be judged' : 'Live coaching starts'} when the game review finishes.</p>`;
    setPanels(moveCard ? moveCard + wait : none || wait, wait, wait);
    if (!varMove) { $('#chat').innerHTML = wait; }
    bindBest(gameMove);
    if (!varMove) return;
  } else {
    const reading = '<p class="small muted">Reading the position…</p>';
    setPanels((moveCard || none) + (varMove ? '<p class="small muted">Thinking about your move…</p>' : ''), reading, reading);
    bindBest(gameMove);
  }
  // 2) live: engine on this position (+ the move that led here, if you played it)
  const s = strength();
  try {
    if (varMove && !varMove.judged) {
      const before = await lines(varMove.fenBefore, 3, s.live);
      const after = await lines(varMove.fenAfter, 3, s.live);
      if (token !== st.token || R !== st) return;
      varMove.judged = relevelMove(judge({ fenBefore: varMove.fenBefore, uci: varMove.uci, infosBefore: before, infosAfter: after,
        phase: phaseFor(varMove.fenBefore, st.ply + st.variation.length), isMine: true }), null, st.k, st.an ? st.an.initial : null);
    }
    const cloud = +fen.split(' ')[5] <= 15 ? await cloudLines(fen) : null;
    const here = cloud ? cloud.lines : await lines(fen, 3, s.live);
    const nf = nullMoveFen(fen);
    const threat = nf ? (await lines(nf, 1, Math.round(s.live / 3)))[0] : null;
    if (token !== st.token || R !== st) return;
    const pos = explainPosition(fen, here, threat, st.meta.color[0]);
    if (pos.whiteWin !== undefined) $('#evalbar .fill').style.height = `${pos.whiteWin}%`;
    const vm = varMove && varMove.judged;
    if (vm) { shapes(st, vm); setBadge(st, vm, moveBadge(vm)); }
    let pr = null;
    try { pr = pieceReport(fen, st.meta.color[0], here[0] && here[0].pv, here.map((l) => l.pv[0])); } catch (err) { console.warn('pieces', err); }
    let sr = null;
    try { sr = strategyReport(fen, st.meta.color[0]); } catch (err) { console.warn('strategy', err); }
    setPanels((vm ? moveHtml(vm, explainMove(vm), varMove.fromLine ? 'Engine line' : 'You tried', moveBadge(vm)) : moveCard) || none,
      positionHtml(pos, here, fen, cloud), (strategyHtml(sr) + (pr ? piecesCardHtml(pr) : '') + valuesCardHtml(fen, st.meta.color[0])) || '<p class="small muted">No piece notes for this position.</p>');
    const warn = pos.threats.some((t) => /threatens|in check/.test(t));
    $('.tabs [data-tab="pos"]').innerHTML = warn ? 'Position <span class="warn" aria-label="threat">⚠</span>' : 'Position';
    bindBest(vm || gameMove);
    st.ctx = { fen, me: st.meta.color[0], here, threat, pos, pr, sr, m: vm || gameMove, rating: st.meta.myRating };
    renderChat(st);
  } catch (e) { if (token === st.token && R === st) $('#tPos').innerHTML = `<p class="small">Engine error: ${esc(e.message)}</p>`; }
}

function shapes(st, m) {
  const sh = [];
  if (m && m.best[0] && m.best[0].uci[0] !== m.uci && (m.cls || m.drop >= 3 || st.variation.length || m.isMine)) {
    const u = m.best[0].uci[0]; sh.push({ orig: u.slice(0, 2), dest: u.slice(2, 4), brush: 'green' });
  }
  if (m && m.cls && m.reply && m.reply.uci[0]) { const u = m.reply.uci[0]; sh.push({ orig: u.slice(0, 2), dest: u.slice(2, 4), brush: 'red' }); }
  st.cg.setAutoShapes(sh);
}

function userMove(st, orig, dest) {
  const fen = curFen(st), c = new Chess(fen);
  const piece = c.get(orig);
  const promo = piece && piece.type === 'p' && (dest[1] === '8' || dest[1] === '1') ? 'q' : undefined;
  let mv; try { mv = c.move({ from: orig, to: dest, promotion: promo }); } catch { refresh(st); return; }
  st.queue = [];
  st.variation.push({ uci: orig + dest + (promo || ''), san: mv.san, fenBefore: fen, fenAfter: c.fen() });
  refresh(st);
}

// The badge for a game move (book = still in the named opening) and the icon drawn on the board.
function badgeOf(st, m) {
  if (st.badges && !st.variation.length && m.ply && st.badges[m.ply - 1]) return st.badges[m.ply - 1];
  return moveBadge(m, { book: !!(st.meta.openingPly && m.ply && m.ply <= st.meta.openingPly) });
}
function setBadge(st, m, bd) { st.badge = m && bd ? { sq: m.uci.slice(2, 4), bd } : null; drawBadge(st); }
function drawBadge(st) {
  const el = $('#board'); el.querySelector('.mbadge')?.remove();
  if (!st.badge) return;
  const { sq, bd } = st.badge, f = 'abcdefgh'.indexOf(sq[0]), r = +sq[1];
  const col = st.orientation === 'white' ? f : 7 - f, row = st.orientation === 'white' ? 8 - r : r - 1, s = 7;
  const d = document.createElement('div');
  d.className = 'mbadge'; d.setAttribute('role', 'img'); d.setAttribute('aria-label', bd.label);
  d.style.left = `${Math.min(100 - s, (col + 1) * 12.5 - s * 0.7)}%`; d.style.top = `${Math.max(0, row * 12.5 - s * 0.3)}%`;
  d.innerHTML = `<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="46" fill="${bd.color}" stroke="#fff" stroke-width="7"/><text x="50" y="53" text-anchor="middle" dominant-baseline="central" font-size="${bd.sym.length > 1 ? 44 : 54}" font-weight="800" fill="#fff" font-family="-apple-system,system-ui,sans-serif">${esc(bd.sym)}</text></svg>`;
  el.appendChild(d);
}

// "Missed brilliancy" note for the Move tab
function mbHtml(m) {
  const mb = missedBrilliant(m);
  return mb ? `<p class="mbr"><span class="nag" style="background:${BADGES.brilliant.color}">!!</span><b>Missed brilliancy:</b> ${esc(mb.san)} was a sacrifice that works. It gives up ${m.isMine === false ? 'their' : 'your'} ${esc(mb.piece)} on ${esc(mb.square)}, and Stockfish rates it the best move (${esc(mb.win)}% instead of ${esc(Math.round(m.winAfter))}%).</p>` : '';
}

const TONE = { blunder: '✗ ', mistake: '✗ ', inaccuracy: '?! ', best: '★ ', good: '✓ ' };
function moveHtml(m, e, who, bd) {
  const p = e.principle;
  const showBest = m.isMine || who !== 'Their move'; // your game moves, and every move you try
  const bx = showBest ? bestExplain(m) : null;
  const best = bx ? bestHtml(bx, m) : '';
  const facts = bx && bx.isBest ? [] : e.facts; // the best-move box already says what it does
  let pc = '', mainShown = false;
  if (showBest) { const r = principlesHtml(m, e); pc = r.html; mainShown = r.covers; }
  const head = bd ? `<span class="nag" style="background:${bd.color}">${esc(bd.sym)}</span><b>${esc(m.deliveredMate ? 'Checkmate!' : bd.label)}</b>` : `<b>${TONE[e.tone] || ''}${esc(e.verdict)}</b>`;
  return `<div class="verdict ${e.tone}"><div class="vhead">${head} · ${esc(who)} ${esc(label(m))} <span class="muted">${esc(e.swing)}</span></div>
    ${bd && bd.why && !m.deliveredMate ? `<p><b>${esc(bd.why)}</b></p>` : ''}${mbHtml(m)}${facts.map((f) => `<p>${esc(f)}</p>`).join('')}
    ${best || (e.better ? `<p><b>Better:</b> ${esc(e.better)}</p>` : '')}
    ${pc}
    ${strategicHtml(m, who)}
    ${p && !mainShown ? `<div class="principle"><div class="k">Principle</div><b>${esc(p.title)}</b><p>${esc(p.rule)}</p>
      <details><summary>Why it works · how to spot it</summary><p>${esc(p.why)}</p><ol>${p.spot.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
      <p><a href="https://lichess.org/training/${esc(p.theme)}">Practise: ${esc(THEME_NAME[p.theme] || p.theme)} puzzles</a></p></details></div>` : ''}
    ${e.clock ? `<p class="small">${esc(e.clock)}</p>` : ''}</div>`;
}

// Strategy behind a move: how the pieces' worth changes (board-based values), why the
// other candidate moves fail and how the game goes on (both from stored Stockfish lines).
const vtxt = (x) => `≈${x.value.toFixed(1)}`;
const whyTxt = (x) => x.why.filter((w) => !/safe square|^attacked/.test(w)).slice(0, 2).join(', ');
const sign = (x) => (x > 0 ? '+' : x < 0 ? '−' : '±') + Math.abs(x).toFixed(1);
function strategicHtml(m, who) {
  let mv = null; try { mv = moveValues(m); } catch (err) { console.warn('values', err); }
  if (!mv) return '';
  const mine = who === 'Their move' ? 'their' : 'your', theirs = who === 'Their move' ? 'your' : 'their';
  const good = !m.cls, items = [];
  const mvd = mv.moved;
  if (mvd) {
    const a = mvd.p, b = mvd.q, w = whyTxt(b);
    const target = mv.theirs.find((x) => x.q.hanging && !x.p.hanging);
    const verb = mvd.d >= 0.25 ? 'gets better' : mvd.d <= -0.25 ? (good && (target || mv.captured) ? 'gives up a better square for a concrete reason' : 'gets worse') : 'stays about the same';
    const sq = (x, ww) => (x.mob !== null ? `${x.mob} safe square${x.mob === 1 ? '' : 's'}${ww ? `, ${ww}` : ''}` : ww);
    const pa = sq(a, a.why.filter((r) => !/safe square|^attacked/.test(r) && !b.why.includes(r)).slice(0, 2).join(', ')), pb = sq(b, w);
    items.push(`${cap(mine)} ${NAMEV[a.type]} ${verb}: ${a.square} ${vtxt(a)}${pa ? ` (${pa})` : ''} → ${b.square} ${vtxt(b)}${pb ? ` (${pb})` : ''}.${b.hanging ? ` Careful: there it is ${b.why[b.why.length - 1]}.` : ''}`);
  }
  if (mv.captured) items.push(`It takes ${theirs} ${pieceName(mv.captured.p)} (worth ${vtxt(mv.captured.p)} there).`);
  for (const [list, owner] of [[mv.mine, mine], [mv.theirs, theirs]]) for (const x of list) {
    const why = x.q.hanging && !x.p.hanging ? `now ${x.q.why[x.q.why.length - 1]}` : !x.q.hanging && x.p.hanging ? 'no longer loose' : `${x.p.mob ?? ''}${x.p.mob !== null ? ' → ' : ''}${x.q.mob ?? ''}${x.q.mob !== null ? ' safe squares' : ''}${whyTxt(x.q) ? `${x.q.mob !== null ? ', ' : ''}${whyTxt(x.q)}` : ''}`;
    items.push(`${cap(owner)} ${pieceName(x.p)}: ${vtxt(x.p)} → ${vtxt(x.q)}${why ? ` (${why})` : ''}.`);
  }
  const a = mv.act, dm = r1(a.meAfter - a.meBefore), dt = r1(a.themAfter - a.themBefore);
  const swing = r1(dm - dt);
  const verdict = swing >= 0.3 ? `${cap(mine)} pieces gained activity compared with ${theirs}s (${sign(swing)}).` : swing <= -0.3 ? `${cap(theirs)} pieces gained activity compared with ${mine}s (${sign(-swing)}).` : 'The balance of piece activity hardly changes.';
  const loose = (mvd && mvd.q.hanging) || mv.mine.some((x) => x.q.hanging && !x.p.hanging);
  const caveat = m.cls && loose ? 'But activity never pays for a loose piece: check what can be taken first.' : '';
  const alts = good && (m.isBest || m.drop < 2) ? alternatives(m) : [];
  const cont = good ? continuation(m) : null;
  let sac = null; try { sac = sacrifice(m); } catch (err) { console.warn('sacrifice', err); }
  const sacH = sac ? sacHtml(sac, m, mine, theirs) : '';
  if (!items.length && !alts.length && !cont && !sacH) return '';
  return `<div class="pcheck strat-move"><div class="k">${good ? 'The strategy' : 'What it changed on the board'} · ${esc(m.san)}</div>
    ${sacH}${items.length ? `<ul class="plist">${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <p class="small"><b>Piece activity</b>, compared with the textbook count: ${mine} pieces ${sign(a.meBefore)} → ${sign(a.meAfter)}, ${theirs === 'their' ? 'theirs' : 'yours'} ${sign(a.themBefore)} → ${sign(a.themAfter)}. ${esc(verdict)}${caveat ? ` <b>${esc(caveat)}</b>` : ''}</p>
    ${alts.length ? `<div class="small" style="margin-top:6px"><b>Why the other moves are worse</b> (Stockfish)</div><ul class="plist">${alts.map((x) => `<li>${esc(x.line)} → ${esc(x.win)}% for ${mine === 'your' ? 'you' : 'them'}</li>`).join('')}</ul>` : ''}
    ${cont ? `<p class="small"><b>How it goes on</b> (Stockfish): ${esc(cont)}</p>` : ''}
    <p class="small muted" style="margin:4px 0 0">Values are rough, from the board (safe squares, outposts, open files, passed pawns), not Stockfish: a rook is 5 on average, more when active.</p></div>`;
}
const SWAP = { you: 'they', they: 'you', your: 'their', their: 'your', yours: 'theirs', theirs: 'yours' };
const swapWho = (t) => t.replace(/\b(you|they|your|their|yours|theirs)\b/gi, (w) => { const r = SWAP[w.toLowerCase()]; return w[0] === w[0].toUpperCase() ? cap(r) : r; });
// Material given for something else, along Stockfish's line.
function sacHtml(x, m, mine, theirs) {
  const list = (ps, owner) => ps.map((p) => `${owner} ${PNAME[p.type]} on ${p.square}`).join(' and ');
  const tb = (ps) => ps.map((p) => ({ p: 1, n: 3, b: 3, r: 5, q: 9 })[p.type]).join('+');
  const forced = x.gave.some((p) => p.attacked);
  const you = mine === 'your' ? 'you' : 'they';
  const what = x.kind === 'exchange sacrifice' ? 'the exchange' : 'material';
  const title = forced ? `Giving up ${what}: ${list(x.gave, mine)} for ${list(x.got, theirs) || 'nothing'}`
    : `${cap(x.kind)}: ${list(x.gave, mine)} for ${list(x.got, theirs) || 'no material'}`;
  const pts = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(v % 1 ? 1 : 0)}`;
  const verdict = !m.cls && m.drop >= 5 ? `Stockfish says it's playable but costs a little: ${Math.round(m.winBefore)}% → ${Math.round(m.winAfter)}%.`
    : !m.cls ? `Stockfish says it's fine: ${Math.round(m.winBefore)}% → ${Math.round(m.winAfter)}% for ${mine === 'your' ? 'you' : 'them'}, so ${you} get enough back.`
    : `Stockfish says it isn't enough: ${Math.round(m.winBefore)}% → ${Math.round(m.winAfter)}%.`;
  return `<div class="sac"><p><b>${esc(title)}.</b> Stockfish expects ${esc(x.line)}.</p>
    ${forced ? `<p class="small">${esc(cap(list(x.gave.filter((p) => p.attacked), mine)))} was already attacked before this move.${x.saves.length ? ` ${x.saves[0].win - m.winAfter >= 5 ? 'Saving it was better' : 'Saving it scores about the same'}: ${esc(x.saves[0].line)} → ${esc(x.saves[0].win)}% (${esc(Math.round(m.winAfter))}% after ${esc(m.san)}).` : ''}</p>` : ''}
    <p class="small">Textbook count: ${esc(tb(x.got) || '0')} for ${esc(tb(x.gave))}, so ${esc(pts(x.net))}. Valued where they stood: ${esc(pts(x.real))}.</p>
    ${x.comp.length ? `<div class="small"><b>What ${you} get for it</b> (after ${esc(x.line.split(' ').slice(-1)[0])})</div><ul class="plist">${x.comp.map((c) => `<li>${esc(mine === 'your' ? c : swapWho(c))}</li>`).join('')}</ul>` : ''}
    <p class="small"><b>${esc(verdict)}</b></p></div>`;
}
const NAMEV = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const r1 = (x) => Math.round(x * 10) / 10;
// Strategy tab: every piece's value right now.
function valuesCardHtml(fen, me) {
  let V; try { V = pieceValues(fen); } catch { return ''; }
  const side = (c) => {
    const ps = V.pieces.filter((x) => x.color === c).sort((x, y) => y.base - x.base || y.value - x.value);
    const shown = ps.filter((x) => x.type !== 'p' || x.why.length), plain = ps.filter((x) => x.type === 'p' && !x.why.length);
    return shown.map((x) => `<tr class="${x.hanging ? 'hang' : ''}"><td>${esc(pieceName(x))}</td><td class="n">${x.value.toFixed(1)}</td><td class="n muted">${sign(r1(x.value - x.base))}</td><td class="small">${esc(x.why.join(', '))}</td></tr>`).join('')
      + (plain.length ? `<tr><td>${plain.length} other pawn${plain.length > 1 ? 's' : ''}</td><td class="n">1.0</td><td class="n muted">±0.0</td><td></td></tr>` : '');
  };
  const T = V.totals, o = me === 'w' ? 'b' : 'w';
  return `<div class="pos values"><div class="k">What your pieces are worth right now</div>
    <p style="margin:0 0 6px">Material: you ${T[me].material}, them ${T[o].material}. Counting where the pieces stand: you <b>${T[me].value.toFixed(1)}</b>, them <b>${T[o].value.toFixed(1)}</b>.</p>
    <details><summary>Piece by piece</summary>
    <table class="qtable vtable"><tr><th colspan="4">Yours</th></tr>${side(me)}<tr><th colspan="4">Theirs</th></tr>${side(o)}</table></details>
    <p class="small muted" style="margin:6px 0 0">Textbook value (pawn 1, knight 3, bishop 3, rook 5, queen 9) adjusted for safe squares and the square the piece stands on. Rough and from the board, not Stockfish. Red rows are loose: attacked and undefended, or attacked by a cheaper piece.</p></div>`;
}

// Principles your move followed and broke, and what the best move does right.
const PC_ICON = { bad: '✗', bent: '≈', ok: '✓' };
function pcItem(x) {
  const p = PRINCIPLES[x.key];
  const more = x.status === 'bad' && p ? `<details><summary>The principle · how to spot it</summary><p>${esc(p.rule)}</p><p class="small">${esc(p.why)}</p><ol>${p.spot.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <p><a href="https://lichess.org/training/${esc(p.theme)}">Practise: ${esc(THEME_NAME[p.theme] || p.theme)} puzzles</a></p></details>` : '';
  return `<li class="pc-${x.status}"><span class="pci">${PC_ICON[x.status]}</span><div><span class="pcat">${esc(CATS[x.cat] || x.cat)}</span> <b>${esc(x.title)}</b>
    ${x.status === 'bent' ? '<span class="small muted">(bent, but the engine says it costs nothing here)</span>' : ''}<div class="small">${esc(x.why)}</div>${more}</div></li>`;
}
function principlesHtml(m, e) {
  let mine = [], best = [];
  try { mine = principleCheck(m); } catch { mine = []; }
  const bu = m.best && m.best[0] && m.best[0].uci && m.best[0].uci[0];
  if (bu && bu !== m.uci && m.drop >= 3) { try { best = principleCheck(m, bu); } catch { best = []; } }
  const bad = mine.filter((x) => x.status === 'bad').slice(0, 4), bent = mine.filter((x) => x.status === 'bent').slice(0, 2), ok = mine.filter((x) => x.status === 'ok').slice(0, 3);
  const broke = [...bad, ...bent];
  if (!broke.length && !ok.length && !best.length) return { html: '', covers: false };
  const bestSan = m.best[0].san && m.best[0].san[0];
  return {
    covers: bad.some((x) => x.key === e.principleKey),
    html: `<div class="pcheck"><div class="k">Principles · ${esc(m.san)}</div>
      ${broke.length ? `<div class="small"><b>Broken</b></div><ul>${broke.map(pcItem).join('')}</ul>` : ''}
      ${ok.length ? `<div class="small" style="margin-top:6px"><b>${bad.length ? 'Followed (right idea, but see above)' : 'Followed'}</b></div><ul>${ok.map(pcItem).join('')}</ul>` : ''}
      ${best.length ? `<div class="k" style="margin-top:8px">What ${esc(bestSan)} does right</div><ul>${best.slice(0, 3).map(pcItem).join('')}</ul>` : ''}</div>`,
  };
}

function positionHtml(pos, here, fen, cloud) {
  const stm = fen.split(' ')[1];
  const ln = here.slice(0, 2).map((l) => `<div class="ln"><span class="ev">${esc(evalText(l, stm))}</span>${esc(numbered(fen, sanLine(fen, l.pv, 8)))}</div>`).join('');
  return `<div class="pos"><div class="k">What's going on</div><b>${esc(pos.headline)}</b>
    ${pos.threats.map((t) => (/threatens|in check/.test(t) ? `<div class="threat"><p>⚠ ${esc(t)}</p></div>` : `<p>💡 ${esc(t)}</p>`)).join('')}
    ${pos.plan ? `<p><b>Plan:</b> ${esc(pos.plan)}</p>` : ''}
    ${pos.principle ? `<p class="small"><b>Principle:</b> ${esc(pos.principle.title.replace(/[.?!]?$/, (x) => x || '.'))} ${esc(pos.principle.rule)}</p>` : ''}
    ${cloud ? `<div class="k" style="margin-top:10px">Main lines · Lichess cloud analysis, depth ${esc(cloud.depth)}</div>${ln}` : ''}
    <details><summary>Why (material, kings, pawns, loose pieces)</summary><ul>${[...pos.why, ...pos.loose].map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${cloud ? '' : ln}</details></div>`;
}

// ---------------------------------------------------------------- coach chat (in the app)
function renderChat(st) {
  const ctx = st.ctx; if (!ctx) return;
  const asked = new Set(st.chat.map((c) => c.id));
  const qs = questions(ctx).filter((q) => !asked.has(q.id));
  const b = bridge.get();
  $('#chat').innerHTML = `<div class="k">Ask the coach</div>
    <div class="log">${st.chat.map((c, i) => `<div class="q">${esc(c.q)}</div><div class="a" data-i="${i}">${c.html}${c.by ? `<div class="by">${esc(c.by)}</div>` : ''}</div>`).join('')}</div>
    <div class="chips">${qs.map((q) => `<button class="chip" data-q="${q.id}">${esc(q.text)}</button>`).join('')}</div>
    ${b ? `<form class="row askrow"><input type="text" placeholder="Ask Claude anything about this position" aria-label="Your question" enterkeyhint="send"><button class="primary" style="flex:none">Ask</button></form>`
      : '<p class="small muted" style="margin:8px 0 0">Answers come from Stockfish on this phone. Want free-text questions? See “Claude on your computer” in Settings.</p>'}`;
  for (const btn of $('#chat').querySelectorAll('[data-q]')) btn.onclick = () => {
    const q = qs.find((x) => x.id === btn.dataset.q);
    const a = answer(q.id, ctx);
    st.chat.push({ id: q.id, q: q.text, html: a.html, lines: a.lines });
    renderChat(st);
    $('#chat .log').lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  for (const el of $('#chat').querySelectorAll('.a')) {
    const c = st.chat[+el.dataset.i];
    for (const pb of el.querySelectorAll('[data-line]')) pb.onclick = () => playLine(st, c.lines[+pb.dataset.line]);
  }
  const f = $('#chat form');
  if (f) f.onsubmit = (ev) => { ev.preventDefault(); const v = f.querySelector('input').value.trim(); if (v) askClaude(st, v); };
}

async function askClaude(st, question) {
  const ctx = st.ctx, m = ctx.m, fen = ctx.fen;
  const context = chatContext(ctx, st.meta);
  const entry = { id: 'free' + st.chat.length, q: question, html: '<p class="muted">Claude is thinking on your computer… (10-60 s)</p>', lines: [] };
  st.chat.push(entry); renderChat(st);
  const key = st.chatKey;
  const known = [ctx.here.map((l) => sanLine(fen, l.pv, 10))];
  if (m) known.push([m.best.map((l) => l.san), m.reply ? [m.reply.san] : []].flat());
  try {
    const r = await bridge.ask({ question, context, fen, fenBefore: m ? m.fenBefore : null, lines: known.flat().filter((x) => x && x.length),
      history: st.chat.filter((c) => c.id.startsWith('free') && c !== entry && c.text).slice(-3).map((c) => ({ q: c.q, a: c.text })) });
    entry.text = r.answer; entry.html = textHtml(r.answer);
    entry.by = r.removed ? `Claude, on your computer. ${r.removed} unverified sentence(s) removed.` : 'Claude, on your computer. Moves checked against Stockfish lines.';
  } catch (e) {
    entry.html = `<p>Couldn't reach your coach server: ${esc(e.name === 'AbortError' ? 'it took too long' : e.message)}.</p><p class="small muted">Is your computer on, with <code>python3 coach.py serve</code> running?</p>`;
  }
  if (st.chatKey === key && R === st) renderChat(st);
}

// Play an engine line out on the board, one move at a time (▶ steps through it).
function playLine(st, line) {
  if (!line || !line.ucis.length) return;
  if (curFen(st) !== line.fen) {
    if (st.variation.length && st.variation[st.variation.length - 1].fenBefore === line.fen) st.variation.pop();
    else if (!st.variation.length && st.ply > 0 && st.fens[st.ply - 1] === line.fen) st.ply--;
    else { toast('That line starts from another position.'); return; }
  }
  st.queue = line.ucis.slice(1);
  pushMove(st, line.ucis[0], true);
}
function pushMove(st, uci, fromLine) {
  const fen = curFen(st), c = new Chess(fen);
  let mv; try { mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { st.queue = []; return; }
  st.variation.push({ uci, san: mv.san, fenBefore: fen, fenAfter: c.fen(), fromLine });
  refresh(st);
}

// ---------------------------------------------------------------- results
function finishReview(st) {
  const an = st.an, mt = st.meta, sm = summary(an, mt), ls = lessons(an);
  st.lessons = ls;
  st.badges = an.moves.map((m) => moveBadge(m, { book: !!(mt.openingPly && m.ply <= mt.openingPly) }));
  const cnt = (mine) => { const c = {}; an.moves.forEach((m, i) => { if (m.isMine === mine) c[st.badges[i].key] = (c[st.badges[i].key] || 0) + 1; }); return c; };
  const cMe = cnt(true), cOpp = cnt(false);
  const quality = `<h2>Move quality</h2><table class="qtable"><tr><th></th><th></th><th class="n">${mt.spectator ? 'White' : 'You'}</th><th class="n">${mt.spectator ? 'Black' : 'Them'}</th></tr>
    ${BADGE_ORDER.filter((k) => k === 'brilliant' || k === 'great' || cMe[k] || cOpp[k]).map((k) => `<tr><td><span class="nag" style="background:${BADGES[k].color}">${esc(BADGES[k].sym)}</span></td>
      <td><button data-badge="${k}">${esc(BADGES[k].label)}</button></td><td class="n">${cMe[k] || 0}</td><td class="n">${cOpp[k] || 0}</td></tr>`).join('')}</table>
    <p class="small muted" style="margin:4px 0 0">Tap a row to step through ${mt.spectator ? 'White' : 'your'} moves of that kind on the board.</p>`;
  // brilliancies: the ones you found, and the ones you missed
  const found = an.moves.filter((m, i) => m.isMine && st.badges[i].key === 'brilliant');
  const missed = an.moves.map((m) => (m.isMine ? { m, mb: missedBrilliant(m) } : null)).filter((x) => x && x.mb);
  const mn = (m) => `${m.moveNo}${m.color === 'white' ? '.' : '...'}`;
  const brill = found.length || missed.length ? `<div class="brill">
    ${found.map((m) => `<p><span class="nag" style="background:${BADGES.brilliant.color}">!!</span><b>Brilliant: ${esc(mn(m) + m.san)}!!</b> ${esc(st.badges[m.ply - 1].why)} <button class="chip primary" data-ply="${m.ply}">Show</button></p>`).join('')}
    ${missed.map(({ m, mb }) => `<p><span class="nag" style="background:${BADGES.brilliant.color};opacity:.55">!!</span><b>Missed brilliancy at move ${esc(m.moveNo)}:</b> ${esc(mn(m) + mb.san)} (giving up your ${esc(mb.piece)}) was best; you played ${esc(m.san)}. <button class="chip primary" data-ply="${m.ply}">Show</button></p>`).join('')}</div>` : '';
  let broke = []; try { broke = brokenInGame(an).slice(0, 6); } catch { broke = []; }
  const brokeHtml = broke.length ? `<h2>Principles ${mt.spectator ? 'White' : 'you'} broke</h2><table class="qtable ptable">
    ${broke.map((b, i) => `<tr><td><button data-broke="${i}" class="pbtn"><span class="pcat">${esc(CATS[b.cat] || b.cat)}</span><br>${esc(b.title)}</button></td><td class="n">${b.plies.length}×</td><td class="n muted" style="white-space:nowrap">worst −${Math.round(b.lost)}%</td></tr>`).join('')}</table>
    <p class="small muted" style="margin:4px 0 0">How many times, and the most winning chances one of those moves cost. Tap a row to step through the moves; the Move tab explains each one.</p>` : '';
  const gr = gameRating(an);
  const tiles = [['Game rating', ratingText(gr)], ['Accuracy', `${an.accuracy ?? '–'}%`], ['Errors', `${sm.counts.inaccuracy}·${sm.counts.mistake}·${sm.counts.blunder}`], ['Clock left', fmtClock(sm.endClock)]];
  const grNote = gr ? `<p class="small grnote">Engine game rating: in this game ${mt.spectator ? 'White' : 'you'} played like a <b>${esc(ratingText(gr).replace('~', ''))}</b> player${
    mt.myRating && !mt.spectator ? ` (your rating: ${esc(mt.myRating)})` : ''}, based on ${esc(gr.acc)}% accuracy, an average loss of ${esc(gr.acpl)} centipawns per move, and ${esc(gr.blunders)} blunder${gr.blunders === 1 ? '' : 's'} and ${esc(gr.mistakes)} mistake${gr.mistakes === 1 ? '' : 's'} (Lichess scale) in ${esc(gr.moves)} moves. ${gr.short ? '<b>Short game, so very rough.</b> ' : ''}<span class="muted">It weighs only the quality of your own moves (accuracy, centipawn loss, blunders and mistakes), calibrated on 8,600 analysed Lichess blitz games. One game says only a little, so the estimate starts from a typical Lichess player and moves as far as your moves justify: a great game nudges it up, it doesn't jump to 2400. Typically off by ±${gr.err}; your form rating on the home screen (from 5+ games) is steadier.</span></p>`
    : '<p class="small muted grnote">Game rating: not enough moves in this game to estimate.</p>';
  const acc = st.game.accuracies, oc = mt.color === 'white' ? 'black' : 'white';
  const ccAcc = acc && acc[mt.color] !== undefined ? `<p class="small">Chess.com's own Game Review: ${esc(Math.round(acc[mt.color] * 10) / 10)}% accuracy for ${mt.spectator ? 'White' : 'you'}, ${esc(Math.round(acc[oc] * 10) / 10)}% for ${esc(mt.spectator ? 'Black' : mt.opponent)} <span class="muted">(Chess.com uses its own accuracy formula, so the two numbers won't match)</span>.</p>` : '';
  const scale = st.game.source === 'chesscom' && gr ? '<p class="small muted">The game rating is on the Lichess scale. At club level Lichess ratings usually run higher than Chess.com ratings, so compare it with care.</p>' : '';
  const lv = levelSetting(), cc = String(st.id).startsWith('c'), lr = levelRating(mt, st.id), fixed = LEVELS.find((l) => String(l.li) === lv);
  const autoLabel = `${mt.spectator ? 'Player\'s' : 'My'} rating${mt.myRating ? ` (${cc ? 'Chess.com' : 'Lichess'} ${mt.myRating})` : ''}`;
  const levelWhy = lv === 'engine' ? 'Judged by the engine standard: perfect play, so every engine nuance counts.'
    : fixed ? `Judged as a coach for a ${fixed.name.toLowerCase()} (Chess.com ${fixed.cc}, Lichess ${fixed.li}): a move counts as a mistake when it costs the winning chances a player at that level really has.`
    : lr ? `Judged at ${mt.spectator ? 'this player\'s' : 'your'} level: by the winning chances players rated about ${Math.round(lr / 50) * 50} on Lichess really have from each position${cc ? ` (Chess.com ${mt.myRating} is about Lichess ${Math.round(lr / 50) * 50})` : ''}, like Chess.com's Game Review.`
    : 'No rating for this game, so the engine standard is used.';
  const levelNote = `<div class="levelpick"><label class="row"><b class="small" style="flex:none">Coach level</b><select id="levelPick" aria-label="Coach level">${levelOptions(autoLabel)}</select></label>
    <p class="small muted" style="margin:6px 0 0">${esc(levelWhy)} Higher levels are stricter. Accuracy and game rating don't change.</p></div>`;
  const phaseRows = ['opening', 'middlegame', 'endgame'].filter((p) => sm.phases[p]).map((p) => { const x = sm.phases[p];
    return `<tr><td>${p}</td><td class="n">${x.moves}</td><td class="n">${Math.round(x.spent)}s</td><td class="n">${x.errors}</td></tr>`; }).join('');
  $('#results').innerHTML = `
    <p class="headline"><b>${esc(sm.headline)}</b></p>
    <div class="tiles">${tiles.map(([k, v]) => `<div class="tile"><div class="v">${esc(v)}</div><div class="k">${esc(k)}</div></div>`).join('')}</div>${grNote}${scale}${ccAcc}${levelNote}
    ${quality}${brill}${brokeHtml}
    <h2>Key moments</h2>
    ${ls.length ? ls.map(({ m, e }, i) => `<div class="lesson ${m.cls || ''}"><h3>${i + 1}. ${esc(e.principle ? e.principle.title : e.verdict)}</h3>
      <div class="small muted">${esc(e.verdict)} · ${esc(label(m))} · ${esc(m.phase)} · ${esc(e.swing)}</div>
      ${e.facts.map((f) => `<p>${esc(f)}</p>`).join('')}${e.better ? `<p><b>Better:</b> ${esc(e.better)}</p>` : ''}
      ${e.principle ? `<p class="small">${esc(e.principle.rule)}</p>` : ''}
      <button class="chip primary" data-ply="${m.ply}">Show on board</button></div>`).join('') : '<p>No move cost you 10% or more. Clean game.</p>'}
    <div id="gameChat" class="chat"></div>`;
  $('#movesExtra').innerHTML = `
    <h2>Time</h2>
    <p class="small">You finished with ${esc(fmtClock(sm.endClock))} against ${esc(fmtClock(sm.oppEndClock))}. ${sm.timePressureMoves ? `${sm.timePressureMoves} moves under time pressure, ${sm.timePressureErrors} of them errors.` : ''}</p>
    <table><tr><th>Phase</th><th class="n">Moves</th><th class="n">Time</th><th class="n">Errors</th></tr>${phaseRows}</table>
    ${mt.opening ? `<h2>Opening</h2><p class="small">${esc(mt.opening)} (${esc(mt.eco)}). The named line ends after ${esc(Math.ceil((mt.openingPly || 0) / 2))} moves; from there you were on your own.</p>` : ''}
    <p class="small muted">${esc(an.depthNote || '')}. Every line shown comes from Stockfish on this phone.</p>`;
  for (const b of document.querySelectorAll('#results [data-ply]')) b.onclick = () => { goto(+b.dataset.ply); setTab('move'); };
  for (const b of document.querySelectorAll('#results [data-badge]')) b.onclick = () => { // next of your moves with this badge
    const plies = an.moves.map((m, i) => (m.isMine && st.badges[i].key === b.dataset.badge ? i + 1 : 0)).filter(Boolean);
    if (!plies.length) { toast(mt.spectator ? 'White has none of those.' : 'You have none of those in this game.'); return; }
    goto(plies.find((p) => p > st.ply) || plies[0]);
  };
  $('#levelPick').onchange = (e) => { // re-judge this game at the chosen level, right away
    LS.set('level', e.target.value); lvCache.clear();
    st.k = kFor(st.meta, st.id); setViewK(st.k); st.an = relevel(st.raw, st.k);
    const ply = st.ply; finishReview(st); goto(ply);
    toast('Coach level changed: this game is re-judged.');
  };
  for (const b of document.querySelectorAll('#results [data-broke]')) b.onclick = () => {
    const plies = broke[+b.dataset.broke].plies;
    goto(plies.find((p) => p > st.ply) || plies[0]); setTab('move');
  };
  st.gameChat = [];
  renderGameChat(st, { ls, sm, mt });
  renderMoves(st);
  drawGraph(st);
}

function renderGameChat(st, data) {
  const el = $('#gameChat'); if (!el) return;
  const asked = new Set(st.gameChat.map((c) => c.id));
  el.innerHTML = `<h2>Ask the coach about this game</h2><div class="log">${st.gameChat.map((c) => `<div class="q">${esc(c.q)}</div><div class="a">${c.html}</div>`).join('')}</div>
    <div class="chips">${gameQuestions().filter((q) => !asked.has(q.id)).map((q) => `<button class="chip" data-gq="${q.id}">${esc(q.text)}</button>`).join('')}</div>`;
  for (const b of el.querySelectorAll('[data-gq]')) b.onclick = async () => {
    const q = gameQuestions().find((x) => x.id === b.dataset.gq);
    st.gameChat.push({ id: q.id, q: q.text, html: gameAnswer(q.id, { ...data, history: await patternCounts() }) });
    renderGameChat(st, data);
  };
  for (const b of el.querySelectorAll('[data-ply]')) b.onclick = () => { goto(+b.dataset.ply); setTab('move'); };
}
async function patternCounts() {
  const all = (await db.all()).filter((x) => x.an && !x.meta.spectator && (!x.meta.player || isMe(x.meta.player)));
  const count = {};
  for (const x of all.slice(0, 30)) for (const { e } of lessons(x.an)) if (e.principleKey) count[e.principleKey] = (count[e.principleKey] || 0) + 1;
  return Object.entries(count).sort((a, b) => b[1] - a[1]);
}

function renderMoves(st) {
  const el = $('#moves'); if (!el) return;
  let h = '';
  for (let i = 0; i < st.sans.length; i += 2) {
    h += `<div class="no">${i / 2 + 1}.</div>`;
    for (const k of [i, i + 1]) {
      if (k >= st.sans.length) { h += '<div></div>'; continue; }
      const m = st.an && st.an.moves[k];
      const bd = st.badges && st.badges[k];
      const dot = bd && ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'].includes(bd.key) ? `<span class="nagt" style="color:${bd.color}">${esc(bd.sym)}</span>`
        : m && m.isMine && m.cls ? `<span class="dot d-${m.cls}"></span>` : '';
      h += `<button data-ply="${k + 1}">${esc(st.sans[k])}${dot}</button>`;
    }
  }
  el.innerHTML = h;
  for (const b of el.querySelectorAll('button')) b.onclick = () => goto(+b.dataset.ply);
  highlightMove(st);
}
function highlightMove(st) {
  for (const b of document.querySelectorAll('#moves button')) b.classList.toggle('cur', +b.dataset.ply === st.ply && !st.variation.length);
  // eval bar
  const an = st.an || st.partial;
  const w = an && an.whiteWins[st.ply];
  if (w !== null && w !== undefined && !st.variation.length) $('#evalbar .fill').style.height = `${w}%`;
}

function drawGraph(st) {
  const el = $('#graph'); const an = st.an || st.partial;
  if (!el || !an) return;
  const W = el.clientWidth || 340, H = el.clientHeight || 150, L = 36, Rr = 6, T = 14, B = 18;
  const mine = an.whiteWins.map((w) => (w === null ? null : st.meta.color === 'white' ? w : 100 - w));
  const n = Math.max(1, st.fens.length - 1);
  const x = (i) => L + (W - L - Rr) * (i / n), y = (v) => T + (H - T - B) * (1 - v / 100);
  const pts = mine.map((v, i) => (v === null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean);
  let marks = '', lastLx = -99;
  for (const m of (st.an || an).moves) if (m.isMine && m.cls) {
    const cx = x(m.ply), cy = y(mine[m.ply]);
    marks += `<circle cx="${cx}" cy="${cy}" r="5" fill="var(--${m.cls})" stroke="var(--bg)" stroke-width="2"/>`;
    if (cx - lastLx >= 22) { marks += `<text x="${cx}" y="${Math.max(cy - 8, T)}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--ink)">${m.moveNo}</text>`; lastLx = cx; }
  }
  const grid = [0, 50, 100].map((v) => `<line x1="${L}" x2="${W - Rr}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" ${v === 50 ? 'stroke-dasharray="4 4"' : ''}/><text x="${L - 4}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${v}%</text>`).join('');
  const area = pts.length ? `<path d="M${x(0)},${y(50)} L${pts.join(' L')} L${x(pts.length - 1)},${y(50)} Z" fill="var(--series-fill)"/>` : '';
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Your winning chances by move">${grid}${area}
    <polyline points="${pts.join(' ')}" fill="none" stroke="var(--series)" stroke-width="2" stroke-linejoin="round"/>${marks}
    <line x1="${x(st.ply)}" x2="${x(st.ply)}" y1="${T}" y2="${H - B}" stroke="var(--muted)" stroke-width="1"/>
    <rect id="ghit" x="${L}" y="0" width="${W - L - Rr}" height="${H}" fill="transparent"/></svg>`;
  el.querySelector('#ghit').onclick = (ev) => { const r = el.getBoundingClientRect(); goto(Math.round(((ev.clientX - r.left) * W / r.width - L) / (W - L - Rr) * n)); };
}
new ResizeObserver(() => { if (R) drawGraph(R); }).observe(document.body);

// ---------------------------------------------------------------- Claude on your own computer (optional)
function renderBridge() {
  const b = bridge.get();
  $('#bridgeOn').classList.toggle('hidden', !b);
  $('#bridgeForm').classList.toggle('hidden', !!b);
  if (b) $('#bridgeUrl').textContent = b.url;
}

// ---------------------------------------------------------------- controls & setup
function bindUI() {
  $('#setupForm').onsubmit = async (e) => {
    e.preventDefault();
    const v = $('#userInput').value.trim(), c = $('#ccInput').value.trim(), ok = (x) => /^[A-Za-z0-9_-]{2,30}$/.test(x);
    if (!v && !c) { toast('Enter a Lichess or a Chess.com username (or both).'); return; }
    if (v && !ok(v)) { toast('That doesn\'t look like a Lichess username.'); return; }
    if (c && !ok(c)) { toast('That doesn\'t look like a Chess.com username.'); return; }
    if (c && c.toLowerCase() !== ccUser().toLowerCase()) { let found = true; try { found = await ccExists(c); } catch { /* offline: keep it */ } if (!found) { toast('Chess.com doesn\'t know that username.'); return; } }
    LS.set('user', v); LS.set('ccUser', c);
    if (c && !v) LS.set('source', 'chesscom');
    if (location.hash === '' || location.hash === '#') route(); else location.hash = '#';
  };
  $('#userChip').onclick = () => { $('#userInput').value = user(); $('#ccInput').value = ccUser(); show('#setup'); };
  $('#linkForm').onsubmit = (e) => {
    e.preventDefault();
    const cc = $('#linkInput').value.trim().match(/chess\.com\/(?:game\/(?:live\/|daily\/)?|live\/game\/|daily\/game\/|analysis\/game\/(?:live|daily)\/)(\d{4,15})/);
    if (cc) { if (!ccUser()) { toast('Add your Chess.com username first: the game is looked up in your Chess.com games.'); return; } location.hash = '#c-' + cc[1]; return; }
    const m = $('#linkInput').value.trim().match(/(?:lichess\.org\/)?([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?(?:\/(?:white|black))?\/?(?:#\d+)?$/); if (m) location.hash = '#g-' + m[1]; else toast('Paste a lichess.org or chess.com game link.');
  };
  $('#bridgeForm').onsubmit = async (e) => {
    e.preventDefault();
    const url = $('#bridgeUrlIn').value.trim(), token = $('#bridgeTokenIn').value.trim();
    if (!/^https:\/\//.test(url)) { toast('The address must start with https:// (see the README).'); return; }
    try { await bridge.ping(url, token); bridge.set({ url, token }); toast('Connected to Claude on your computer.'); renderBridge(); }
    catch (err) { toast('Could not connect: ' + (err.message === 'Load failed' || err.message === 'Failed to fetch' ? 'computer not reachable' : err.message), 6000); }
  };
  $('#bridgeOff').onclick = () => { bridge.set(null); renderBridge(); };
  $('#playerForm').onsubmit = (e) => { e.preventDefault(); const v = $('#playerInput').value.trim(); if (!/^[A-Za-z0-9_-]{2,30}$/.test(v)) { toast('That doesn\'t look like a username.'); return; } $('#playerInput').value = ''; location.hash = (gamesState && gamesState.src === 'chesscom' ? '#q-' : '#p-') + v; };
  $('#moreGames').onclick = () => gamesState && renderGames(gamesState.player, true, gamesState.src);
  $('#autoReview').onchange = (e) => LS.set('autoReview', e.target.checked);
  $('#strength').onchange = (e) => LS.set('strength', e.target.value);
  $('#level').onchange = (e) => { LS.set('level', e.target.value); lvCache.clear(); renderHistory(); };
  $('#bFirst').onclick = () => goto(0);
  $('#bPrev').onclick = () => { if (!R) return; if (R.variation.length) { R.queue.unshift(R.variation.pop().uci); if (!R.variation.length) R.queue = []; refresh(R); } else goto(R.ply - 1); };
  $('#bNext').onclick = () => { if (!R) return; if (R.variation.length) { if (R.queue.length) pushMove(R, R.queue.shift(), true); } else goto(R.ply + 1); };
  $('#bLast').onclick = () => R && goto(R.fens.length - 1);
  $('#bFlip').onclick = () => { if (!R) return; R.orientation = R.orientation === 'white' ? 'black' : 'white'; R.cg.set({ orientation: R.orientation }); $('#evalbar').classList.toggle('flipped', R.orientation === 'black'); drawBadge(R); };
  $('#bBack').onclick = () => R && goto(R.ply);
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.onclick = () => setTab(b.dataset.tab);
  document.addEventListener('keydown', (e) => { if (!R || e.target.tagName === 'INPUT') return; if (e.key === 'ArrowLeft') $('#bPrev').click(); if (e.key === 'ArrowRight') $('#bNext').click(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !R && meOn(source())) checkLatest(); });
}

bindUI();
route();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
