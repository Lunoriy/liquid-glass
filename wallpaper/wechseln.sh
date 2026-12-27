#!/usr/bin/env bash
# wechseln.sh <video>: anderes Video als Hintergrund. Ton: Zahl 0-100 in ~/.local/share/glas-hintergrund/lautstaerke schreiben (ohne Datei stumm).
set -euo pipefail; Z=~/.local/share/glas-hintergrund
"$(dirname "$(readlink -f "$0")")/umwandeln.sh" "$1" "$Z"
B="$Z/standbild-$(date +%s).jpg"; find "$Z" -maxdepth 1 -name 'standbild-*.jpg' -delete; mv "$Z/standbild.jpg" "$B"
gsettings set org.gnome.desktop.background picture-uri "file://$B"; gsettings set org.gnome.desktop.background picture-uri-dark "file://$B"
rm -f "$Z/figur.png"   # Umriss gehoert zum alten Video
pkill -u "$USER" -f "^$Z/glas-hintergrund " || true   # die Erweiterung startet ihn sofort neu

[ ! -e "$Z/farben-an" ] || "$(dirname "$(readlink -f "$0")")/../accent/farben.sh" an "$B"
