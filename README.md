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
- **The board stays on screen.** In a review the board is pinned at the top and the
  analysis sits in tabs under it: *Game* (graph, game rating, move quality, key moments),
  *Move* (verdict and best move), *Position* (what's going on, threats, engine lines; ⚠
  when there's a threat), *Strategy* (structure, endgame theory, piece placement), *Coach*
  (questions) and *Moves*
  (move list, clock, opening). The tab you pick stays open as you step through the game. On an iPad
  or in landscape, the tabs sit beside the board.
- **An icon on every move.** The square a piece moved to gets a badge: **!!** Brilliant
  (a real sacrifice Stockfish rates best: if they take, you can't just take back as much),
  **!** Great (the only good move, not counting obvious captures, recaptures, escapes or
  forced replies to check), **★** Best, **✓** Excellent (within 2% of best) or Good,
  **📖** Book (still in the named opening), **?!** Inaccuracy, **?** Mistake, **✗** Missed
  win and **??** Blunder. The *Game* tab counts them for both players; tap a row to step
  through your moves of that kind.
- **Brilliancies, found and missed.** When Stockfish's best move was a working sacrifice and
  you played something else that cost you, the *Move* tab says so ("Missed brilliancy:
  Bxh7+ was a sacrifice that works...") and the *Game* tab lists the brilliancies you
  found and missed, with a button to each. Checked with real Stockfish on the Greek gift
  (Bxh7+) and Légal's trap (Nxe5, offering the queen): both get !!, and playing a quiet
  move instead is flagged as a missed brilliancy. Moves you try on the board get badges too.
- **Judged at your level, like Chess.com's Game Review.** By default a move is judged by how much it
  changes the winning chances a player *of your rating* really has, not a perfect engine (the **Coach level**, in Settings
  and on every review's *Game* tab: My rating, a fixed level from Beginner (Chess.com 400) to Expert
  (Chess.com 2100), or Engine for perfect play; switching re-judges the game at once). The curve is fitted on 6,271 analysed Lichess games: below about 1000, a +3
  position scores clearly less often than the Lichess formula assumes, so engine nuances stop being
  called mistakes while a hung piece still is. Chess.com ratings are converted (+300 at club level,
  0 at the top). Accuracy and game rating stay on the Lichess scale. When your move was an error and
  the engine's top move is a hard-to-see quiet idea, the Move tab also shows **"Easier and nearly as
  good"**: one of its other top moves that does something concrete and keeps almost as much.
- **Which principle you broke, and why.** For each of your moves the *Move* tab lists the
  principles it **broke** (✗), **bent** (≈: against the rule, but the engine says it cost nothing
  here) and **followed** (✓), by category: tactics, opening, king safety, piece placement,
  pawn structure, endgame, winning technique and clock. Each one comes with the concrete reason
  ("Your queen comes out with 4 minor pieces still at home, and Nf6 would attack it",
  "f7 pushed your passed pawn on f6; you played something else", "You spent 1.8s on this move
  with 1:58 on your clock"), and a broken one opens to the rule, how to spot it, and puzzles to
  practise it. When you missed the best move, *What f7 does right* lists the principles that
  move follows. The *Game* tab adds **Principles you broke**: each principle, how many times,
  and the costliest one; tap it to step through those moves.
- **Brilliant and great move counts.** Every review's *Move quality* table always shows your
  brilliant (!!) and great (!) moves, even at zero. The games lists show them next to each
  reviewed game, and the home screen totals your brilliant moves, great moves and missed
  brilliancies over your last 30 reviewed games (Lichess and Chess.com together), with a
  link to each.
- **A board that coaches you.** Move pieces for either side and every move is judged.
  You always see **the best move and why**: what it does, what your move left loose that
  it keeps safe, what comes next, and the line. A green arrow marks the best move, and
  **▶ Play the best move** puts it on the board. Example: "✗ Blunder, 56...f4: your
  opponent answers Kxd4. Best was 56...Kf6 (85% vs 50%). Why: it protects your pawn on
  f5 and brings your king toward the centre; next comes 57...Ke6, which attacks their
  rook." Every position also gets a "What's going on" panel: who's better and why, the
  opponent's threats, loose pieces, and the plan.
- **Ask the coach, in the app.** In the *Coach* tab, tap a question such as *Why is Kd2
  bad?*, *What should I have played?*, *What does my opponent want?*, *What are my
  options?* or *Show me the best line*. The answer appears right there, and
  **▶ Play this line on the board** steps through it move by move. In the *Game* tab
  you can also ask *What went wrong?*, *What should I practise?* and *How was my clock?*
- **Piece placement and plans.** Every position gets a *Your pieces and plan* card. It
  shows your worst piece and where it belongs (for example "Knight on a6: on the rim.
  Reroute it: a6 → c7 → e6"), good and bad squares (outposts, good and bad bishops, rooks
  on open files and the 7th rank, the king's safety), and the plan the pawn structure
  calls for: isolated pawn, majorities, passed pawns, weak pawns, bishop pair, space,
  opposite-side castling. Pawn breaks are suggested only when Stockfish's top lines play
  them. Ask *How are my pieces placed?* or *What's the plan here?* for more.
- **Strategy and theory.** The *Strategy* tab names the pawn structure when there is one
  (isolated queen's pawn, hanging pawns, Carlsbad, Maroczy bind, French chain, King's
  Indian chain, Stonewall, open Sicilian) and gives the standard plans for your side and
  what your opponent is aiming for. In endgames it names the type (pawn, rook,
  opposite-coloured bishops, bishop against knight, wrong rook pawn...) and teaches the
  theory: opposition, the rule of the square (worked out for the pawns on the board),
  Lucena and Philidor, trade pieces when ahead and pawns when behind. Recognition is
  from the pawns and material only, so it never invents moves.
- **Deeper opening lines.** In the opening (first 15 moves) the *Position* tab uses
  Lichess's free cloud analysis when Lichess has the position (often depth 40-60), and
  falls back to Stockfish on the phone.
- **Your study plan.** On the home screen, after 3 reviews: what share of the winning
  chances you give away comes from tactics versus strategy, and the three structures,
  endgames or phases where you lose the most, each with what to study, puzzles to practise,
  and a link straight to your costliest moment there.
- **The strategy behind each move.** Under every move the Move tab shows what it changed
  on the board: which pieces got better or worse placed, which became loose, and how
  active each army is. For good moves it also shows why the other candidates fail (Stockfish's
  next-best lines and the reply that punishes them) and how the game goes on.
- **Sacrifices explained.** When Stockfish's line has you giving up material (a pawn, the
  exchange, a piece), the Move tab says what goes for what, what each piece was worth where it
  stood, whether it was already attacked (and what saving it would score), what you get in
  return (development, their king in the centre, colour complexes, the bishop pair, passed
  pawns, more active pieces) and whether Stockfish thinks that is enough.
- **What your pieces are worth right now.** The Strategy tab values every piece from where
  it stands: the textbook value (pawn 1, knight 3, bishop 3, rook 5, queen 9) adjusted for
  safe squares, outposts, open files, the 7th rank, passed, isolated or doubled pawns and bad
  bishops. These are rough board-based numbers, not Stockfish's, and loose pieces are marked.
- **Game rating and form rating.** Each review shows your rating and rating change, plus
  an engine *game rating*: the rating you played at in that game. The home screen shows
  your *form rating*: your last 10 reviews (at least 5) taken together. Both come from a
  model fitted on 8,600 analysed Lichess blitz games. It uses only the quality of your own
  moves: accuracy, centipawn loss and the rate of blunders and mistakes. One game says
  little, so the estimate starts from a typical Lichess player and moves only as far as
  your moves justify (a great game nudges it up instead of jumping to 2400+). On players
  held out of the fit, one game is typically off by about ±230 points and the 10-game form
  rating by about ±210. Below about 1200 the model can barely tell ratings apart, so
  low-rated players read high. Details are in
  `docs/js/gamerating.js`.
- **Chess.com too.** Add your Chess.com username (tap the username button) and switch the
  home screen between *Lichess* and *Chess.com*. Chess.com games come from Chess.com's free
  public API (no account or key) and get the full coaching: Stockfish on your phone,
  badges, strategy, chat. You can also paste a chess.com game link, or look at another
  Chess.com player's games. Chess.com has no public engine, so the analysis is the app's
  own; when you reviewed a game on Chess.com, its accuracy numbers are shown beside ours
  (the formulas differ, so they won't match). The game rating stays on the Lichess scale.
  Chess.com doesn't publish games in progress, so there is no "waiting for your game to
  end": open the app after the game. The computer pipeline (`coach.py`) is Lichess only.
- **Any game, anyone's games.** *Your games* lists your recent Lichess games: tap one to
  review it, and *Load older games* goes further back. Type another player's username to
  browse their games, or paste any game link.
- **Your data stays on the phone.** Your username, reviews and history are stored only
  there.

Apart from the optional Claude answers, everything the phone app says is computed from the
board and from Stockfish. That part doesn't use a language model, so it can't invent lines. **Keep the app open while a review runs**:
iOS pauses web pages in the background.

### Coach chat: free-text questions to Claude (optional, no API key)

The question buttons need nothing extra. If you also want to type your own questions
("why not castle here?") and have Claude answer inside the app, let the app talk to
**Claude Code on your own computer**. Claude Code runs on your own subscription, so no API
key is needed:

```bash
python3 coach.py serve            # prints a pairing code; keep it running
tailscale serve --bg 8765         # private HTTPS address on your tailnet
```

Install [Tailscale](https://tailscale.com) on the computer and on your iPhone, signed in to
the same account. `tailscale serve` prints an address like
`https://my-mac.tail1234.ts.net`. In the app, open Settings → *Claude on your computer*,
enter that address and the pairing code, and tap Connect. A text box then appears under
the board.

- **How it works.** Each question goes to `claude -p` on your computer, along with the
  position, your colour and the Stockfish lines. A fresh depth-18 Stockfish check also
  runs there.
- **Answers are checked.** Every move Claude names is checked against the Stockfish lines
  and for legality. Unverified sentences are re-asked, or removed if they still fail.
- **Cost and limits.** Each question uses your Claude plan like any Claude Code prompt.
  It only works while the computer is awake and `serve` is running.
- **Keep it private.** It is for you only. Don't share the address or the code. Anthropic
  doesn't allow offering your Claude subscription to other people through an app.

Why not call Claude straight from the web page? Without an API key, a website has no
sanctioned way to use your Claude plan. Your own Claude Code is the supported route.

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
