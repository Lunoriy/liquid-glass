# Liquid Glass

A complete liquid glass look for GNOME Shell 51 on Wayland: one own shell extension, plus matching styles for GTK, Firefox and kitty, and an icon set.

![Desktop](images/desktop.jpg)
![Apps with real blur](images/apps.jpg)

| Quick settings | Calendar |
| --- | --- |
| ![Quick settings](images/quick.jpg) | ![Calendar](images/calendar.jpg) |

![Overview with the music pill](images/overview.jpg)

## What you get
- **Glass** for the top bar, dock, menus, notifications, dialogs and app windows. Menus and dock blur the apps behind them. Textures are small and shared to save video memory.
- **Menus** grow out of their button, open when you hover, and close when you leave. Super works while a menu is open.
- **Top bar**: apps, places, workspaces, system stats and tray icons, without extra extensions.
- **Music pill**: hover over it for cover, progress, volume and controls.
- **Dock** on the right edge that hides behind windows and zooms its icons.
- **Desktop widgets**: right-click the desktop to choose from the gallery.
- **Apps that paint their own background** (Discord, Spotify, Claude, ChatGPT and others) become see-through, images stay solid.

## Install
```sh
git clone https://github.com/Lunoriy/liquid-glass.git
cd liquid-glass
./install.sh                 # everything
./install.sh shell gtk       # or only some parts: shell gtk firefox kitty icons
```
Then log out and in once. Replaced files are backed up, `./uninstall.sh` restores them.

**Needs** GNOME Shell 51 on Wayland. Turn off other dock, blur and top bar extensions. For the terminal: kitty and JetBrainsMono Nerd Font.

**Good to know**
- Made for and tested on one Arch Linux PC with an NVIDIA card. Other setups may need small changes.
- The widgets' default places fit one particular wallpaper. You can drag them, and "Reset positions" brings them back.
- To turn a part off, create an empty file in the extension folder: `ohne-dock`, `ohne-leiste`, `ohne-insel`, `ohne-widgets`, `ohne-uebersicht` or `ohne-sounds`. The soundboard is off by default because it needs a separate service.
- Code comments are in German.

## Extras
- `wallpaper/`: a very light video wallpaper player (Vulkan Video, no OpenGL). `./bauen.sh` builds it, `./wechseln.sh video.mp4` sets a video. Needs `ffmpeg`, `vulkan-headers`, `wayland-protocols` and a graphics card with Vulkan H.264 decoding.
- `accent/farben.sh an picture.jpg`: takes the accent colors from a picture (needs `matugen`), `aus` goes back to white.

## Credits
See [CREDITS.md](CREDITS.md). License: GPL-2.0-or-later, unless a file says otherwise.
