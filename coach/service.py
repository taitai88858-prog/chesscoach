"""Install the watcher as a background service: launchd (macOS), systemd --user
(Linux) or a logon task (Windows)."""
from __future__ import annotations

import os
import platform
import subprocess
import sys
from pathlib import Path

from . import config

LABEL = "com.chesscoach.watcher"


def _path_env() -> str:
    """PATH for the service: services start with a minimal PATH, so include the
    directories where stockfish and claude live."""
    dirs = []
    for exe in (config.stockfish_path(), config.claude_path(), sys.executable):
        if exe:
            dirs.append(str(Path(exe).parent))
    dirs += os.environ.get("PATH", "").split(os.pathsep)
    seen, out = set(), []
    for d in dirs:
        if d and d not in seen:
            seen.add(d)
            out.append(d)
    return os.pathsep.join(out)


def install() -> str:
    system = platform.system()
    script = str(config.ROOT / "coach.py")
    py = sys.executable
    config.ensure_dirs()
    log = str(config.LOG_PATH)
    if system == "Darwin":
        plist = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"
        plist.parent.mkdir(parents=True, exist_ok=True)
        plist.write_text(f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
 <key>Label</key><string>{LABEL}</string>
 <key>ProgramArguments</key><array><string>{py}</string><string>{script}</string><string>watch</string></array>
 <key>WorkingDirectory</key><string>{config.ROOT}</string>
 <key>EnvironmentVariables</key><dict><key>PATH</key><string>{_path_env()}</string></dict>
 <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
 <key>ProcessType</key><string>Background</string>
 <key>StandardOutPath</key><string>{log}</string><key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
""")
        subprocess.run(["launchctl", "unload", str(plist)], capture_output=True)
        subprocess.run(["launchctl", "load", "-w", str(plist)], check=True)
        return f"launchd agent installed: {plist}\nLogs: {log}\nStop: python3 coach.py uninstall-service"
    if system == "Linux":
        unit = Path.home() / ".config/systemd/user/chess-coach.service"
        unit.parent.mkdir(parents=True, exist_ok=True)
        unit.write_text(f"""[Unit]
Description=Chess coach: reviews every finished Lichess game
After=network-online.target

[Service]
ExecStart={py} {script} watch
WorkingDirectory={config.ROOT}
Environment=PATH={_path_env()}
PassEnvironment=DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
""")
        subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
        subprocess.run(["systemctl", "--user", "enable", "--now", "chess-coach.service"], check=True)
        return (f"systemd user service installed: {unit}\n"
                "Status: systemctl --user status chess-coach\nLogs: journalctl --user -u chess-coach -f")
    if system == "Windows":
        pyw = Path(py).with_name("pythonw.exe")
        exe = str(pyw if pyw.exists() else py)
        cmd = f'"{exe}" "{script}" watch'
        subprocess.run(["schtasks", "/Create", "/F", "/SC", "ONLOGON", "/RL", "LIMITED",
                        "/TN", "ChessCoachWatcher", "/TR", cmd], check=True)
        subprocess.run(["schtasks", "/Run", "/TN", "ChessCoachWatcher"], check=False)
        return "Scheduled task 'ChessCoachWatcher' installed (runs at logon, started now)."
    raise SystemExit(f"Unsupported OS: {system}. Run `python3 coach.py watch` instead.")


def uninstall() -> str:
    system = platform.system()
    if system == "Darwin":
        plist = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"
        subprocess.run(["launchctl", "unload", "-w", str(plist)], capture_output=True)
        plist.unlink(missing_ok=True)
        return "launchd agent removed."
    if system == "Linux":
        subprocess.run(["systemctl", "--user", "disable", "--now", "chess-coach.service"], capture_output=True)
        (Path.home() / ".config/systemd/user/chess-coach.service").unlink(missing_ok=True)
        subprocess.run(["systemctl", "--user", "daemon-reload"], capture_output=True)
        return "systemd user service removed."
    if system == "Windows":
        subprocess.run(["schtasks", "/Delete", "/F", "/TN", "ChessCoachWatcher"], capture_output=True)
        return "Scheduled task removed."
    return "Nothing to remove."
