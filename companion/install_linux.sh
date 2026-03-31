#!/bin/bash
# TabFlow Companion — Linux Installer
set -e

echo ""
echo "╔══════════════════════════════════════════╗"
echo "║   TabFlow Companion — Linux Installer    ║"
echo "╚══════════════════════════════════════════╝"
echo ""

# Check Python 3
if ! command -v python3 &>/dev/null; then
    echo "[ERROR] Python 3 not found. Install with: sudo apt install python3"
    exit 1
fi
echo "[OK] Python 3: $(python3 --version)"

# Install wmctrl or xdotool
if command -v wmctrl &>/dev/null; then
    echo "[OK] wmctrl found"
elif command -v xdotool &>/dev/null; then
    echo "[OK] xdotool found"
else
    echo "[..] Installing wmctrl..."
    if command -v apt &>/dev/null; then
        sudo apt install -y wmctrl
    elif command -v dnf &>/dev/null; then
        sudo dnf install -y wmctrl
    elif command -v pacman &>/dev/null; then
        sudo pacman -S --noconfirm wmctrl
    else
        echo "[WARN] Could not auto-install wmctrl. Install manually:"
        echo "       sudo apt install wmctrl"
    fi
fi

# Install directory
DEST="$HOME/.tabflow"
mkdir -p "$DEST"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cp "$SCRIPT_DIR/tabflow_companion.py" "$DEST/tabflow_companion.py"
echo "[OK] Companion installed to $DEST"

# Create systemd user service
SYSTEMD_DIR="$HOME/.config/systemd/user"
mkdir -p "$SYSTEMD_DIR"
cat > "$SYSTEMD_DIR/tabflow.service" << EOF
[Unit]
Description=TabFlow Companion App Switcher
After=graphical-session.target

[Service]
Type=simple
ExecStart=$(which python3) $DEST/tabflow_companion.py
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
EOF
echo "[OK] systemd user service created"

# Create shell alias
SHELL_RC="$HOME/.bashrc"
[[ "$SHELL" == *"zsh"* ]] && SHELL_RC="$HOME/.zshrc"
echo "alias tabflow='python3 $DEST/tabflow_companion.py'" >> "$SHELL_RC"
echo "[OK] 'tabflow' alias added to $SHELL_RC"

echo ""
echo "═══════════════════════════════════════════════"
echo " Installation complete!"
echo ""
echo " To start manually:      tabflow"
echo " To start as service:    systemctl --user start tabflow"
echo " To auto-start at login: systemctl --user enable tabflow"
echo ""
echo " Note: Requires a display server (X11 or Wayland + XWayland)"
echo "═══════════════════════════════════════════════"
echo ""

read -p "Start companion now? (y/n): " START_NOW
if [[ "$START_NOW" =~ ^[Yy]$ ]]; then
    python3 "$DEST/tabflow_companion.py" &
    echo "[OK] Companion started (PID $!)"
fi
