#!/usr/bin/env bash
# set.sh <video>: use another video as wallpaper. Sound: write a number 0-100 to ~/.local/share/glass-wallpaper/volume (silent without the file).
set -euo pipefail; Z=~/.local/share/glass-wallpaper
"$(dirname "$(readlink -f "$0")")/convert.sh" "$1" "$Z"
B="$Z/still-$(date +%s).jpg"; find "$Z" -maxdepth 1 -name 'still-*.jpg' -delete; mv "$Z/still.jpg" "$B"
gsettings set org.gnome.desktop.background picture-uri "file://$B"; gsettings set org.gnome.desktop.background picture-uri-dark "file://$B"
rm -f "$Z/figure.png"   # the outline belongs to the old video
pkill -u "$USER" -f "^$Z/glass-wallpaper " || true   # the extension restarts it at once

[ ! -e "$Z/accent-on" ] || "$(dirname "$(readlink -f "$0")")/../accent/accent.sh" on "$B"
