"""Settings. Every value can be overridden with an environment variable or a
`config.json` next to coach.py (keys are the lowercase names below)."""
from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_FILE = ROOT / "config.json"
_overrides: dict = {}
if _FILE.exists():
    try:
        _overrides = json.loads(_FILE.read_text())
    except json.JSONDecodeError as e:  # pragma: no cover
        raise SystemExit(f"config.json is not valid JSON: {e}")


def _get(name: str, default, cast=str):
    if name in os.environ:
        return cast(os.environ[name])
    if name.lower() in _overrides:
        return cast(_overrides[name.lower()])
    return default


USERNAME: str = _get("LICHESS_USERNAME", "")  # set by `coach.py setup` (config.json)
LICHESS_TOKEN: str = _get("LICHESS_TOKEN", "")  # optional; raises rate limits
LICHESS_BASE = "https://lichess.org"
EXPLORER_BASE = "https://explorer.lichess.ovh"

DATA_DIR = Path(_get("COACH_DATA_DIR", str(ROOT / "data")))
REPORTS_DIR = Path(_get("COACH_REPORTS_DIR", str(ROOT / "reports")))
DB_PATH = DATA_DIR / "coach.sqlite3"
LOG_PATH = DATA_DIR / "watcher.log"

# Engine
ENGINE_DEPTH: int = _get("ENGINE_DEPTH", 20, int)
ENGINE_MULTIPV: int = _get("ENGINE_MULTIPV", 3, int)
ENGINE_THREADS: int = _get("ENGINE_THREADS", max(1, (os.cpu_count() or 2) - 1), int)
ENGINE_HASH_MB: int = _get("ENGINE_HASH_MB", 256, int)

# Classification thresholds: drop in *your* winning chances (percentage points)
INACCURACY = 10.0
MISTAKE = 20.0
BLUNDER = 30.0

# Time pressure: under this many seconds, or under this fraction of the base time
LOW_CLOCK_SECONDS: float = _get("LOW_CLOCK_SECONDS", 20.0, float)
LOW_CLOCK_FRACTION: float = 0.10

POLL_SECONDS: int = _get("POLL_SECONDS", 60, int)
CLAUDE_BIN: str = _get("CLAUDE_BIN", "claude")
CLAUDE_MODEL: str = _get("CLAUDE_MODEL", "")  # empty = Claude Code's default
CLAUDE_TIMEOUT: int = _get("CLAUDE_TIMEOUT", 300, int)
OPEN_REPORT: str = _get("OPEN_REPORT", "notify")  # notify | always | never


def stockfish_path() -> str | None:
    explicit = _get("STOCKFISH_PATH", "")
    if explicit:
        return explicit
    found = shutil.which("stockfish")
    if found:
        return found
    for cand in (
        "/opt/homebrew/bin/stockfish",
        "/usr/local/bin/stockfish",
        "/usr/games/stockfish",
        "/usr/bin/stockfish",
        "/snap/bin/stockfish",
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Links\stockfish.exe"),
        r"C:\Program Files\Stockfish\stockfish.exe",
    ):
        if os.path.isfile(cand):
            return cand
    return None


def claude_path() -> str | None:
    if os.path.isabs(CLAUDE_BIN) and os.path.isfile(CLAUDE_BIN):
        return CLAUDE_BIN
    found = shutil.which(CLAUDE_BIN)
    if found:
        return found
    for cand in (
        Path.home() / ".claude/local/claude",
        Path.home() / ".local/bin/claude",
        Path("/opt/homebrew/bin/claude"),
        Path("/usr/local/bin/claude"),
    ):
        if cand.is_file():
            return str(cand)
    return None


def save_setting(key: str, value) -> None:
    """Persist a setting in config.json (git-ignored)."""
    data = dict(_overrides)
    data[key.lower()] = value
    _FILE.write_text(json.dumps(data, indent=1) + "\n")


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
