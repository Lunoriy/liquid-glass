#!/usr/bin/env bash
# farben.sh an [bild] | aus : Akzentfarben aus dem Hintergrund fuer Shell, Firefox, Startseite und GTK-Apps.
# Shell uebernimmt sie sofort, Firefox und Apps nach einem Neustart. Das Terminal bleibt, wie es ist.
set -euo pipefail
D="$(dirname "$(readlink -f "$0")")"; Z="${GLAS_DATEN:-$HOME/.local/share/glas-hintergrund}"; F="${GLAS_FIREFOX:-$(ls -d ~/.mozilla/firefox/*.default-release ~/.config/mozilla/firefox/*.default-release 2>/dev/null | head -1)/chrome}"; G="${GLAS_KONFIG:-$HOME/.config}"
case "${1:-an}" in
  an) B="${2:-$(find "$Z" -maxdepth 1 -name 'standbild-*.jpg' | head -1)}"; [ -f "$B" ] || { echo "Kein Bild gefunden."; exit 1; }
      python3 -I "$D/farben.py" "$(matugen image "$B" -t scheme-content --json hex --dry-run)" "$Z" "$F" "$G"; touch "$Z/farben-an";;
  aus) python3 -I "$D/farben.py" aus "$Z" "$F" "$G"; rm -f "$Z/farben-an" "$Z/farben.css";;
  *) echo "farben.sh an [bild] | aus"; exit 1;;
esac
