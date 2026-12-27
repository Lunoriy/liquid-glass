#!/usr/bin/env bash
# Removes Liquid Glass and restores the files that install.sh replaced.
set -euo pipefail
UUID=liquid-glass@lunoriy; DATA="${XDG_DATA_HOME:-$HOME/.local/share}"; BACKUP="$DATA/liquid-glass-backup"
gnome-extensions disable "$UUID" 2>/dev/null || true; rm -rf "${DATA:?}/gnome-shell/extensions/$UUID"
if [ -e "$BACKUP/icon-theme" ]; then gsettings set org.gnome.desktop.interface icon-theme "$(tr -d "'" < "$BACKUP/icon-theme")"; rm -rf "${DATA:?}/icons/GlassIcons"; fi
[ ! -e "$BACKUP/new" ] || while IFS= read -r f; do rm -f "$f"; done < "$BACKUP/new"
[ ! -d "$BACKUP/files" ] || (cd "$BACKUP/files"; find . \( -type f -o -type l \) -print0) | while IFS= read -r -d '' f; do cp -a "$BACKUP/files/$f" "/${f#./}"; done
rm -rf "$BACKUP"; echo "Removed. Log out and in once."
