#!/usr/bin/env bash
# Baut glas-hintergrund. Needs gcc, wayland-protocols, vulkan-headers and libpulse.
set -euo pipefail; cd "$(dirname "$0")"; mkdir -p bau; W=${WAYLAND_PROTOCOLS:-/usr/share/wayland-protocols}
for p in stable/xdg-shell/xdg-shell.xml:xdg-shell stable/linux-dmabuf/linux-dmabuf-v1.xml:linux-dmabuf stable/viewporter/viewporter.xml:viewporter staging/color-representation/color-representation-v1.xml:color-representation; do
  wayland-scanner client-header "$W/${p%%:*}" "bau/${p##*:}.h"; wayland-scanner private-code "$W/${p%%:*}" "bau/${p##*:}.c"; done
gcc -O2 -Wall -Wextra -Wno-missing-field-initializers -Wno-misleading-indentation -Ibau ${VULKAN_INCLUDE:+-I$VULKAN_INCLUDE} glas-hintergrund.c bau/*.c -o bau/glas-hintergrund -lvulkan -lwayland-client -lpulse-simple -lpulse -lpthread -lm
strip bau/glas-hintergrund; ls -la bau/glas-hintergrund
mkdir -p ~/.local/share/glas-hintergrund; install -m755 bau/glas-hintergrund ~/.local/share/glas-hintergrund/
