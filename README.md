# Chess Coach

A personal chess coach for Lichess. It checks your account every minute, and when you finish a game
it does three things:

1. **Engine review.** Stockfish searches every position at depth 20 with MultiPV 3.
   Evals are converted to win% (the Lichess formula), and each move is classified by how
   much it dropped your winning chances: inaccuracy ≥10, mistake ≥20, blunder ≥30 points.
   It also flags missed wins and mates, the critical moment, the game phase, tactical
   motifs, time pressure and your Lichess-style accuracy.
2. **GM coaching.** `claude -p` (headless Claude Code, no API key) receives the engine
   data and your history. It returns the 2–3 most instructive lessons, comments on the
   opening and on your clock use, all pitched at your rating. Every variation in the
   report is printed from Stockfish output and replayed with python-chess. Moves that
   Claude mentions in its prose are checked too, and anything unverifiable is sent back
   for a rewrite or removed.
3. **Delivery.** An HTML report lands in `./reports`, with board diagrams of the key
   moments and an eval graph, and a desktop notification opens it.

Every game and every move is stored in SQLite (`data/coach.sqlite3`). Trend analysis
covers recurring motifs, best and worst openings, and blunders under time pressure. Each
Monday you also get a weekly report with a training plan and Lichess puzzle-theme links.

## Setup (4 commands)

Needs Python 3.9+ and, for coaching, [Claude Code](https://claude.com/claude-code)
installed and logged in (`claude` on your PATH).

```bash
cd chess-coach
python3 -m pip install -r requirements.txt      # python-chess, the only dependency
python3 coach.py setup                          # installs Stockfish (brew / apt / winget), checks everything
python3 coach.py review latest                  # end-to-end test on your most recent game
python3 coach.py install-service                # watcher at login: launchd / systemd --user / Task Scheduler
```

On macOS, `brew install terminal-notifier` is optional. With it, clicking the
notification opens the report. Without it, the report opens on its own.

`setup` asks for your Lichess username and saves it in `config.json`, which git ignores.
Other settings go in the same file or in environment variables, for example
`{"lichess_username": "you", "engine_depth": 18}`. See `coach/config.py`.

## Daily use

| Command | What it does |
|---|---|
| `python3 coach.py watch` | Runs the watcher in the foreground. This is what the service runs. |
| `python3 coach.py review [GAME_ID\|URL\|latest]` | Reviews one game. Add `--force` to redo it, `--no-claude` for engine-only coaching. |
| `python3 coach.py backfill 20` | Reviews your last 20 games to build up your history. |
| `python3 coach.py weekly` | Weekly summary and training plan, also generated automatically on Mondays. |
| `python3 coach.py stats [--days 7]` | Trends as JSON. |
| `python3 coach.py moment last 23` | Full engine data for your move 23 of the last game. |
| `python3 coach.py check "<FEN>" e4 e5` | Fresh Stockfish check. Rejects illegal moves. |
| `python3 coach.py uninstall-service` | Stops and removes the watcher. |

**Ask the coach:** run `claude` in this folder. `CLAUDE.md` turns Claude Code into your
coach, so you can ask things like *"review my last game"*, *"why was move 23 bad?"* or
*"what should I study this week?"*. It answers from your database and runs Stockfish
again to check any line it shows you.

## On your phone (iPhone or Android)

The `docs/` folder is a web app that runs entirely on your phone. It's served free by
GitHub Pages, and Add to Home Screen gives it an app icon.

- **Instant review.** Open it after a game. It finds your finished game, or waits for
  the one you're playing and starts the moment it ends. Stockfish 19 (WebAssembly) then
  analyses every position on the phone itself, in about 30–60 s for a typical game.
- **Key moments, explained.** Each critical moment names the principle you broke
  (*First ask: what does my opponent want?*, *Passed pawns must be pushed*, …), says why
  it works, and gives you a checklist for spotting it at the board.
- **A board that coaches you.** Move pieces for either side and every move is judged,
  for example: "✗ Blunder: your opponent answers Bxa8, taking your rook for free. Better:
  Rd8, it moves your rook out of danger." Every position gets a "What's going on" panel
  covering who's better and why, the opponent's threats, loose pieces, and the plan.
- **Ask the coach.** This button opens the Claude app with the position and the verified
  engine data filled in, so you can talk it through. It uses your normal Claude plan
  and only when you tap it. No API key is needed.
- **Your data stays on the phone.** Your username, reviews and history are stored only
  there.

Everything the phone app says is computed from the board and from Stockfish. It doesn't
use a language model, so it can't invent lines. **Keep the app open while a review runs**:
iOS pauses web pages in the background.

**Publish it.** In a public GitHub repo, go to Settings → Pages → Deploy from a branch,
and choose `main` and `/docs`. Then open `https://<you>.github.io/<repo>/` in Safari and
use Share → Add to Home Screen.

The phone app bundles Stockfish.js and chessground, both GPL-3.0, so this project is
GPL-3.0 (see `LICENSE`).

## How the watcher works

- **Polling.** Every 60s it asks `/api/games/user/{you}?since=…` for newly finished
  games. If that endpoint is unavailable, it falls back to
  `/api/user/{you}/current-game`, which returns your latest game. Lichess's public game
  stream (`/api/stream/games-by-users`) can't be used here: it only carries games where
  *both* players are on the watch list, so it never sees your games against other people.
- **No double processing.** Processed game IDs live in the `processed` table, so a game
  is never analysed twice. Failed reviews are retried at most 3 times.
- **Rate limits.** After an HTTP 429 it waits a full minute, then doubles the wait,
  as Lichess asks. Requests go one at a time.
- **First run.** The watcher only picks up games from the last hour. Use `backfill`
  to pull in older games.
- **Token.** `LICHESS_TOKEN` is optional. It only raises your rate limits and can be
  set in the environment or `config.json`.

## Notes

- **Speed.** A 40-move game takes 2–4 minutes at depth 20 on a laptop. You can lower
  `ENGINE_DEPTH` or raise `ENGINE_THREADS`.
- **Opening theory.** The coach uses the Lichess opening explorer, with games from
  players near your rating, to find where you left book. If the explorer can't be
  reached, it falls back to Lichess's named-opening depth, and the report says which
  source it used.
- **Where things live.** Reports are in `reports/`. Data and logs are in `data/`
  (`data/watcher.log`).
