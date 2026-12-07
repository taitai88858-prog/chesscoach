// The in-app coach chat. Tap a question, get an answer right here, next to the board.
// Answers are built from Stockfish (run on this phone) and board facts (chess.js),
// so every move named in an answer is a real, legal move from an engine line.
// Optional: if you run `python3 coach.py serve` on your own computer, free-text
// questions go to Claude Code there (your own subscription, no API key).
import { Chess } from '../lib/chess.js';
import { numbered, winPct } from './analysis.js';
import { moveDoes, explainMove, evalText, label, PRINCIPLES, THEME_NAME, fmtClock, loose } from './coach.js';
import { worstPrinciple } from './pieces.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SIDE = { w: 'White', b: 'Black' };
const pct = (x) => `${Math.round(x)}%`;

// Walk a line move by move and say what each move does, from your point of view.
export function walk(fen, ucis, me, max = 6) {
  const b = new Chess(fen), steps = [];
  let prevTo = null, prevCapture = false;
  for (const u of ucis.slice(0, max)) {
    const cur = b.fen(), side = b.turn();
    let { d, words } = moveDoes(cur, u, side === me ? 'your' : 'their');
    if (!d) break;
    const recapture = !!d.captured && prevCapture && d.to === prevTo;
    if (recapture) words = [`it takes back on ${d.to}`, ...words.filter((w) => !/^it takes /.test(w))];
    steps.push({ text: numbered(cur, [d.san]), who: side === me ? 'You' : 'They', words, recapture });
    prevTo = d.to; prevCapture = !!d.captured;
    b.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
  }
  return steps;
}
function walkHtml(steps) {
  return `<ol class="walk">${steps.map((s) => `<li><b>${esc(s.text)}</b> <span class="muted">${esc(s.who)}</span>${
    s.words.length ? `: ${esc(s.words.slice(0, 2).join(', and '))}` : ''}</li>`).join('')}</ol>`;
}
const playBtn = (i, text = 'Play this line on the board') => `<button class="chip primary" data-line="${i}">▶ ${esc(text)}</button>`;
const myWin = (line, stm, me) => { const w = winPct(line); return stm === me ? w : 100 - w; };

// ------------------------------------------------------------------ the questions on offer
// ctx: { fen, me ('w'|'b'), here (engine lines for fen), threat (null-move line), pos (explainPosition),
//        m (judged move that led here, or null), rating }
export function questions(ctx) {
  const q = [];
  const { m, fen, me } = ctx;
  if (m) {
    const e = explainMove(m);
    const bad = m.cls || m.drop >= 3;
    q.push({ id: 'why', text: bad ? `Why is ${m.san} bad?` : `Why is ${m.san} good?` });
    if (bad && m.best[0] && m.best[0].uci[0] !== m.uci) q.push({ id: 'better', text: 'What should I have played?' });
    if (e.principle) q.push({ id: 'lesson', text: 'What\'s the lesson?' });
  }
  const stm = fen.split(' ')[1];
  if (ctx.here && ctx.here.length) {
    q.push({ id: 'eval', text: 'Who\'s better, and why?' });
    if (ctx.pr) q.push({ id: 'pieces', text: 'How are my pieces placed?' }, { id: 'plan', text: 'What\'s the plan here?' });
    if (ctx.sr && ctx.sr.structure) q.push({ id: 'strategy', text: `How do I play the ${ctx.sr.structure.name.replace(/ \(.*\)/, '')}?` });
    if (ctx.sr && ctx.sr.endgame) q.push({ id: 'strategy', text: `What's the theory of this ${ctx.sr.endgame.name.toLowerCase()}?` });
    q.push({ id: 'threat', text: stm === me ? 'What does my opponent want?' : 'What will they play now?' });
    if (stm === me) q.push({ id: 'options', text: 'What are my options?' });
    q.push({ id: 'line', text: 'Show me the best line' });
  }
  return q;
}

// Each answer: { html, lines: [{ fen, ucis }] } (lines can be played out on the board)
export function answer(id, ctx) {
  const { m, fen, me, here, threat, pos } = ctx;
  const stm = fen.split(' ')[1];
  const lines = [];
  const out = (html) => ({ html, lines });

  if (id === 'why' && m) {
    const e = explainMove(m);
    let h = `<p><b>${esc(e.verdict)}.</b> Your winning chances went ${esc(e.swing)}.</p>`;
    h += e.facts.map((f) => `<p>${esc(f)}</p>`).join('');
    if (m.reply && m.reply.uci.length) {
      h += `<p>${m.cls ? 'Here is how it goes wrong' : 'What happens next'} (Stockfish):</p>` + walkHtml(walk(m.fenAfter, m.reply.uci, me, 5));
      lines.push({ fen: m.fenAfter, ucis: m.reply.uci.slice(0, 6) });
      h += playBtn(0);
    }
    if (!m.cls && m.isBest) h += '<p>It is the engine\'s first choice. The habit that found it is worth keeping.</p>';
    if (e.clock) h += `<p class="small">${esc(e.clock)}</p>`;
    return out(h);
  }
  if (id === 'better' && m && m.best[0]) {
    const best = m.best[0];
    const { d, words } = moveDoes(m.fenBefore, best.uci[0], 'your');
    let h = `<p><b>${esc(numbered(m.fenBefore, [d.san]))}</b> keeps your chances at ${pct(best.win)} instead of ${pct(m.winAfter)}.</p>`;
    if (words.length) h += `<p>What it does: ${esc(words.slice(0, 3).join(', and '))}.</p>`;
    h += '<p>The line (Stockfish):</p>' + walkHtml(walk(m.fenBefore, best.uci, me, 6));
    lines.push({ fen: m.fenBefore, ucis: best.uci.slice(0, 8) });
    h += playBtn(0);
    const alts = m.best.slice(1).filter((l) => l.uci[0] !== m.uci && best.win - l.win < 5);
    if (alts.length) h += `<p class="small">Also fine: ${alts.map((l) => esc(`${l.san[0]} (${pct(l.win)})`)).join(', ')}.</p>`;
    return out(h);
  }
  if (id === 'lesson' && m) {
    const p = explainMove(m).principle;
    if (!p) return out('<p>No lesson needed: this move was fine.</p>');
    return out(`<p><b>${esc(p.title)}</b></p><p>${esc(p.rule)}</p><p>${esc(p.why)}</p>
      <p>How to spot it at the board:</p><ol>${p.spot.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
      <p><a href="https://lichess.org/training/${esc(p.theme)}">Practise: ${esc(THEME_NAME[p.theme] || p.theme)} puzzles</a></p>`);
  }
  if (id === 'eval' && pos) {
    const items = [...pos.why, ...pos.loose];
    return out(`<p><b>${esc(pos.headline)}</b></p><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      ${pos.plan ? `<p>${esc(pos.plan)}</p>` : ''}`);
  }
  if (id === 'threat') {
    if (stm !== me) { // their move now: what is their best?
      const top = here[0];
      let h = `<p>Stockfish expects:</p>` + walkHtml(walk(fen, top.pv, me, 4));
      lines.push({ fen, ucis: top.pv.slice(0, 6) }); h += playBtn(0);
      return out(h);
    }
    let h = '';
    if (pos && pos.threats.length) h += pos.threats.map((t) => `<p>${/threatens|in check/.test(t) ? '⚠ ' : ''}${esc(t)}</p>`).join('');
    else if (threat && threat.pv && threat.pv.length) {
      const nf = fen.split(' '); nf[1] = nf[1] === 'w' ? 'b' : 'w'; nf[3] = '-';
      const { d, words } = moveDoes(nf.join(' '), threat.pv[0], 'their');
      h += `<p>Nothing forcing right now. If they had a free move, they would like ${esc(d ? d.san : '?')}${words.length ? `: ${esc(words.slice(0, 2).join(', and '))}` : ''}.</p>`;
    } else h += '<p>Nothing forcing right now.</p>';
    const ownLoose = pos ? pos.loose.filter((x) => x.startsWith(SIDE[me])) : [];
    if (ownLoose.length) h += `<p>Watch out: ${esc(ownLoose.join(' '))}</p>`;
    h += `<p class="small">${esc(PRINCIPLES.opponent_threat.rule)}</p>`;
    return out(h);
  }
  if (id === 'options') {
    let h = '<p>Stockfish\'s top choices here:</p><ol class="walk">';
    here.slice(0, 3).forEach((l, i) => {
      const { d, words } = moveDoes(fen, l.pv[0], 'your');
      if (!d) return;
      lines.push({ fen, ucis: l.pv.slice(0, 8) });
      h += `<li><b>${esc(d.san)}</b> <span class="muted">${esc(evalText(l, stm))}, ${pct(myWin(l, stm, me))} for you</span>${words.length ? `: ${esc(words.slice(0, 2).join(', and '))}` : ''}
        <div>${playBtn(lines.length - 1, 'Play it')}</div></li>`;
    });
    h += '</ol>';
    if (pos && pos.principle) h += `<p class="small"><b>Principle:</b> ${esc(pos.principle.title)} ${esc(pos.principle.rule)}</p>`;
    h += '<p class="small muted">Or play your own idea on the board: the coach will judge it.</p>';
    return out(h);
  }
  if (id === 'line') {
    const top = here[0];
    lines.push({ fen, ucis: top.pv.slice(0, 10) });
    return out(`<p>${esc(evalText(top, stm))}, ${pct(myWin(top, stm, me))} for you.</p>` + walkHtml(walk(fen, top.pv, me, 8)) + playBtn(0));
  }
  if (id === 'pieces' && ctx.pr) {
    const pr = ctx.pr;
    if (!pr.pieces.length) return out('<p>Nothing stands out: your pieces are on normal squares. Look for a plan instead.</p>');
    let h = `<ul class="plist">${[...pr.pieces].sort((a, c) => a.notes[0].good - c.notes[0].good).map((p) => `<li>${p.notes[0].good ? '✓' : '✗'} <b>${esc(PIECE_LABEL(p))}</b>: ${esc(p.notes[0].text)}</li>`).join('')}</ul>`;
    if (pr.worst) h += worstHtml(pr);
    return out(h);
  }
  if (id === 'plan' && ctx.pr) {
    const pr = ctx.pr;
    let h = pr.plans.length ? `<ol>${pr.plans.slice(0, 4).map((x) => `<li>${esc(x.text)}</li>`).join('')}</ol>` : '<p>No structural plan stands out. Improve your worst piece and look for targets.</p>';
    if (pr.worst && pr.worst.idea) h += `<p><b>Piece to improve:</b> ${esc(PIECE_LABEL(pr.worst))}. ${esc(pr.worst.idea)}</p>`;
    if (pr.engineSan && pr.myTurn && here && here[0]) {
      const { words } = moveDoes(fen, here[0].pv[0], 'your');
      h += `<p class="small">Stockfish's choice right now: <b>${esc(pr.engineSan)}</b>${words.length ? `: ${esc(words.slice(0, 2).join(', and '))}` : ''}. Plans are for quiet moments: if there is a threat or a tactic, that comes first.</p>`;
      lines.push({ fen, ucis: here[0].pv.slice(0, 8) }); h += playBtn(0, 'Play Stockfish\'s line');
    }
    return out(h);
  }
  if (id === 'strategy' && ctx.sr) return out(strategyHtml(ctx.sr, true));
  return out('<p>Sorry, I can\'t answer that here.</p>');
}

// ------------------------------------------------------------------ strategy and theory card
const PRACTICE = { middlegame: 'Middlegame', kingsideAttack: 'Kingside attack', queensideAttack: 'Queenside attack', endgame: 'Endgame',
  pawnEndgame: 'Pawn endgame', rookEndgame: 'Rook endgame', bishopEndgame: 'Bishop endgame', knightEndgame: 'Knight endgame', queenEndgame: 'Queen endgame' };
const practice = (t) => `<p class="small"><a href="https://lichess.org/training/${esc(t)}">Practise: ${esc(PRACTICE[t] || t)} puzzles</a></p>`;
export function strategyHtml(sr, plain = false) {
  if (!sr || (!sr.structure && !sr.endgame)) return '';
  let h = '';
  if (sr.structure) {
    const st = sr.structure;
    h += `<div class="k">Structure</div><b>${esc(st.name)}</b><p>${esc(st.idea)}</p>
      <p><b>Your plan</b> (${st.mine ? 'this is your structure' : 'this is their structure'}):</p><ul>${st.plans.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      <details${plain ? ' open' : ''}><summary>What they are aiming for</summary><ul>${st.theirs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>${practice(st.theme)}`;
  }
  if (sr.endgame) {
    const eg = sr.endgame;
    h += `<div class="k"${sr.structure ? ' style="margin-top:10px"' : ''}>Endgame theory</div><b>${esc(eg.name)}</b>
      ${eg.tips.map((x) => `<p><b>${esc(x)}</b></p>`).join('')}<ul>${eg.theory.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${practice(eg.theme)}`;
  }
  return plain ? h : `<div class="pos strat">${h}</div>`;
}

// ------------------------------------------------------------------ game-level questions
export function gameQuestions() {
  return [{ id: 'g-wrong', text: 'What went wrong this game?' }, { id: 'g-practise', text: 'What should I practise?' },
    { id: 'g-time', text: 'How was my clock?' }];
}
export function gameAnswer(id, { ls, sm, mt, history }) {
  if (id === 'g-wrong') {
    if (!ls.length) return `<p>${esc(sm.headline)}</p><p>No move cost you 10% or more. Clean game: keep doing what you did.</p>`;
    return `<p>${esc(sm.headline)}</p><ol>${ls.map(({ m, e }) => `<li><b>${esc(label(m))}</b> (${esc(e.verdict.toLowerCase())}, ${esc(e.swing)}): ${esc(e.facts[0] || '')}
      ${e.principle ? `<br><span class="small">Principle: ${esc(e.principle.title)}</span>` : ''}
      <div><button class="chip" data-ply="${m.ply}">Show on board</button></div></li>`).join('')}</ol>`;
  }
  if (id === 'g-practise') {
    const keys = [...new Set(ls.map(({ e }) => e.principleKey).filter(Boolean))];
    const rec = (history || []).filter(([k]) => !keys.includes(k)).slice(0, 1);
    if (!keys.length && !rec.length) return '<p>Nothing stood out this game. Keep playing and the coach will spot your patterns.</p>';
    return keys.map((k) => { const p = PRINCIPLES[k]; return `<p><b>${esc(p.title)}</b><br>${esc(p.rule)}<br>
      <a href="https://lichess.org/training/${esc(p.theme)}">${esc(THEME_NAME[p.theme] || p.theme)} puzzles</a></p>`; }).join('') +
      rec.map(([k, n]) => `<p class="small">Across your saved reviews, “${esc(PRINCIPLES[k].title)}” has come up ${n} times.</p>`).join('') +
      '<p class="small">Habit for your next game: before every move, ask what your opponent\'s last move wants.</p>';
  }
  if (id === 'g-time') {
    const ph = Object.entries(sm.phases).map(([k, v]) => `${k}: ${v.moves} moves in ${Math.round(v.spent)}s`).join('; ');
    return `<p>You finished with ${esc(fmtClock(sm.endClock))} against ${esc(fmtClock(sm.oppEndClock))}.</p>
      <p>${sm.timePressureMoves ? `${sm.timePressureMoves} of your moves were played under time pressure, and ${sm.timePressureErrors} of them were errors.` : 'You were never short of time.'}</p>
      <p class="small">${esc(ph)}.</p>`;
  }
  return '';
}

// ------------------------------------------------------------------ optional: Claude on your own computer
export const bridge = {
  get() { try { return JSON.parse(localStorage.getItem('coach.bridge') || 'null'); } catch { return null; } },
  set(v) { try { if (v) localStorage.setItem('coach.bridge', JSON.stringify(v)); else localStorage.removeItem('coach.bridge'); } catch { /* ignore */ } },
  async ask(payload) {
    const cfg = this.get();
    if (!cfg) throw new Error('Not connected');
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 180000);
    try {
      const r = await fetch(cfg.url.replace(/\/$/, '') + '/ask', { method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token }, body: JSON.stringify(payload) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Coach server error ${r.status}`);
      return j;
    } finally { clearTimeout(t); }
  },
  async ping(url, token) {
    const r = await fetch(url.replace(/\/$/, '') + '/health', { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error(r.status === 401 ? 'Wrong code' : `Server answered ${r.status}`);
    return r.json();
  },
};

// Plain text from Claude -> safe HTML (paragraphs, bullets, **bold**)
export function textHtml(t) {
  return String(t || '').trim().split(/\n{2,}/).map((block) => {
    const ls = block.split('\n');
    if (ls.every((l) => /^\s*([-*•]|\d+\.)\s+/.test(l))) {
      return `<ul>${ls.map((l) => `<li>${bold(esc(l.replace(/^\s*([-*•]|\d+\.)\s+/, '')))}</li>`).join('')}</ul>`;
    }
    return `<p>${bold(esc(block)).replace(/\n/g, '<br>')}</p>`;
  }).join('');
}
const bold = (s) => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

// The context sent with a free-text question: unambiguous about who "I" am, which
// position is which, and with every evaluation given as MY winning chances.
export function chatContext(ctx, meta) {
  const { fen, me, here, pos, m } = ctx;
  const stm = fen.split(' ')[1];
  const mine = (l, side) => Math.round(side === me ? winPct(l) : 100 - winPct(l));
  const out = [`I play ${SIDE[me]} (Lichess rating about ${ctx.rating || '?'}). "I", "me" and "my" always mean ${SIDE[me]}.`];
  if (meta && meta.opening) out.push(`Opening: ${meta.opening}.`);
  if (m) {
    const e = explainMove(m);
    const who = m.color[0] === me ? 'my' : 'my opponent\'s';
    const flip = (w) => Math.round(m.color[0] === me ? w : 100 - w);
    out.push('', `The move we are looking at: ${label(m)}, ${who} move. Verdict: ${e.verdict}; my winning chances went ${Math.round(m.color[0] === me ? m.winBefore : 100 - m.winBefore)}% → ${Math.round(m.color[0] === me ? m.winAfter : 100 - m.winAfter)}%.`,
      `Position before ${label(m)} (FEN): ${m.fenBefore}`,
      `Stockfish's choices there: ${m.best.map((l) => `${numbered(m.fenBefore, l.san.slice(0, 6))} (my chances ${flip(l.win)}%)`).join(' | ')}`);
    if (m.reply && m.reply.san.length) out.push(`Best answer to ${m.san}: ${numbered(m.fenAfter, m.reply.san.slice(0, 6))}`);
    out.push(...e.facts.map((f) => `Fact: ${f.replace(/\byour\b/g, who === 'my' ? 'my' : 'their').replace(/\bYour opponent\b/g, who === 'my' ? 'My opponent' : 'I')}`));
    if (e.principle) out.push(`Principle the coach linked: ${e.principle.title}`);
  }
  out.push('', `Current position${m ? ` (after ${label(m)})` : ''}, ${SIDE[stm]} to move (FEN): ${fen}`);
  if (pos) out.push(`Assessment: ${pos.headline}`, ...pos.why.map((x) => `- ${x}`), ...pos.loose.map((x) => `- ${x}`), ...pos.threats.map((x) => `- ${x}`));
  if (ctx.pr) {
    const pr = ctx.pr;
    out.push('Piece placement (computed from the board):', ...pr.pieces.map((p) => `- My ${PIECE_LABEL(p).toLowerCase()}: ${p.notes[0].text}`));
    if (pr.worst) out.push(`- My worst piece: ${PIECE_LABEL(pr.worst).toLowerCase()} (${pr.worst.why}). ${pr.worst.idea || ''}`);
    out.push(...pr.plans.map((x) => `- Structure/plan: ${x.text}`));
  }
  if (ctx.sr && ctx.sr.structure) { const st = ctx.sr.structure; out.push(`Named pawn structure (recognised from the pawns): ${st.name}, ${st.mine ? 'mine' : 'my opponent\'s'}. Standard plans for me: ${st.plans.join(' ')} What they aim for: ${st.theirs.join(' ')}`); }
  if (ctx.sr && ctx.sr.endgame) { const eg = ctx.sr.endgame; out.push(`Endgame type: ${eg.name}. Theory: ${eg.theory.join(' ')} ${eg.tips.join(' ')}`); }
  if (here && here.length) out.push(`Stockfish lines here: ${here.slice(0, 3).map((l) => {
    const b = new Chess(fen), sans = [];
    for (const u of l.pv.slice(0, 8)) { try { sans.push(b.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch { break; } }
    return `${numbered(fen, sans)} (my chances ${mine(l, stm)}%)`;
  }).join(' | ')}`);
  return out.join('\n');
}

// ------------------------------------------------------------------ best move, explained
// For any move (yours in the game, or one you try on the board): what Stockfish wanted
// instead, and why, all from the engine line and board facts. Perspective: the mover.
const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
function ease(words) { // how easy a move's purpose is to see: concrete gains score high, quiet engine ideas 0
  const w = words.join(' ');
  let s = 0;
  if (/checkmate/.test(w)) s += 9;
  if (/for free/.test(w)) s += 4; else if (/takes/.test(w)) s += 2;
  if (/out of danger|protects/.test(w)) s += 3;
  if (/a fork/.test(w)) s += 2;
  if (/castles|develops|passed pawn|claims space/.test(w)) s += 2;
  if (/gives check/.test(w)) s += 1;
  return s;
}
export function bestExplain(m) {
  const best = m.best && m.best[0];
  if (!best || !best.uci.length) return null;
  const me = m.color[0];
  const isBest = best.uci[0] === m.uci;
  const { d, words } = moveDoes(m.fenBefore, best.uci[0], 'your');
  if (!d) return null;
  const why = words.slice(0, 3);
  const steps = walk(m.fenBefore, best.uci, me, 6);
  const later = steps.slice(1).filter((s) => s.who === 'You' && s.words.length && !s.recapture);
  // pieces your move leaves hanging that the best move keeps safe
  const sq = (fen) => new Set(loose(new Chess(fen), me).map((p) => p.square));
  const afterYours = loose(new Chess(m.fenAfter), me), afterBest = sq(d.fenAfter);
  const exposed = isBest ? [] : afterYours.filter((p) => p.square !== m.uci.slice(2, 4) && !afterBest.has(p.square)).slice(0, 2);
  const played = isBest ? null : moveDoes(m.fenBefore, m.uci, 'your');
  // A simpler move that is nearly as good: when the engine's top move is a quiet idea that is
  // hard to see, and one of its other top moves does something concrete and keeps (almost) as much.
  let easy = null;
  if (!isBest && m.cls && ease(words) <= 1) { // only where your move was an error
    for (const l of m.best.slice(1)) {
      if (!l.uci.length || l.uci[0] === m.uci || best.win - l.win > 5 || l.win < m.winAfter + 5) continue;
      const r = moveDoes(m.fenBefore, l.uci[0], 'your');
      if (r.d && ease(r.words) >= 2) { easy = { san: r.d.san, text: numbered(m.fenBefore, [r.d.san]), win: l.win, why: r.words.slice(0, 2) }; break; }
    }
  }
  return { easy, isBest, san: d.san, text: numbered(m.fenBefore, [d.san]), win: best.win, yourWin: m.winAfter, drop: m.drop,
    why, later, steps, exposed: exposed.map((p) => `your ${PIECE[p.type]} on ${p.square}`), played,
    alts: m.best.slice(1).filter((l) => l.uci[0] !== m.uci && best.win - l.win < 4).map((l) => l.san[0]),
    line: { fen: m.fenBefore, ucis: best.uci.slice(0, 8) } };
}

export function bestHtml(b, m) {
  if (!b) return '';
  const bits = [];
  if (b.isBest) {
    bits.push(`<p><b>★ ${esc(b.text)} is Stockfish's top choice.</b>${b.why.length ? ` Why it works: ${esc(b.why.join(', and '))}.` : ''}</p>`);
    if (b.later.length) bits.push(`<p>The idea: next comes ${esc(b.later[0].text)}, which ${esc(b.later[0].words[0].replace(/^it /, ''))}.</p>`);
    if (b.alts.length) bits.push(`<p class="small muted">Also fine here: ${esc(b.alts.join(', '))}.</p>`);
    return `<div class="best"><div class="k">Best move</div>${bits.join('')}</div>`;
  }
  const close = b.drop < 3;
  bits.push(`<p><b>${close ? 'Stockfish slightly prefers' : 'Best was'} ${esc(b.text)}</b> <span class="muted">(${Math.round(b.win)}% for you, against ${Math.round(b.yourWin)}% after ${esc(m.san)})</span></p>`);
  const why = [];
  if (b.why.length) why.push(`it ${b.why.map((w) => w.replace(/^it /, '')).join(', and ')}`);
  if (b.exposed.length) why.push(`after ${m.san}, ${b.exposed.join(' and ')} ${b.exposed.length > 1 ? 'are' : 'is'} loose; after ${b.san} ${b.exposed.length > 1 ? 'they are' : 'it is'} safe`);
  if (b.later.length) why.push(`next comes ${b.later[0].text}, which ${b.later[0].words[0].replace(/^it /, '')}`);
  if (why.length) bits.push(`<p><b>Why:</b> ${esc(why.join('; '))}.</p>`);
  else bits.push('<p><b>Why:</b> it keeps your position more solid. The difference shows only deeper in the line below.</p>');
  if (b.played && b.played.words.length && !close) bits.push(`<p class="small">Your ${esc(m.san)} ${esc(b.played.words.slice(0, 2).join(', and ').replace(/^it /, ''))}, but that wasn't the priority here.</p>`);
  if (b.easy) bits.push(`<p class="easy"><b>Easier and nearly as good:</b> ${esc(b.easy.text)} <span class="muted">(${Math.round(b.easy.win)}% for you)</span>${b.easy.why.length ? `: it ${esc(b.easy.why.map((w) => w.replace(/^it /, '')).join(', and '))}` : ''}. ${esc(b.san)} is the engine's finer move; ${esc(b.easy.san)} is the one to look for at your level.</p>`);
  bits.push(`<ol class="walk">${b.steps.slice(0, 5).map((s) => `<li><b>${esc(s.text)}</b> <span class="muted">${esc(s.who)}</span>${s.words.length ? `: ${esc(s.words.slice(0, 2).join(', and '))}` : ''}</li>`).join('')}</ol>`);
  bits.push('<button class="chip primary" data-best="1">▶ Play the best move on the board</button>');
  return `<div class="best"><div class="k">Best move</div>${bits.join('')}</div>`;
}

const LET = { n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };
export const PIECE_LABEL = (p) => `${LET[p.type]} on ${p.square}`;
export function worstHtml(pr) {
  const w = pr.worst; if (!w) return '';
  const key = worstPrinciple(w), pp = key && PRINCIPLES[key];
  let eng = '';
  if (w.engine === 'agrees' && w.engineSan) eng = ` Stockfish's top move, ${w.engineSan}, does exactly this.`;
  else if (w.engine === 'moves it' && w.engineSan) eng = ` Stockfish's top move, ${w.engineSan}, also improves this piece.`;
  else if (w.engine === 'other' && w.engineSan && pr.myTurn) eng = ` (First things first: Stockfish's top move right now is ${w.engineSan}.)`;
  return `<p><b>Worst piece: ${esc(PIECE_LABEL(w))}</b>, ${esc(w.why)}.${w.idea ? ` ${esc(w.idea)}` : ''}${esc(eng)}</p>
    ${pp ? `<p class="small"><b>${esc(pp.title)}.</b> ${esc(pp.rule)}</p>` : ''}`;
}
export function piecesCardHtml(pr) {
  if (!pr || (!pr.pieces.length && !pr.plans.length)) return '';
  const bad = pr.pieces.filter((p) => !p.notes[0].good), good = pr.pieces.filter((p) => p.notes[0].good);
  const row = (p) => `<li>${p.notes[0].good ? '✓' : '✗'} <b>${esc(PIECE_LABEL(p))}</b>: ${esc(p.notes[0].text)}</li>`;
  return `<div class="pos pieces"><div class="k">Your pieces and plan</div>
    ${pr.worst ? worstHtml(pr) : ''}
    ${pr.plans.length ? `<p><b>Plan:</b> ${esc(pr.plans[0].text)}</p>` : ''}
    ${bad.length + good.length > (pr.worst ? 1 : 0) || pr.plans.length > 1 ? `<details><summary>Notes on your pieces${pr.plans.length > 1 ? ' and more plans' : ''}</summary>
      <ul class="plist">${[...bad, ...good].map(row).join('')}</ul>${pr.plans.slice(1).map((x) => `<p>${esc(x.text)}</p>`).join('')}</details>` : ''}</div>`;
}
