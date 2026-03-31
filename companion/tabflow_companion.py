#!/usr/bin/env python3
"""
TabFlow Companion v2.0
Cross-platform HTTP server that controls OS application windows.
Listens on http://localhost:27843

Supported platforms:
  Windows  — via pywin32 (win32gui / win32con) or PowerShell fallback
  macOS    — via Appscript / osascript
  Linux    — via GNOME Shell DBus (Wayland), wmctrl / xdotool (X11)

Usage:
  python3 tabflow_companion.py
"""

import sys
import os
import re
import json
import time
import threading
import subprocess
import platform
import signal
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse

PORT = 27843
PLATFORM = platform.system()   # 'Windows', 'Darwin', 'Linux'

# ─────────────────────────────────────────────────────────────────────────────
# Platform-specific window management
# ─────────────────────────────────────────────────────────────────────────────

class WindowManager:
    def __init__(self):
        self.excluded_pids = set()
        self._apps = []
        self._idx  = 0
        self._lock = threading.Lock()
        self._is_wayland = False   # set by _detect_backend
        self._x11_cmd    = None    # wmctrl or xdotool, if available alongside Wayland
        self._backend = self._detect_backend()
        print(f"[TabFlow] Platform: {PLATFORM}, backend: {self._backend}, wayland: {self._is_wayland}")

    def _detect_backend(self):
        if PLATFORM == 'Windows':
            try:
                import win32gui, win32con, win32process  # noqa
                return 'win32'
            except ImportError:
                return 'powershell'
        elif PLATFORM == 'Darwin':
            # Try pyobjc first, fall back to osascript
            try:
                from AppKit import NSWorkspace  # noqa
                return 'appkit'
            except ImportError:
                return 'osascript'
        else:
            # Linux — detect Wayland vs X11
            self._is_wayland = (
                os.environ.get('WAYLAND_DISPLAY') is not None or
                os.environ.get('XDG_SESSION_TYPE', '').lower() == 'wayland'
            )

            # Keep track of any X11 helper available (useful even on Wayland for XWayland apps)
            for cmd in ['wmctrl', 'xdotool']:
                if subprocess.run(['which', cmd], capture_output=True).returncode == 0:
                    self._x11_cmd = cmd
                    break

            if self._is_wayland:
                # Best: AT-SPI2 sees ALL Wayland windows natively (pre-installed on Ubuntu GNOME)
                if self._atspi_available():
                    return 'atspi'
                # Older GNOME (<= 44): Shell.Eval works for listing + focusing
                if self._gnome_shell_available():
                    return 'gnome-shell'
                # X11 helper covers XWayland apps only
                if self._x11_cmd:
                    return self._x11_cmd
                # Last resort: scan /proc for GUI processes
                return 'wayland-ps'
            else:
                if self._x11_cmd:
                    return self._x11_cmd
                return 'xdg'

    def _atspi_available(self):
        """Return True if python3-gi + AT-SPI2 are available (pre-installed on Ubuntu GNOME)."""
        try:
            import gi
            gi.require_version('Atspi', '2.0')
            from gi.repository import Atspi
            Atspi.init()
            return Atspi.get_desktop(0) is not None
        except Exception:
            return False

    def _gnome_shell_available(self):
        """Return True if GNOME Shell DBus Eval is accessible (GNOME <= 44)."""
        try:
            r = subprocess.run(
                ['gdbus', 'call', '--session',
                 '--dest', 'org.gnome.Shell',
                 '--object-path', '/org/gnome/Shell',
                 '--method', 'org.gnome.Shell.Eval', '"typeof global"'],
                capture_output=True, timeout=3
            )
            return r.returncode == 0 and b'true' in r.stdout
        except Exception:
            return False

    # window-calls extension DBus constants
    _WC_DEST   = 'org.gnome.Shell'
    _WC_PATH   = '/org/gnome/Shell/Extensions/Windows'
    _WC_IFACE  = 'org.gnome.Shell.Extensions.Windows'

    def _window_calls_available(self):
        """Return True if the window-calls GNOME extension is installed and active."""
        try:
            r = subprocess.run(
                ['gdbus', 'call', '--session',
                 '--dest', self._WC_DEST,
                 '--object-path', self._WC_PATH,
                 '--method', f'{self._WC_IFACE}.List'],
                capture_output=True, timeout=3
            )
            return r.returncode == 0
        except Exception:
            return False

    # ── List open applications ─────────────────────────────────
    def list_apps(self):
        try:
            if PLATFORM == 'Windows':
                return self._list_windows_win()
            elif PLATFORM == 'Darwin':
                return self._list_windows_mac()
            else:
                return self._list_windows_linux()
        except Exception as e:
            print(f"[TabFlow] list_apps error: {e}")
            return []

    def _list_windows_win(self):
        apps = []
        if self._backend == 'win32':
            import win32gui, win32process
            def enum_cb(hwnd, _):
                if not win32gui.IsWindowVisible(hwnd): return
                if not win32gui.GetWindowText(hwnd).strip(): return
                _, pid = win32process.GetWindowThreadProcessId(hwnd)
                title = win32gui.GetWindowText(hwnd)
                apps.append({ 'hwnd': hwnd, 'pid': pid, 'title': title })
            win32gui.EnumWindows(enum_cb, None)
        else:
            # PowerShell fallback
            ps = (
                "Get-Process | Where-Object {$_.MainWindowTitle -ne ''} | "
                "Select-Object Id,MainWindowTitle | ConvertTo-Json"
            )
            out = subprocess.check_output(['powershell', '-Command', ps], timeout=5).decode()
            rows = json.loads(out) if out.strip() else []
            if isinstance(rows, dict): rows = [rows]
            for r in rows:
                apps.append({ 'hwnd': None, 'pid': r['Id'], 'title': r['MainWindowTitle'] })
        return [a for a in apps if a['pid'] not in self.excluded_pids]

    def _list_windows_mac(self):
        script = '''
        tell application "System Events"
            set appList to {}
            repeat with proc in (application processes whose background only is false)
                set end of appList to {name:name of proc, pid:(unix id of proc) as integer}
            end repeat
            return appList
        end tell
        '''
        try:
            out = subprocess.check_output(['osascript', '-e', script], timeout=8).decode().strip()
            apps = []
            # Parse AppleScript record list
            for part in out.split(', pid:'):
                pass
            # Simpler: use System Events via JSON-friendly script
            script2 = '''
            tell application "System Events"
                set procs to application processes whose background only is false
                set out to ""
                repeat with p in procs
                    set out to out & (name of p) & "|" & (unix id of p) & "\n"
                end repeat
                return out
            end tell
            '''
            out2 = subprocess.check_output(['osascript', '-e', script2], timeout=8).decode()
            apps = []
            for line in out2.strip().split('\n'):
                if '|' in line:
                    name, pid = line.strip().rsplit('|', 1)
                    try:
                        apps.append({ 'hwnd': None, 'pid': int(pid), 'title': name.strip() })
                    except ValueError:
                        pass
            return [a for a in apps if a['pid'] not in self.excluded_pids]
        except Exception as e:
            print(f"[TabFlow] mac list error: {e}")
            return []

    # Processes that are GNOME infrastructure, not user-facing apps
    _ATSPI_SKIP = frozenset({
        'gnome-shell', 'gsd-media-keys', 'gsd-color', 'gsd-keyboard', 'gsd-wacom',
        'gsd-power', 'gsd-xsettings', 'ibus-extension-gtk3', 'ibus-x11',
        'xdg-desktop-portal-gtk', 'xdg-desktop-portal-gnome', 'xdg-permission-store',
        'evolution-alarm-notify', 'gjs', 'dconf-service', 'at-spi-bus-launcher',
        'at-spi2-registryd', 'ibus-daemon', 'ibus-memconf', 'ibus-portal',
    })

    def _list_windows_linux(self):
        if self._backend == 'atspi':
            return self._list_atspi()
        elif self._backend == 'gnome-shell':
            # Merge GNOME Shell windows (native Wayland) + XWayland windows (if x11 helper available)
            apps = self._list_gnome_shell()
            if self._x11_cmd:
                seen_pids = {a['pid'] for a in apps}
                for a in self._list_x11():
                    if a['pid'] not in seen_pids:
                        apps.append(a)
                        seen_pids.add(a['pid'])
            return apps
        elif self._backend in ('wmctrl', 'xdotool'):
            return self._list_x11()
        elif self._backend == 'wayland-ps':
            return self._list_wayland_ps()
        return []

    def _list_atspi(self):
        """List GUI apps via AT-SPI2 — works natively on Wayland GNOME without any extra tools."""
        try:
            import gi
            gi.require_version('Atspi', '2.0')
            from gi.repository import Atspi
            Atspi.init()
            desktop = Atspi.get_desktop(0)
            apps = []
            for i in range(desktop.get_child_count()):
                app_node = desktop.get_child_at_index(i)
                if not app_node:
                    continue
                name = app_node.get_name()
                pid  = app_node.get_process_id()
                if not name or name in self._ATSPI_SKIP or pid in self.excluded_pids:
                    continue
                # Walk the app's children to find the first visible window title
                title = name
                for j in range(min(app_node.get_child_count(), 8)):
                    win = app_node.get_child_at_index(j)
                    if not win:
                        continue
                    try:
                        role = win.get_role()
                        if role in (Atspi.Role.FRAME, Atspi.Role.WINDOW, Atspi.Role.DIALOG):
                            t = win.get_name()
                            if t:
                                title = t
                                break
                    except Exception:
                        pass
                apps.append({'hwnd': None, 'pid': pid, 'title': title, '_app_name': name})
            return apps
        except Exception as e:
            print(f'[TabFlow] atspi list error: {e}')
            return []

    def _list_x11(self):
        """List windows via wmctrl or xdotool (X11 / XWayland)."""
        apps = []
        if self._x11_cmd == 'wmctrl' or self._backend == 'wmctrl':
            try:
                out = subprocess.check_output(['wmctrl', '-lp'], timeout=5).decode()
                for line in out.strip().split('\n'):
                    parts = line.split(None, 4)
                    if len(parts) >= 5:
                        pid   = int(parts[2]) if parts[2].isdigit() else 0
                        title = parts[4]
                        if title and title != '(null)':
                            apps.append({ 'hwnd': parts[0], 'pid': pid, 'title': title })
            except Exception as e:
                print(f"[TabFlow] wmctrl list error: {e}")
        elif self._x11_cmd == 'xdotool' or self._backend == 'xdotool':
            try:
                out = subprocess.check_output(
                    ['xdotool', 'search', '--onlyvisible', '--name', ''], timeout=5
                ).decode()
                for wid in out.strip().split('\n')[:30]:
                    wid = wid.strip()
                    if not wid:
                        continue
                    try:
                        name = subprocess.check_output(['xdotool', 'getwindowname', wid], timeout=2).decode().strip()
                        pid  = subprocess.check_output(['xdotool', 'getwindowpid',  wid], timeout=2).decode().strip()
                        if name:
                            apps.append({ 'hwnd': wid, 'pid': int(pid) if pid.isdigit() else 0, 'title': name })
                    except Exception:
                        pass
            except Exception as e:
                print(f"[TabFlow] xdotool list error: {e}")
        return [a for a in apps if a['pid'] not in self.excluded_pids]

    def _list_gnome_shell(self):
        """List windows via GNOME Shell DBus Eval (native Wayland windows on GNOME)."""
        js = (
            'JSON.stringify('
            'global.get_window_actors()'
            '.map(function(a){return a.meta_window;})'
            '.filter(function(w){return !w.is_skip_taskbar()&&!!w.get_title();})'
            '.map(function(w){return {title:w.get_title(),pid:w.get_pid(),id:w.get_id()};})'
            ')'
        )
        try:
            out = subprocess.check_output(
                ['gdbus', 'call', '--session',
                 '--dest', 'org.gnome.Shell',
                 '--object-path', '/org/gnome/Shell',
                 '--method', 'org.gnome.Shell.Eval', js],
                timeout=5
            ).decode()
            # gdbus returns:  (true, '[{...}]')
            # Extract the JSON array from the response
            idx = out.find('[')
            end = out.rfind(']')
            if idx != -1 and end > idx:
                windows = json.loads(out[idx:end + 1])
                return [
                    {'hwnd': str(w['id']), 'pid': w['pid'], 'title': w['title']}
                    for w in windows
                    if w.get('title') and w.get('pid', 0) not in self.excluded_pids
                ]
        except Exception as e:
            print(f"[TabFlow] gnome-shell list error: {e}")
        return []

    def _list_wayland_ps(self):
        """Last-resort fallback: scan /proc for processes connected to the Wayland/X display."""
        apps = []
        try:
            out = subprocess.check_output(
                ['ps', '-eo', 'pid,comm', '--no-headers'], timeout=5
            ).decode()
            _skip = {'ps', 'grep', 'python3', 'python', 'bash', 'sh', 'dash',
                     'systemd', 'dbus-daemon', 'kworker', 'migration', 'ksoftirqd'}
            for line in out.strip().split('\n'):
                parts = line.split(None, 1)
                if len(parts) < 2:
                    continue
                try:
                    pid = int(parts[0])
                except ValueError:
                    continue
                comm = parts[1].strip()
                if comm in _skip or pid in self.excluded_pids:
                    continue
                # Only include processes that have a display connection
                env_path = f'/proc/{pid}/environ'
                try:
                    env = open(env_path, 'rb').read().decode('utf-8', errors='replace')
                    if 'WAYLAND_DISPLAY=' not in env and 'DISPLAY=' not in env:
                        continue
                except (PermissionError, FileNotFoundError):
                    continue
                apps.append({'hwnd': None, 'pid': pid, 'title': comm})
        except Exception as e:
            print(f"[TabFlow] wayland-ps list error: {e}")
        return apps

    # ── Focus a specific window ───────────────────────────────
    def focus_window(self, app):
        try:
            if PLATFORM == 'Windows':
                self._focus_win(app)
            elif PLATFORM == 'Darwin':
                self._focus_mac(app)
            else:
                self._focus_linux(app)
        except Exception as e:
            print(f"[TabFlow] focus error: {e}")

    def _focus_win(self, app):
        if self._backend == 'win32':
            import win32gui, win32con
            hwnd = app['hwnd']
            if hwnd:
                if win32gui.IsIconic(hwnd):
                    win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
                win32gui.SetForegroundWindow(hwnd)
        else:
            ps = f"(Get-Process -Id {app['pid']}).MainWindowHandle | ForEach-Object {{ [void][System.Runtime.InteropServices.Marshal]::GetIUnknownForObject($_) }}"
            # Simpler PowerShell focus:
            ps2 = f"""
$wsh = New-Object -ComObject WScript.Shell
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class Win {{
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmd);
}}
'@
$proc = Get-Process -Id {app['pid']} -ErrorAction SilentlyContinue
if ($proc) {{
  [Win]::ShowWindow($proc.MainWindowHandle, 9)
  [Win]::SetForegroundWindow($proc.MainWindowHandle)
}}
"""
            subprocess.run(['powershell', '-Command', ps2], timeout=5, capture_output=True)

    def _focus_mac(self, app):
        script = f'tell application "{app["title"]}" to activate'
        subprocess.run(['osascript', '-e', script], timeout=5, capture_output=True)

    def _focus_linux(self, app):
        if self._backend == 'atspi':
            # Try window-calls extension first (requires: gnome-extensions install window-calls@domandoman.xyz)
            if not self._focus_window_calls(app):
                # Fall back to X11 tools if the app happens to have an XWayland window
                if self._x11_cmd == 'wmctrl' and app.get('hwnd'):
                    subprocess.run(['wmctrl', '-ia', app['hwnd']], timeout=5, capture_output=True)
                elif self._x11_cmd == 'xdotool' and app.get('hwnd'):
                    subprocess.run(['xdotool', 'windowactivate', '--sync', app['hwnd']], timeout=5, capture_output=True)
                else:
                    print(f"[TabFlow] ⚠ Cannot focus '{app.get('title')}' — install window-calls extension for Wayland focusing")
        elif self._backend == 'gnome-shell':
            self._focus_gnome_shell(app)
        elif self._backend == 'wmctrl' and app.get('hwnd'):
            subprocess.run(['wmctrl', '-ia', app['hwnd']], timeout=5, capture_output=True)
        elif self._backend == 'xdotool' and app.get('hwnd'):
            subprocess.run(['xdotool', 'windowactivate', '--sync', app['hwnd']], timeout=5, capture_output=True)

    def _focus_window_calls(self, app):
        """Focus via window-calls GNOME extension (works on GNOME 45+ Wayland)."""
        pid = app.get('pid')
        if not pid:
            return False
        try:
            # Get JSON window list from the extension (returns a JSON string directly)
            r = subprocess.run(
                ['gdbus', 'call', '--session',
                 '--dest', self._WC_DEST,
                 '--object-path', self._WC_PATH,
                 '--method', f'{self._WC_IFACE}.List'],
                capture_output=True, timeout=3
            )
            if r.returncode != 0:
                return False
            # Parse: ('[{...json...}]',)  — extract JSON array
            out = r.stdout.decode()
            idx = out.find('[')
            end = out.rfind(']')
            if idx == -1 or end <= idx:
                return False
            windows = json.loads(out[idx:end + 1])
            # Find windows matching our PID, activate the first one
            for win in windows:
                if win.get('pid') == pid:
                    win_id = win['id']
                    subprocess.run(
                        ['gdbus', 'call', '--session',
                         '--dest', self._WC_DEST,
                         '--object-path', self._WC_PATH,
                         '--method', f'{self._WC_IFACE}.Activate',
                         f'uint32 {win_id}'],
                        capture_output=True, timeout=3
                    )
                    return True
            return False
        except Exception as e:
            print(f'[TabFlow] window-calls focus error: {e}')
            return False

    def _focus_gnome_shell(self, app):
        """Focus a window on Wayland GNOME using DBus Eval."""
        pid   = app.get('pid')
        hwnd  = app.get('hwnd')  # GNOME window id (string of int)

        # Prefer window-id match (exact), fall back to PID match
        if hwnd:
            js = (
                f'(function(){{'
                f'var ws=global.get_window_actors().map(function(a){{return a.meta_window;}});'
                f'var w=ws.filter(function(w){{return w.get_id()==={hwnd};}});'
                f'if(!w.length)w=ws.filter(function(w){{return w.get_pid()==={pid};}});'
                f'if(w[0]){{w[0].get_workspace().activate(0);w[0].activate(0);}}'
                f'}})();'
            )
        else:
            js = (
                f'(function(){{'
                f'var w=global.get_window_actors().map(function(a){{return a.meta_window;}})'
                f'.filter(function(w){{return w.get_pid()==={pid};}});'
                f'if(w[0]){{w[0].get_workspace().activate(0);w[0].activate(0);}}'
                f'}})();'
            )
        try:
            subprocess.run(
                ['gdbus', 'call', '--session',
                 '--dest', 'org.gnome.Shell',
                 '--object-path', '/org/gnome/Shell',
                 '--method', 'org.gnome.Shell.Eval', js],
                timeout=5, capture_output=True
            )
        except Exception as e:
            print(f"[TabFlow] gnome-shell focus error: {e}")
            # Try X11 fallback if available and app has an hwnd from XWayland
            if self._x11_cmd == 'wmctrl' and app.get('hwnd'):
                subprocess.run(['wmctrl', '-ia', app['hwnd']], timeout=5, capture_output=True)

    # ── Switch to next app ────────────────────────────────────
    def switch_next(self, direction='forward'):
        with self._lock:
            apps = self.list_apps()
            if not apps: return False
            if self._idx >= len(apps): self._idx = 0
            target = apps[self._idx]
            if direction == 'forward':
                self._idx = (self._idx + 1) % len(apps)
            else:
                self._idx = (self._idx - 1) % len(apps)
            print(f"[TabFlow] Switching to: {target['title']} (pid {target['pid']})")
            self.focus_window(target)
            return True


# ─────────────────────────────────────────────────────────────────────────────
# HTTP Server
# ─────────────────────────────────────────────────────────────────────────────

wm = WindowManager()

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # silence default logging

    def _send_json(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path

        if path == '/ping':
            self._send_json({ 'ok': True, 'platform': PLATFORM, 'version': '2.0' })

        elif path == '/list-apps':
            raw  = wm.list_apps()
            # Strip internal-only keys before sending to the extension
            apps = [{'hwnd': a.get('hwnd'), 'pid': a['pid'], 'title': a['title']} for a in raw]
            self._send_json({ 'ok': True, 'apps': apps, 'count': len(apps) })

        else:
            self._send_json({ 'ok': False, 'error': 'Not found' }, 404)

    def do_POST(self):
        path   = urlparse(self.path).path
        length = int(self.headers.get('Content-Length', 0))
        body   = json.loads(self.rfile.read(length)) if length else {}

        if path == '/switch-next':
            direction = body.get('direction', 'forward')
            ok = wm.switch_next(direction)
            self._send_json({ 'ok': ok })

        elif path == '/focus':
            pid = body.get('pid')
            if pid:
                apps = wm.list_apps()
                match = next((a for a in apps if a['pid'] == pid), None)
                if match:
                    wm.focus_window(match)
                    self._send_json({ 'ok': True })
                else:
                    self._send_json({ 'ok': False, 'error': 'App not found' })
            else:
                self._send_json({ 'ok': False, 'error': 'No pid given' })

        elif path == '/exclude':
            pid = body.get('pid')
            if pid: wm.excluded_pids.add(pid)
            self._send_json({ 'ok': True })

        elif path == '/include':
            pid = body.get('pid')
            if pid: wm.excluded_pids.discard(pid)
            self._send_json({ 'ok': True })

        else:
            self._send_json({ 'ok': False, 'error': 'Not found' }, 404)


# ─────────────────────────────────────────────────────────────────────────────
# Entry point
# ─────────────────────────────────────────────────────────────────────────────

def main():
    server = HTTPServer(('127.0.0.1', PORT), Handler)

    # Graceful shutdown
    def shutdown(sig, frame):
        print('\n[TabFlow] Shutting down companion...')
        threading.Thread(target=server.shutdown).start()
    signal.signal(signal.SIGINT,  shutdown)
    signal.signal(signal.SIGTERM, shutdown)

    print('╔══════════════════════════════════════════╗')
    print('║     TabFlow Companion v2.0               ║')
    print(f'║     Platform: {PLATFORM:<27}║')
    print(f'║     Listening on http://localhost:{PORT}  ║')
    print('║     Press Ctrl+C to stop                 ║')
    print('╚══════════════════════════════════════════╝')

    # Verify dependencies
    if PLATFORM == 'Windows':
        try:
            import win32gui  # noqa
            print('[TabFlow] ✓ pywin32 found — using native Win32 API')
        except ImportError:
            print('[TabFlow] ⚠ pywin32 not found — using PowerShell fallback')
            print('[TabFlow]   Install with: pip install pywin32')
    elif PLATFORM == 'Darwin':
        print('[TabFlow] ✓ Using osascript for macOS window control')
    else:
        backend = wm._backend
        if wm._is_wayland:
            print('[TabFlow] ℹ Wayland session detected')
            if backend == 'atspi':
                print('[TabFlow] ✓ AT-SPI2 active — all Wayland apps visible in the extension')
                if wm._window_calls_available():
                    print('[TabFlow] ✓ window-calls extension found — OS app focusing enabled')
                else:
                    print('[TabFlow] ⚠ window-calls extension not installed — app LISTING works,')
                    print('[TabFlow]   but FOCUSING requires the extension. Install it with:')
                    print('[TabFlow]     gnome-extensions install "window-calls@domandoman.xyz"')
                    print('[TabFlow]   Or install from: https://extensions.gnome.org/extension/4724/')
                    print('[TabFlow]   Then restart GNOME Shell (log out/in) and re-run this companion.')
            elif backend == 'gnome-shell':
                print('[TabFlow] ✓ Using GNOME Shell DBus for Wayland window control')
                if wm._x11_cmd:
                    print(f'[TabFlow] ✓ Also using {wm._x11_cmd} for XWayland apps')
            elif backend in ('wmctrl', 'xdotool'):
                print(f'[TabFlow] ⚠ GNOME Shell DBus unavailable — using {backend} (XWayland apps only)')
                print('[TabFlow]   Native Wayland windows may not appear.')
            elif backend == 'wayland-ps':
                print('[TabFlow] ⚠ Using process scan fallback (focus disabled)')
                print('[TabFlow]   Install python3-gi for full Wayland support:')
                print('[TabFlow]     sudo apt install python3-gi gir1.2-atspi-2.0')
        elif backend in ('wmctrl', 'xdotool'):
            print(f'[TabFlow] ✓ Using {backend} for Linux window control')
        else:
            print('[TabFlow] ⚠ Install wmctrl or xdotool for better Linux support')
            print('[TabFlow]   sudo apt install wmctrl  OR  sudo apt install xdotool')

    print('[TabFlow] Ready — connect the TabFlow browser extension')
    server.serve_forever()

if __name__ == '__main__':
    main()
