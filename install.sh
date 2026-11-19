#!/usr/bin/env bash
# Install the TfL Panel GNOME Shell extension for the current user.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="tfl-panel@sofeikov"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID"

# 1. Check that the TfL API answers and that the parser works.
gjs -m "$PROJECT_DIR/test.js"

# 2. Compile the settings schema (not kept in git; extensions.gnome.org compiles it itself).
glib-compile-schemas "$PROJECT_DIR/extension/schemas"

# 3. Link the extension into the GNOME Shell extension folder and enable it.
mkdir -p "$(dirname "$EXT_DIR")"
ln -sfn "$PROJECT_DIR/extension" "$EXT_DIR"
gnome-extensions enable "$UUID" 2>/dev/null || \
    gsettings set org.gnome.shell enabled-extensions \
        "$(python3 -c "import ast,sys; l=ast.literal_eval(sys.argv[1]); l.append('$UUID') if '$UUID' not in l else None; print(l)" \
        "$(gsettings get org.gnome.shell enabled-extensions | sed 's/^@as //')")"

echo "Installed. GNOME Shell must load the new extension once:"
echo "  X11:     press Alt+F2, type r, press Enter."
echo "  Wayland: log out and log in again."
