#!/bin/bash
# TabFlow Companion — macOS Installer
set -e

echo ""
echo "╔══════════════════════════════════════════╗"
echo "║   TabFlow Companion — macOS Installer    ║"
echo "╚══════════════════════════════════════════╝"
echo ""

# Check Python 3
if ! command -v python3 &>/dev/null; then
    echo "[ERROR] Python 3 not found. Install with: brew install python3"
    exit 1
fi
echo "[OK] Python 3 found: $(python3 --version)"

# Install directory
DEST="$HOME/.tabflow"
mkdir -p "$DEST"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cp "$SCRIPT_DIR/tabflow_companion.py" "$DEST/tabflow_companion.py"
echo "[OK] Companion installed to $DEST"

# Grant Accessibility permission note
echo ""
echo "[!] IMPORTANT: macOS requires Accessibility permission to switch apps."
echo "    After first run, go to:"
echo "    System Settings → Privacy & Security → Accessibility"
echo "    and enable Terminal (or your terminal app)."
echo ""

# Create launchd plist for auto-start
PLIST="$HOME/Library/LaunchAgents/com.tabflow.companion.plist"
cat > "$PLIST" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.tabflow.companion</string>
    <key>ProgramArguments</key>
    <array>
        <string>$(which python3)</string>
        <string>$DEST/tabflow_companion.py</string>
    </array>
    <key>RunAtLoad</key>
    <false/>
    <key>KeepAlive</key>
    <false/>
    <key>StandardOutPath</key>
    <string>$DEST/companion.log</string>
    <key>StandardErrorPath</key>
    <string>$DEST/companion.log</string>
</dict>
</plist>
EOF
echo "[OK] LaunchAgent plist created"

# Create shell alias
echo "alias tabflow='python3 $DEST/tabflow_companion.py'" >> "$HOME/.zshrc" 2>/dev/null || true
echo "alias tabflow='python3 $DEST/tabflow_companion.py'" >> "$HOME/.bash_profile" 2>/dev/null || true

# Create app-style launcher script
LAUNCHER="$DEST/start_tabflow.command"
cat > "$LAUNCHER" << EOF
#!/bin/bash
python3 "$DEST/tabflow_companion.py"
EOF
chmod +x "$LAUNCHER"

echo ""
echo "═══════════════════════════════════════════════"
echo " Installation complete!"
echo ""
echo " To start:"
echo "   • Run in Terminal: tabflow"
echo "   • Or double-click: $LAUNCHER"
echo ""
echo " For auto-start at login:"
echo "   launchctl load $PLIST"
echo "═══════════════════════════════════════════════"
echo ""

read -p "Start companion now? (y/n): " START_NOW
if [[ "$START_NOW" =~ ^[Yy]$ ]]; then
    python3 "$DEST/tabflow_companion.py" &
    echo "[OK] Companion started (PID $!)"
fi
