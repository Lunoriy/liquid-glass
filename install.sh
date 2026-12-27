#!/usr/bin/env bash
# Usage: ./install.sh [shell] [gtk] [firefox] [kitty] [icons]     (no argument = everything)
# Every file that gets replaced is backed up first. ./uninstall.sh brings the old files back.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
UUID=liquid-glass@lunoriy
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"; CONF="${XDG_CONFIG_HOME:-$HOME/.config}"
BACKUP="$DATA/liquid-glass-backup"
PARTS=("$@"); [ $# -gt 0 ] || PARTS=(shell gtk firefox kitty icons)

put() {   # put <source> <target>: the first original is kept, later runs never overwrite it
  mkdir -p "$(dirname "$2")" "$BACKUP/files"; touch "$BACKUP/new"
  if ! grep -qxF "$2" "$BACKUP/new" && [ ! -e "$BACKUP/files$2" ]; then
    if [ -e "$2" ]; then mkdir -p "$BACKUP/files$(dirname "$2")"; cp -a "$2" "$BACKUP/files$2"; else echo "$2" >> "$BACKUP/new"; fi
  fi
  cp "$1" "$2"
}

shell() {
  case "$(gnome-shell --version 2>/dev/null)" in *" 51"*) ;; *) echo "shell: needs GNOME Shell 51, skipped."; return;; esac
  mkdir -p "$DATA/gnome-shell/extensions"; rm -rf "${DATA:?}/gnome-shell/extensions/$UUID"; cp -r "$UUID" "$DATA/gnome-shell/extensions/"
  python3 - "$UUID" <<'PY'
import ast, subprocess, sys
key = ["org.gnome.shell", "enabled-extensions"]
now = subprocess.run(["gsettings", "get", *key], capture_output=True, text=True).stdout.strip().removeprefix("@as ")
now = ast.literal_eval(now or "[]")
if sys.argv[1] not in now:
    subprocess.run(["gsettings", "set", *key, repr(now + [sys.argv[1]])], check=True)
PY
  echo "shell: installed. Log out and in once. Turn off other dock, blur or panel extensions, they do the same job."
}
gtk() {
  put gtk/gtk4.css "$CONF/gtk-4.0/gtk.css"; put gtk/accent-gtk4.css "$CONF/gtk-4.0/accent.css"
  put gtk/gtk3.css "$CONF/gtk-3.0/gtk.css"; put gtk/accent-gtk3.css "$CONF/gtk-3.0/accent.css"
  echo "gtk: installed. Restart open apps. The see-through menus need the extension."
}
firefox() {
  local found=0 p
  for p in "$HOME"/.mozilla/firefox/*.default-release "$CONF"/mozilla/firefox/*.default-release; do
    [ -d "$p" ] || continue; found=1
    put firefox/userChrome.css "$p/chrome/userChrome.css"; put firefox/userContent.css "$p/chrome/userContent.css"
    put firefox/accent.css "$p/chrome/accent.css"; put firefox/user.js "$p/user.js"
  done
  [ $found = 1 ] && echo "firefox: installed. Restart Firefox." || echo "firefox: no profile found, skipped."
}
kitty() { put kitty/kitty.conf "$CONF/kitty/kitty.conf"; put kitty/colors.conf "$CONF/kitty/colors.conf"; echo "kitty: installed (font: JetBrainsMono Nerd Font)."; }
icons() {
  mkdir -p "$DATA/icons/GlassIcons/scalable/apps" "$BACKUP"; cp icons/GlassIcons/index.theme "$DATA/icons/GlassIcons/"; cp icons/GlassIcons/scalable/apps/*.svg "$DATA/icons/GlassIcons/scalable/apps/"
  [ -e "$BACKUP/icon-theme" ] || gsettings get org.gnome.desktop.interface icon-theme > "$BACKUP/icon-theme"
  gsettings set org.gnome.desktop.interface icon-theme GlassIcons; echo "icons: installed."
}
for p in "${PARTS[@]}"; do case "$p" in shell|gtk|firefox|kitty|icons) "$p";; *) echo "unknown part: $p"; exit 1;; esac; done
