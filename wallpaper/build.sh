#!/usr/bin/env bash
# Builds glass-wallpaper. Needs gcc, wayland-protocols, vulkan-headers and libpulse.
set -euo pipefail; cd "$(dirname "$0")"; mkdir -p build; W=${WAYLAND_PROTOCOLS:-/usr/share/wayland-protocols}
for p in stable/xdg-shell/xdg-shell.xml:xdg-shell stable/linux-dmabuf/linux-dmabuf-v1.xml:linux-dmabuf stable/viewporter/viewporter.xml:viewporter staging/color-representation/color-representation-v1.xml:color-representation; do
  wayland-scanner client-header "$W/${p%%:*}" "build/${p##*:}.h"; wayland-scanner private-code "$W/${p%%:*}" "build/${p##*:}.c"; done
gcc -O2 -Wall -Wextra -Wno-missing-field-initializers -Wno-misleading-indentation -Ibuild ${VULKAN_INCLUDE:+-I$VULKAN_INCLUDE} glass-wallpaper.c build/*.c -o build/glass-wallpaper -lvulkan -lwayland-client -lpulse-simple -lpulse -lpthread -lm
strip build/glass-wallpaper; ls -la build/glass-wallpaper
mkdir -p ~/.local/share/glass-wallpaper; install -m755 build/glass-wallpaper ~/.local/share/glass-wallpaper/
