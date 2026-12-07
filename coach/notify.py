"""Desktop notification that opens the report (macOS, Linux, Windows)."""
from __future__ import annotations

import logging
import os
import platform
import shutil
import subprocess
import threading
import webbrowser
from pathlib import Path

from . import config

log = logging.getLogger("coach.notify")


def open_file(path: Path) -> None:
    system = platform.system()
    try:
        if system == "Darwin":
            subprocess.Popen(["open", str(path)])
        elif system == "Windows":
            os.startfile(str(path))  # type: ignore[attr-defined]
        elif shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            webbrowser.open(path.as_uri())
    except Exception as e:  # noqa: BLE001
        log.warning("Could not open %s: %s", path, e)


def _ps_quote(s: str) -> str:
    return s.replace("'", "''")


def notify(title: str, message: str, path: Path) -> str:
    """Show a notification; clicking it (where supported) opens the report.
    Returns which mechanism was used."""
    mode = config.OPEN_REPORT
    system = platform.system()
    uri = path.resolve().as_uri()
    used = "none"
    try:
        if system == "Darwin":
            tn = shutil.which("terminal-notifier") or (
                "/opt/homebrew/bin/terminal-notifier" if Path("/opt/homebrew/bin/terminal-notifier").exists() else None)
            if tn:
                subprocess.Popen([tn, "-title", title, "-message", message, "-open", uri,
                                  "-group", "chess-coach", "-sound", "default"])
                used = "terminal-notifier"
            else:
                script = (f'display notification "{message.replace(chr(34), "")}" '
                          f'with title "{title.replace(chr(34), "")}" sound name "Glass"')
                subprocess.Popen(["osascript", "-e", script])
                used = "osascript"
                if mode != "never":  # osascript notifications can't open files on click
                    open_file(path)
        elif system == "Linux" and shutil.which("notify-send") and (
                os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
                or os.environ.get("DBUS_SESSION_BUS_ADDRESS")):
            def run():
                try:
                    p = subprocess.run(["notify-send", "--app-name=Chess Coach", "--wait",
                                        "--action=open=Open report", title, message],
                                       capture_output=True, text=True, timeout=600)
                    if p.returncode != 0:  # older libnotify without --action
                        subprocess.run(["notify-send", title, message], timeout=30)
                        if mode != "never":
                            open_file(path)
                    elif p.stdout.strip() == "open":
                        open_file(path)
                except Exception as e:  # noqa: BLE001
                    log.warning("notify-send failed: %s", e)
            threading.Thread(target=run, daemon=False).start()
            used = "notify-send"
        elif system == "Windows":
            ps = ("[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null;"
                  "$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);"
                  f"$t = $x.GetElementsByTagName('text'); $t.Item(0).AppendChild($x.CreateTextNode('{_ps_quote(title)}')) > $null;"
                  f"$t.Item(1).AppendChild($x.CreateTextNode('{_ps_quote(message)}')) > $null;"
                  f"$x.DocumentElement.SetAttribute('launch', '{_ps_quote(uri)}');"
                  "$x.DocumentElement.SetAttribute('activationType', 'protocol');"
                  "$n = [Windows.UI.Notifications.ToastNotification]::new($x);"
                  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Chess Coach').Show($n)")
            subprocess.Popen(["powershell", "-NoProfile", "-Command", ps])
            used = "windows-toast"
    except Exception as e:  # noqa: BLE001
        log.warning("Notification failed (%s)", e)
    if mode == "always" and used not in ("osascript",):
        open_file(path)
    if used == "none":
        log.info("No desktop notifier available; report at %s", path)
    return used
