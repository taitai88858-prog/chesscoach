// Stockfish (WASM, single-threaded) in a Web Worker, behind a small promise API.
// Searches run one at a time; a new search queued behind a running "infinite" one
// stops it first.

function parseInfo(line) {
  if (!line.startsWith('info') || !line.includes(' pv ')) return null;
  if (line.includes(' lowerbound') || line.includes(' upperbound')) return null;
  const num = (k) => { const m = line.match(new RegExp(' ' + k + ' (-?\\d+)')); return m ? +m[1] : null; };
  const pv = line.split(' pv ')[1].trim().split(/\s+/);
  const mate = num('score mate');
  return { multipv: num('multipv') || 1, depth: num('depth'), nodes: num('nodes'),
           cp: mate === null ? num('score cp') : null, mate, pv };
}

export class Engine {
  constructor(url) {
    this.worker = new Worker(url);
    this.listeners = new Set();
    this.worker.onmessage = (e) => { const l = String(e.data); for (const f of [...this.listeners]) f(l); };
    this.worker.onerror = (e) => { this.error = e.message || 'engine failed to load'; };
    this.queue = Promise.resolve();
    this.running = null;
  }
  send(cmd) { this.worker.postMessage(cmd); }
  waitFor(cmd, token, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.listeners.delete(f); reject(new Error(this.error || 'engine timeout')); }, timeoutMs);
      const f = (l) => { if (l.startsWith(token)) { clearTimeout(t); this.listeners.delete(f); resolve(); } };
      this.listeners.add(f);
      this.send(cmd);
    });
  }
  async init() {
    await this.waitFor('uci', 'uciok');
    this.send('setoption name Hash value 32');
    await this.waitFor('isready', 'readyok');
  }
  // limit: {nodes} | {depth} | {infinite:true}. Lines come back sorted by multipv,
  // scores from the side to move's point of view.
  analyse(fen, { multipv = 3, nodes, depth, infinite, onInfo } = {}) {
    if (this.running && this.running.infinite) this.send('stop');
    const run = () => new Promise((resolve) => {
      const lines = new Map();
      const job = { infinite: !!infinite };
      this.running = job;
      const f = (l) => {
        if (l.startsWith('bestmove')) {
          this.listeners.delete(f);
          this.running = null;
          resolve([...lines.values()].sort((a, b) => a.multipv - b.multipv));
          return;
        }
        const p = parseInfo(l);
        if (p) {
          lines.set(p.multipv, p);
          if (onInfo) onInfo([...lines.values()].sort((a, b) => a.multipv - b.multipv));
        }
      };
      this.listeners.add(f);
      this.send('setoption name MultiPV value ' + multipv);
      this.send('position fen ' + fen);
      this.send(infinite ? 'go depth 24' : nodes ? 'go nodes ' + nodes : 'go depth ' + (depth || 16));
    });
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
  stop() { if (this.running) this.send('stop'); }
}
