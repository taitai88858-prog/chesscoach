// Chess Coach (phone): fetch your finished Lichess game, review it with Stockfish on
// the phone, and coach you on an interactive board: every move you try is judged and
// explained, and every position is explained (who's better and why, threats, plan).
import { Chessground } from '../lib/chessground.min.js';
import { Chess } from '../lib/chess.js';
import { Engine } from './engine.js';
import { analyseGame, judge, numbered, sanLine, winPct, phaseFor } from './analysis.js';
import { explainMove, explainPosition, lessons, summary, fmtClock, PRINCIPLES, THEME_NAME, label, coachPrompt,
  nullMoveFen, evalText } from './coach.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem('coach.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('coach.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const STRENGTH = { quick: { nodes: 120000, deep: 800000, live: 500000 }, thorough: { nodes: 400000, deep: 2500000, live: 1200000 } };
const strength = () => STRENGTH[LS.get('strength', 'quick')] || STRENGTH.quick;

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const finished = (g) => g && !['created', 'started'].includes(g.status);

function meta(g, user) {
  const me = user.toLowerCase();
  const color = ((g.players.white.user || {}).id || '').toLowerCase() === me ? 'white' : 'black';
  const mine = g.players[color], opp = g.players[color === 'white' ? 'black' : 'white'];
  return { id: g.id, color, opponent: (opp.user && opp.user.name) || (opp.aiLevel ? `Stockfish level ${opp.aiLevel}` : 'Anonymous'),
    oppRating: opp.rating, myRating: mine.rating, ratingDiff: mine.ratingDiff,
    result: !g.winner ? 'draw' : g.winner === color ? 'win' : 'loss', status: g.status, speed: g.speed,
    tc: g.clock ? `${Math.round(g.clock.initial / 60)}+${g.clock.increment}` : 'correspondence',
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

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* not supported */ }
}

// ---------------------------------------------------------------- routing
const user = () => LS.get('user', '');
function show(id) { for (const s of ['#setup', '#home', '#review']) $(s).classList.toggle('hidden', s !== id); }
async function route() {
  $('#userChip').textContent = user() || 'Set username';
  if (!user()) { show('#setup'); $('#userInput').focus(); return; }
  const m = location.hash.match(/^#g-([A-Za-z0-9]{8})$/);
  if (m) { show('#review'); openReview(m[1]); } else { show('#home'); stopReview(); renderHome(); }
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- home
let pollTimer = null;
async function renderHome() {
  clearTimeout(pollTimer);
  $('#autoReview').checked = LS.get('autoReview', true);
  $('#strength').value = LS.get('strength', 'quick');
  renderHistory();
  checkLatest();
}

async function checkLatest() {
  const box = $('#latest');
  let g;
  try { g = await lichess(`/api/user/${encodeURIComponent(user())}/current-game?${GAME_Q}`); }
  catch (e) { box.innerHTML = `<p style="margin:0">Couldn't reach Lichess: ${esc(e.message)}</p>`; return; }
  if (!g) { box.innerHTML = `<p style="margin:0">No games found for <b>${esc(user())}</b>.</p>`; return; }
  const mt = meta(g, user());
  if (!finished(g)) {
    box.innerHTML = `<h3>Game in progress vs ${esc(mt.opponent)}</h3><p class="muted small" style="margin:0">Keep this open: the review starts the moment your game ends.</p>`;
    pollTimer = setTimeout(checkLatest, 5000);
    return;
  }
  const saved = await db.get(g.id);
  const fresh = Date.now() - mt.playedAt < 3 * 3600 * 1000;
  box.innerHTML = `<div class="row" style="justify-content:space-between"><div><span class="res ${mt.result}">${esc(cap(mt.result))}</span> as ${esc(mt.color)} vs ${esc(mt.opponent)} (${esc(mt.oppRating ?? '?')})
    <div class="muted small">${esc(mt.opening)} · ${esc(mt.tc)} · ${esc(ago(mt.playedAt))}</div></div></div>
    <a class="btn primary" href="#g-${esc(g.id)}">${saved ? 'Open review' : 'Review this game'}</a>`;
  if (!saved && fresh && LS.get('autoReview', true) && !checkLatest.started?.has(g.id)) {
    (checkLatest.started ||= new Set()).add(g.id);
    location.hash = '#g-' + g.id;
  }
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function ago(ms) { const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ms).toLocaleDateString(); }

async function renderHistory() {
  const all = (await db.all()).filter((x) => x.an).sort((a, b) => b.meta.playedAt - a.meta.playedAt);
  $('#history').innerHTML = all.length ? all.slice(0, 30).map((x) => `<li><a href="#g-${esc(x.id)}"><span class="res ${x.meta.result}">${esc(cap(x.meta.result))}</span> vs ${esc(x.meta.opponent)}
    <div class="muted small">${esc(x.meta.opening || '')} · ${esc(new Date(x.meta.playedAt).toLocaleDateString())}</div></a><span class="small">${esc(x.an.accuracy ?? '–')}%</span></li>`).join('')
    : '<li class="muted small">Reviews you run are saved here, on this phone.</li>';
  // principles that keep costing you points
  const count = {};
  for (const x of all) for (const { e } of lessons(x.an)) if (e.principleKey) count[e.principleKey] = (count[e.principleKey] || 0) + 1;
  const top = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 3);
  $('#patterns').innerHTML = top.length ? `<h2>Principles to work on</h2>` + top.map(([k, n]) => {
    const p = PRINCIPLES[k];
    return `<div class="card"><h3>${esc(p.title)}</h3><p class="small muted" style="margin:0 0 6px">Key lesson in ${n} of your last ${Math.min(all.length, 30)} games</p>
      <p style="margin:0">${esc(p.rule)}</p><p class="small" style="margin:8px 0 0"><a href="https://lichess.org/training/${esc(p.theme)}">Practise: ${esc(THEME_NAME[p.theme] || p.theme)} puzzles</a></p></div>`;
  }).join('') : '';
}

// ---------------------------------------------------------------- review
let R = null;
function stopReview() { if (R) { R.dead = true; R = null; } keepAwake(false); }

async function openReview(id) {
  if (R && R.id === id) return;
  stopReview();
  const st = R = { id, dead: false, ply: 0, variation: [], token: 0, orientation: 'white' };
  $('#ghead').innerHTML = '<p class="muted">Loading game…</p>';
  $('#results').innerHTML = ''; $('#engine').innerHTML = '';
  const saved = await db.get(id);
  let g = saved && saved.game;
  if (!g) {
    try { g = await lichess(`/game/export/${id}?${GAME_Q}`); } catch (e) { $('#ghead').innerHTML = `<p>${esc(e.message)}</p>`; return; }
    if (!g) { $('#ghead').innerHTML = '<p>Game not found on Lichess.</p>'; return; }
  }
  if (st.dead) return;
  st.game = g; st.meta = meta(g, user());
  st.orientation = st.meta.color;
  const b = new Chess(); st.fens = [b.fen()]; st.ucis = []; st.sans = [];
  for (const san of (g.moves || '').split(' ').filter(Boolean)) { const m = b.move(san); st.ucis.push(m.from + m.to + (m.promotion || '')); st.sans.push(m.san); st.fens.push(b.fen()); }
  const mt = st.meta;
  $('#ghead').innerHTML = `<div><span class="res ${mt.result}">${esc(cap(mt.result))}</span> as ${esc(mt.color)} vs ${esc(mt.opponent)} (${esc(mt.oppRating ?? '?')})</div>
    <div class="muted small">${esc(mt.opening)} · ${esc(mt.tc)} · <a href="https://lichess.org/${esc(id)}${mt.color === 'black' ? '/black' : ''}">Lichess</a></div>`;
  initBoard(st);
  st.ply = st.fens.length - 1;
  if (saved && saved.an) { st.an = saved.an; finishReview(st); goto(st.ply); return; }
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
    st.an = await analyseGame(st.game, st.meta.color, engine, {
      nodes: s.nodes, deepNodes: s.deep,
      onProgress: (done, total, partial, deep) => {
        if (st.dead) return;
        $('#progBar').style.width = `${Math.round((deep ? 0.85 + 0.15 * deep.deep / deep.of : 0.85 * done / total) * 100)}%`;
        $('#progText').textContent = deep ? `Double-checking your key moments (${deep.deep}/${deep.of})…` : `Analysing position ${done} of ${total}…`;
        if (partial && done % 8 === 0) { st.partial = partial(); drawGraph(st); }
      },
    });
  } catch (e) { $('#progText').textContent = 'Analysis failed: ' + e.message; st.busy = false; keepAwake(false); return; }
  st.busy = false; keepAwake(false);
  if (st.dead) return;
  $('#prog').classList.add('hidden');
  const { pgn, ...gameLite } = st.game;
  await db.put({ id: st.id, meta: st.meta, game: gameLite, an: st.an, savedAt: Date.now(), seconds: Math.round((Date.now() - t0) / 1000) });
  finishReview(st);
  const crit = st.an.criticalPly;
  goto(crit || st.ply);
  if (crit) $('#board').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
  st.variation = [];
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
  if (st.variation.length) $('#exploreText').textContent = 'Exploring: ' + numbered(st.fens[st.ply], st.variation.map((v) => v.san));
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
  if (gameMove) moveCard = moveHtml(gameMove, explainMove(gameMove), gameMove.isMine ? 'Your move' : 'Their move');
  shapes(st, gameMove);
  if (st.busy) {
    $('#engine').innerHTML = moveCard + `<p class="small muted">${varMove ? 'Your move will be judged' : 'Live coaching starts'} when the game review finishes.</p>`;
    if (!varMove) return;
  } else $('#engine').innerHTML = moveCard + (varMove ? '<p class="small muted">Thinking about your move…</p>' : '') + '<p class="small muted">Reading the position…</p>';
  // 2) live: engine on this position (+ the move that led here, if you played it)
  const s = strength();
  try {
    if (varMove && !varMove.judged) {
      const before = await lines(varMove.fenBefore, 3, s.live);
      const after = await lines(varMove.fenAfter, 3, s.live);
      if (token !== st.token) return;
      varMove.judged = judge({ fenBefore: varMove.fenBefore, uci: varMove.uci, infosBefore: before, infosAfter: after,
        phase: phaseFor(varMove.fenBefore, st.ply + st.variation.length), isMine: true });
    }
    const here = await lines(fen, 3, s.live);
    const nf = nullMoveFen(fen);
    const threat = nf ? (await lines(nf, 1, Math.round(s.live / 3)))[0] : null;
    if (token !== st.token) return;
    const pos = explainPosition(fen, here, threat, st.meta.color[0]);
    if (pos.whiteWin !== undefined) $('#evalbar .fill').style.height = `${pos.whiteWin}%`;
    const vm = varMove && varMove.judged;
    if (vm) shapes(st, vm);
    $('#engine').innerHTML = (vm ? moveHtml(vm, explainMove(vm), 'You tried') : moveCard) + positionHtml(pos, here, fen);
    bindAsk(st, fen, vm || gameMove, pos, here);
  } catch (e) { if (token === st.token) $('#engine').insertAdjacentHTML('beforeend', `<p class="small">Engine error: ${esc(e.message)}</p>`); }
}

function shapes(st, m) {
  const sh = [];
  if (m && m.best[0] && m.best[0].uci[0] !== m.uci && (m.cls || m.drop >= 3)) {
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
  st.variation.push({ uci: orig + dest + (promo || ''), san: mv.san, fenBefore: fen, fenAfter: c.fen() });
  refresh(st);
}

const TONE = { blunder: '✗ ', mistake: '✗ ', inaccuracy: '?! ', best: '★ ', good: '✓ ' };
function moveHtml(m, e, who) {
  const p = e.principle;
  return `<div class="verdict ${e.tone}"><div class="vhead"><b>${TONE[e.tone] || ''}${esc(e.verdict)}</b> · ${esc(who)} ${esc(label(m))} <span class="muted">${esc(e.swing)}</span></div>
    ${e.facts.map((f) => `<p>${esc(f)}</p>`).join('')}
    ${e.better ? `<p><b>Better:</b> ${esc(e.better)}</p>` : ''}
    ${e.bestLine ? `<div class="line">${esc(e.bestLine)}</div>` : ''}
    ${p ? `<div class="principle"><div class="k">Principle</div><b>${esc(p.title)}</b><p>${esc(p.rule)}</p>
      <details><summary>Why it works · how to spot it</summary><p>${esc(p.why)}</p><ol>${p.spot.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
      <p><a href="https://lichess.org/training/${esc(p.theme)}">Practise: ${esc(THEME_NAME[p.theme] || p.theme)} puzzles</a></p></details></div>` : ''}
    ${e.clock ? `<p class="small">${esc(e.clock)}</p>` : ''}
    <button class="chip ask" data-ask="move">Ask the coach about this move</button></div>`;
}

function positionHtml(pos, here, fen) {
  const stm = fen.split(' ')[1];
  const ln = here.slice(0, 2).map((l) => `<div class="ln"><span class="ev">${esc(evalText(l, stm))}</span>${esc(numbered(fen, sanLine(fen, l.pv, 8)))}</div>`).join('');
  return `<div class="pos"><div class="k">What's going on</div><b>${esc(pos.headline)}</b>
    ${pos.threats.map((t) => (/threatens|in check/.test(t) ? `<div class="threat"><p>⚠ ${esc(t)}</p></div>` : `<p>💡 ${esc(t)}</p>`)).join('')}
    ${pos.plan ? `<p><b>Plan:</b> ${esc(pos.plan)}</p>` : ''}
    ${pos.principle ? `<p class="small"><b>Principle:</b> ${esc(pos.principle.title.replace(/[.?!]?$/, (x) => x || '.'))} ${esc(pos.principle.rule)}</p>` : ''}
    <details><summary>Why (material, kings, pawns, loose pieces)</summary><ul>${[...pos.why, ...pos.loose].map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${ln}</details>
    <button class="chip ask" data-ask="pos">Ask the coach about this position</button></div>`;
}

function bindAsk(st, fen, m, pos, here) {
  for (const b of document.querySelectorAll('#engine .ask')) {
    b.onclick = async () => {
      const lns = here.slice(0, 3).map((l) => `${evalText(l, fen.split(' ')[1])} ${numbered(fen, sanLine(fen, l.pv, 8))}`);
      const isMove = b.dataset.ask === 'move' && m;
      const prompt = coachPrompt({ fen: isMove ? m.fenBefore : fen, rating: st.meta.myRating, moveText: isMove ? label(m) : '',
        explanation: isMove ? explainMove(m) : null, position: isMove ? null : pos, lines: isMove ? [] : lns,
        question: isMove ? 'Why is my move bad (or good), what principle does it break, and how would a strong player think here?'
          : 'Explain this position to me: who is better and why, what each side wants, and what principle I should follow here.' });
      try { await navigator.clipboard.writeText(prompt); } catch { /* ignore */ }
      toast('Opening Claude. The question is also copied: paste it if it doesn\'t appear.', 5000);
      const a = document.createElement('a');
      a.href = 'https://claude.ai/new?q=' + encodeURIComponent(prompt); a.target = '_blank'; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
    };
  }
}

// ---------------------------------------------------------------- results
function finishReview(st) {
  const an = st.an, mt = st.meta, sm = summary(an, mt), ls = lessons(an);
  st.lessons = ls;
  const tiles = [['Accuracy', `${an.accuracy ?? '–'}%`], ['Errors', `${sm.counts.inaccuracy}·${sm.counts.mistake}·${sm.counts.blunder}`], ['Clock left', fmtClock(sm.endClock)]];
  const phaseRows = ['opening', 'middlegame', 'endgame'].filter((p) => sm.phases[p]).map((p) => { const x = sm.phases[p];
    return `<tr><td>${p}</td><td class="n">${x.moves}</td><td class="n">${Math.round(x.spent)}s</td><td class="n">${x.errors}</td></tr>`; }).join('');
  $('#results').innerHTML = `
    <div class="fig" id="graph"></div>
    <div class="legend"><span><span class="dot d-inaccuracy"></span>Inaccuracy</span><span><span class="dot d-mistake"></span>Mistake</span><span><span class="dot d-blunder"></span>Blunder</span><span>Tap the graph to jump</span></div>
    <p class="headline"><b>${esc(sm.headline)}</b></p>
    <div class="tiles">${tiles.map(([k, v]) => `<div class="tile"><div class="v">${esc(v)}</div><div class="k">${esc(k)}</div></div>`).join('')}</div>
    <h2>Key moments</h2>
    ${ls.length ? ls.map(({ m, e }, i) => `<div class="lesson ${m.cls || ''}"><h3>${i + 1}. ${esc(e.principle ? e.principle.title : e.verdict)}</h3>
      <div class="small muted">${esc(e.verdict)} · ${esc(label(m))} · ${esc(m.phase)} · ${esc(e.swing)}</div>
      ${e.facts.map((f) => `<p>${esc(f)}</p>`).join('')}${e.better ? `<p><b>Better:</b> ${esc(e.better)}</p>` : ''}
      ${e.principle ? `<p class="small">${esc(e.principle.rule)}</p>` : ''}
      <button class="chip primary" data-ply="${m.ply}">Show on board</button></div>`).join('') : '<p>No move cost you 10% or more. Clean game.</p>'}
    <h2>Moves</h2><div class="moves" id="moves"></div>
    <h2>Time</h2>
    <p class="small">You finished with ${esc(fmtClock(sm.endClock))} against ${esc(fmtClock(sm.oppEndClock))}. ${sm.timePressureMoves ? `${sm.timePressureMoves} moves under time pressure, ${sm.timePressureErrors} of them errors.` : ''}</p>
    <table><tr><th>Phase</th><th class="n">Moves</th><th class="n">Time</th><th class="n">Errors</th></tr>${phaseRows}</table>
    ${mt.opening ? `<h2>Opening</h2><p class="small">${esc(mt.opening)} (${esc(mt.eco)}). The named line ends after ${esc(Math.ceil((mt.openingPly || 0) / 2))} moves; from there you were on your own.</p>` : ''}
    <p class="small muted">${esc(an.depthNote || '')}. Every line shown comes from Stockfish on this phone.</p>
    <button class="chip" id="askGame">Ask the coach about this game</button>`;
  for (const b of document.querySelectorAll('#results [data-ply]')) b.onclick = () => { goto(+b.dataset.ply); $('#board').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  $('#askGame').onclick = async () => {
    const txt = [`You are my chess coach (Lichess rating about ${mt.myRating}). Here is the engine review of my game (${mt.result} as ${mt.color}, ${mt.opening}).`,
      'Only mention moves that appear below. Explain the principles I keep breaking and give me 2-3 habits to practise.', '', sm.headline,
      ...ls.map(({ m, e }) => `- ${label(m)} (${e.verdict}, ${e.swing}): ${e.facts.join(' ')} ${e.better} Principle: ${e.principle ? e.principle.title : ''}. Engine line: ${e.bestLine}`),
      `Clock: finished with ${fmtClock(sm.endClock)}; ${sm.timePressureErrors} errors under time pressure.`].join('\n');
    try { await navigator.clipboard.writeText(txt); } catch { /* ignore */ }
    toast('Opening Claude. The question is also copied.', 4000);
    const a = document.createElement('a'); a.href = 'https://claude.ai/new?q=' + encodeURIComponent(txt); a.target = '_blank'; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  };
  renderMoves(st);
  drawGraph(st);
}

function renderMoves(st) {
  const el = $('#moves'); if (!el) return;
  let h = '';
  for (let i = 0; i < st.sans.length; i += 2) {
    h += `<div class="no">${i / 2 + 1}.</div>`;
    for (const k of [i, i + 1]) {
      if (k >= st.sans.length) { h += '<div></div>'; continue; }
      const m = st.an && st.an.moves[k];
      const dot = m && m.isMine && m.cls ? `<span class="dot d-${m.cls}"></span>` : '';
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
  const W = el.clientWidth || 340, H = el.clientHeight || 150, L = 30, Rr = 6, T = 14, B = 18;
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

// ---------------------------------------------------------------- controls & setup
function bindUI() {
  $('#setupForm').onsubmit = (e) => { e.preventDefault(); const v = $('#userInput').value.trim(); if (!/^[A-Za-z0-9_-]{2,30}$/.test(v)) { toast('That doesn\'t look like a Lichess username.'); return; } LS.set('user', v); route(); };
  $('#userChip').onclick = () => { $('#userInput').value = user(); show('#setup'); };
  $('#linkForm').onsubmit = (e) => { e.preventDefault(); const m = $('#linkInput').value.trim().match(/(?:lichess\.org\/)?([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?(?:\/(?:white|black))?\/?(?:#\d+)?$/); if (m) location.hash = '#g-' + m[1]; else toast('Paste a lichess.org game link.'); };
  $('#autoReview').onchange = (e) => LS.set('autoReview', e.target.checked);
  $('#strength').onchange = (e) => LS.set('strength', e.target.value);
  $('#bFirst').onclick = () => goto(0);
  $('#bPrev').onclick = () => { if (!R) return; if (R.variation.length) { R.variation.pop(); refresh(R); } else goto(R.ply - 1); };
  $('#bNext').onclick = () => R && !R.variation.length && goto(R.ply + 1);
  $('#bLast').onclick = () => R && goto(R.fens.length - 1);
  $('#bFlip').onclick = () => { if (!R) return; R.orientation = R.orientation === 'white' ? 'black' : 'white'; R.cg.set({ orientation: R.orientation }); $('#evalbar').classList.toggle('flipped', R.orientation === 'black'); };
  $('#bBack').onclick = () => R && goto(R.ply);
  document.addEventListener('keydown', (e) => { if (!R || e.target.tagName === 'INPUT') return; if (e.key === 'ArrowLeft') $('#bPrev').click(); if (e.key === 'ArrowRight') $('#bNext').click(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !R && user()) checkLatest(); });
}

bindUI();
route();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
