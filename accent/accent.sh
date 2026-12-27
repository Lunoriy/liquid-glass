#!/usr/bin/env bash
# accent.sh on [picture] | off : accent colors from the wallpaper for the shell, Firefox and GTK apps.
# The shell picks them up at once, Firefox and apps after a restart. The terminal stays as it is.
set -euo pipefail
D="$(dirname "$(readlink -f "$0")")"; Z="${GLASS_DATA:-$HOME/.local/share/glass-wallpaper}"; F="${GLASS_FIREFOX:-$(ls -d ~/.mozilla/firefox/*.default-release ~/.config/mozilla/firefox/*.default-release 2>/dev/null | head -1)/chrome}"; G="${GLASS_CONFIG:-$HOME/.config}"
mkdir -p "$Z"
case "${1:-on}" in
  on) B="${2:-$(find "$Z" -maxdepth 1 -name 'still-*.jpg' | head -1)}"; [ -f "$B" ] || { echo "No picture found."; exit 1; }
      python3 -I "$D/accent.py" "$(matugen image "$B" -t scheme-content --json hex --dry-run)" "$Z" "$F" "$G"; touch "$Z/accent-on";;
  off) python3 -I "$D/accent.py" off "$Z" "$F" "$G"; rm -f "$Z/accent-on" "$Z/accent.css";;
  *) echo "accent.sh on [picture] | off"; exit 1;;
esac
