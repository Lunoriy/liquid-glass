import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const version = import.meta.url.split('?v=')[1];
const {GlassEffect, hooks, inUse, releaseUnmapped, setWallpaper, shutdown, startup, stats} = await import(`./glass.js?v=${version}`);

// Schlanke obere Leiste (leiste.js). Eine Datei "ohne-leiste" im Ordner schaltet sie ab. Nach Aenderungen an leiste.js auch main.js neu speichern.
const DIR = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url.split('?')[0])[0]);
const LEISTE = !GLib.file_test(`${DIR}/ohne-leiste`, GLib.FileTest.EXISTS);
const {Leiste} = LEISTE ? await import(`./leiste.js?v=${version}`) : {};
// Bewegter Hintergrund (hintergrund.js). Eine Datei "ohne-hintergrund" schaltet ihn ab.
const {Hintergrund} = GLib.file_test(`${DIR}/ohne-hintergrund`, GLib.FileTest.EXISTS) ? {} : await import(`./hintergrund.js?v=${version}`);
// Eigenes Dock und Feinschliff der Uebersicht. Dateien "ohne-dock" bzw. "ohne-uebersicht" schalten sie ab.
const {Dock} = GLib.file_test(`${DIR}/ohne-dock`, GLib.FileTest.EXISTS) ? {} : await import(`./dock.js?v=${version}`);
const {Uebersicht} = GLib.file_test(`${DIR}/ohne-uebersicht`, GLib.FileTest.EXISTS) ? {} : await import(`./uebersicht.js?v=${version}`);
const {Schweben} = await import(`./schweben.js?v=${version}`);
const {Menues, grow} = await import(`./menues.js?v=${version}`);
const {Nachrichten} = await import(`./nachrichten.js?v=${version}`);
// Dynamic Island und Widgets auf dem Desktop. Dateien "ohne-insel" bzw. "ohne-widgets" schalten sie ab.
const {Insel} = GLib.file_test(`${DIR}/ohne-insel`, GLib.FileTest.EXISTS) ? {} : await import(`./insel.js?v=${version}`);
const {Widgets} = GLib.file_test(`${DIR}/ohne-widgets`, GLib.FileTest.EXISTS) ? {} : await import(`./widgets.js?v=${version}`);
const {Desktop} = await import(`./desktop.js?v=${version}`);
// Soundboard, Datei "ohne-sounds" schaltet es ab
const {Sounds} = GLib.file_test(`${DIR}/ohne-sounds`, GLib.FileTest.EXISTS) ? {} : await import(`./sounds.js?v=${version}`);

const {KlarEffect, palette, shutdown: shutdownKlar} = await import(`./klar.js?v=${version}`);

const NAME = 'glas', KLAR = 'glas-klar';

// Flaechen der Shell und ihre Werte
const MENU = {blur: 20, tint: 0.42};
const APP_MENU = {blur: 24, tint: 0.46, rim: 0.45};   // Rechtsklick auf App-Icons: ruhigerer Rand
// Hintergrundbild in der Uebersicht und in der Fensterauswahl beim Screenshot
const OVERVIEW = {blur: 64, tint: 0.34, edge: 1, bend: 0, rim: 0, down: 8, radius: () => 0, coarse: true};
const SURFACES = new Map([
    ['quick-settings', MENU], ['popup-menu-content', MENU], ['candidate-popup-content', MENU],
    ['notification-banner', MENU], ['osd-window', {blur: 18, tint: 0.38}],
    ['switcher-list', MENU], ['workspace-switcher', MENU], ['resize-popup', MENU],
    ['modal-dialog', {blur: 26, tint: 0.5}], ['run-dialog', {blur: 26, tint: 0.5}],
    ['screenshot-ui-panel', MENU],
    ['screenshot-ui-window-selector', OVERVIEW],
]);
const PANEL = {blur: 14, tint: 0.28, edge: 6, bend: 0, rim: 0};
const ISLAND = {blur: 18, tint: 0.2, rim: 0.6};
const DOCK = {blur: 14, tint: 0.24, edge: 1, bend: 0, rim: 0};   // bewusst ohne Umrandung

// Dock-Icons gleiten beim Ueberfahren nach vorn wie bei macOS: [Groesse, nach vorn in px, zur Seite in px].
// Bewegt nur vorhandene Actors, legt keine Texturen an und rechnet nur beim Wechsel des Icons.
const ZOOM = [[1.32, 12, 0], [1.12, 4, 7]];
const ZOOM_TIME = 190;

// Nur Fenster, die selbst durchsichtig zeichnen.
const WINDOW = {blur: 28, tint: 0.3, edge: 10, bend: 8, rim: 0.55};
// Alle GTK-Apps (auch Flatpaks) nutzen dieselbe Vorlage und melden sich mit einer GTK-Kennung.
const APPS = [/^org\.gnome\./i, /^firefox$/i, /^org\.mozilla\.firefox$/i, /^ca\.desrt\.dconf-editor$/i,
    /^org\.xfce\./i, /^thunar$/i, /^mousepad$/i, /pavucontrol/i, /^nwg-/i, /qalculate/i, /gparted/i, /^blueman/i,
    /hidamari/i, /bobby/i, /easyeffects/i, /^waypaper$/i, /^file-roller$/i];
// Terminals zeichnen sich selbst durchsichtig, aber mit eckigen Ecken
const TERMINALS = [/kitty/i, /^alacritty$/i, /^foot$/i];
const NEVER = [/^nachtglas/i];   // eigene Transparenz
const APP_RADIUS = 15;

// Menues, Auswahllisten und Hinweise von Firefox. Radius und Rand muessen zu design/userChrome.css passen.
const FIREFOX = /^(org\.mozilla\.)?firefox$/i;
const POPUP = {blur: 24, tint: 0.42, edge: 8, bend: 0, rim: 0.3, live: () => !Main.overview.visible};   // liegt immer ueber seinem Fenster
const POPUP_RADIUS = 14;
const POPUP_MIN = 20;   // kleinere Flaechen (z. B. Punkt beim Autoscroll) bekommen kein Glas

// Menues von GTK-Apps sind eigene Fenster. Radius und Durchsichtigkeit stehen in design/gtk4.css.
const GTK_POPUP = {...POPUP, tint: 0.5, rim: 0};   // den Rand zeichnet GTK
const GTK_RADIUS = 18;
function isGtkPopup(w) {
    const T = Meta.WindowType;
    if (![T.DROPDOWN_MENU, T.POPUP_MENU, T.COMBO, T.MENU].includes(w.get_window_type()))
        return false;
    let p = w.get_transient_for();
    for (let i = 0; p?.get_transient_for() && i < 8; i++)
        p = p.get_transient_for();
    if (!p || FIREFOX.test(p.get_wm_class() ?? ''))
        return false;
    return Boolean(p.get_gtk_application_id()) || APPS.some(pattern => pattern.test(p.get_wm_class() ?? ''));
}

function isFirefoxPopup(w) {
    const T = Meta.WindowType;
    if (![T.DROPDOWN_MENU, T.POPUP_MENU, T.COMBO, T.TOOLTIP, T.MENU].includes(w.get_window_type()))
        return false;
    for (let p = w.get_transient_for(), i = 0; p && i < 8; p = p.get_transient_for(), i++) {
        if (FIREFOX.test(p.get_wm_class() ?? ''))
            return true;
    }
    return false;
}

// Alle uebrigen Apps (Claude, Steam, Heroic, Discord ...) zeichnen sich selbst deckend. Ihr Inhalt wird leicht
// durchsichtig (nur dunkle Flaechen, siehe klar.js), dahinter liegt staerkeres Glas. Im Vollbild bleibt alles deckend.
// Ausgenommen: Spiele, Videos, Bilder, virtuelle Maschinen und alles, wo Farben stimmen muessen.
const SOLID = [/^steam_app_/i, /^steam_proton/i, /\.exe$/i, /^wine/i, /^explorer$/i, /^gamescope/i, /^minecraft/i, /labymod/i, /^osu/i, /^sh\.ppy/i,
    /^mpv$/i, /^vlc$/i, /showtime/i, /totem/i, /celluloid/i, /jellyfin/i, /^feh$/i, /loupe/i, /snapshot/i, /^gimp/i, /krita/i, /inkscape/i,
    /blender/i, /kdenlive/i, /resolve/i, /^obs$/i, /obsproject/i, /blockbench/i, /pinta/i, /^qemu/i, /virt-manager/i, /virt-viewer/i, /virtualbox/i,
    /^unity/i, /^godot/i, /^ue4/i, /swappy/i, /teamviewer/i];
const SOFT_OPACITY = 214;    // von 255, fuer Apps ohne bekannte Flaechenfarben
const SOFT_WINDOW = {...WINDOW, blur: 36, tint: 0.42};

// Spiele melden sich mit beliebigen Namen, erkennbar sind sie am Pfad ihres Programms
const GAME = /steamapps[/\\]common|\.exe\b|net\.minecraft|net\.labymod|\/GamesLocal\/|\/\.minecraft\//i;
function isGame(w) {
    try {
        const pid = w.get_pid();
        if (pid <= 0)
            return false;
        const [ok, data] = GLib.file_get_contents(`/proc/${pid}/cmdline`);
        return ok && GAME.test(new TextDecoder().decode(data));
    } catch {
        return false;
    }
}

// Liegt hinter dieser Flaeche ein Fenster? Dann zeigt das Glas dieses, sonst genuegt der Bildschirmhintergrund (viel billiger).
function overWindow(actor) {
    if (Main.overview.visible)
        return false;
    const {origin: o, size: s} = actor.get_transformed_extents();
    return global.get_window_actors().some(a => {
        const w = a.meta_window;
        if (!a.visible || !w || w.minimized || w.window_type === Meta.WindowType.DESKTOP)
            return false;
        const f = w.get_frame_rect();
        return f.x < o.x + s.width && f.x + f.width > o.x && f.y < o.y + s.height && f.y + f.height > o.y;
    });
}

function themeRadius(actor) {
    const node = actor.peek_theme_node();
    return node ? node.get_border_radius(St.Corner.TOPLEFT) : 0;
}

function isAppMenu(actor) {
    for (let a = actor, i = 0; a && i < 4; a = a.get_parent(), i++) {
        if (a.has_style_class_name?.('app-menu') || a.has_style_class_name?.('dock-app-menu'))
            return true;
    }
    return false;
}

export class Glas {
    enable() {
        startup();
        this._signals = [];
        this._uncached = new Map();
        this._actors = new Map();
        this._windows = new Map();
        this._zooms = new Map();

        this._add(Main.panel, {...PANEL});
        const roots = [Main.uiGroup, Main.layoutManager.modalDialogGroup, Main.messageTray?._bannerBin];
        for (const root of new Set(roots.filter(Boolean)))
            this._watchRoot(root);

        this._connect(global.display, 'window-created', (_d, w) => this._window(w));
        for (const actor of global.get_window_actors())
            this._window(actor.meta_window);

        this._connect(global.display, 'restacked', () => this._stack());
        this._connect(global.display, 'in-fullscreen-changed', () => this._stack());
        this._stack();

        hooks.keep = () => Main.overview._shown || Main.overview.visible;   // _shown gilt schon vor dem Ausblenden der Fenster
        this._connect(Main.overview, 'showing', () => this._showBackdrop());
        this._connect(Main.overview, 'hidden', () => {
            this._hideBackdrop();
            releaseUnmapped();
        });
        this._connect(Main.layoutManager, 'monitors-changed', () => {
            if (this._backdrop)
                this._showBackdrop();
        });
        if (Main.overview.visible)
            this._showBackdrop();

        globalThis.glasStats = stats;
        this._colors();
        // Datei "debug" im Ordner: einmal melden, bei welchen Apps klar.js wirkt
        if (GLib.file_test(`${DIR}/debug`, GLib.FileTest.EXISTS)) {
            this._debug = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 5, () => {
                this._debug = 0;
                const r = this._widgets?._root;
                console.log(`Glas Widgets: ${r ? `sichtbar ${r.visible} gemalt ${r.mapped} Karten ${[...this._widgets._cards].map(([k, c]) => `${k} ${c.x},${c.y} ${c.width}x${c.height}`).join('; ')}` : 'keine'}`);
                console.log(`Glas Stapel: ${global.window_group.get_children().map(c => c === r ? 'WIDGETS' : c.meta_window ? `${c.meta_window.get_wm_class()}/${c.meta_window.get_window_type()}/${c.visible ? 'an' : 'aus'}/M${c.meta_window.get_monitor()}${c.meta_window.is_maximized() ? '/max' : ''}${c.meta_window.is_fullscreen() ? '/voll' : ''}${c.meta_window.minimized ? '/min' : ''}${c.meta_window.showing_on_its_workspace() ? '' : '/versteckt'}` : c.constructor.name).join(' < ')}`);
                console.log(`Glas Sounds: ${this._sounds ? `${this._sounds.sounds.length} Sounds, virtuelles Mikro ${this._sounds._others()}` : 'aus'}`);
                console.log(`Glas Monitore: ${Main.layoutManager.monitors.map((m, i) => `${i}:${m.x},${m.y} ${m.width}x${m.height}${i === Main.layoutManager.primaryIndex ? ' Haupt' : ''}`).join(' | ')}`);
                for (const [w, {soft}] of this._windows) {
                    try {
                        soft?.surface?.get_effect(KLAR).colors(text => console.log(`Glas Farben: ${w.get_wm_class()} ${text}`));
                    } catch (e) {
                        console.log(`Glas Farben: ${e.message}`);
                    }
                }
                for (const [w, {soft}] of this._windows)
                    soft && console.log(`Glas klar: ${w.get_wm_class()} ${soft.surface?.get_effect(KLAR)?.drawn ? 'aktiv' : w.minimized ? 'minimiert' : 'nicht gezeichnet'}, ${soft.surface?.get_effect(KLAR)?.info ?? 'nie gemalt'}, sichtbar ${soft.surface?.mapped}, Arbeitsflaeche ${w.get_workspace()?.index()} von ${global.workspace_manager.get_active_workspace_index()}`);
                return GLib.SOURCE_REMOVE;
            });
        }

        if (Leiste && Main.sessionMode.currentMode === 'user') {
            this._leiste = new Leiste(DIR);
            try {
                this._leiste.enable();
            } catch (e) {
                logError(e, 'Glas-Leiste');
            }
        }
        if (Main.sessionMode.currentMode === 'user') {
            for (const [key, make] of [['_dock_', Dock && (() => new Dock((actor, live) => this._add(actor, {...DOCK, live})))], ['_uebersicht', Uebersicht && (() => new Uebersicht())],
                ['_menues', () => new Menues()], ['_schweben', () => new Schweben()], ['_nachrichten', () => new Nachrichten()], ['_insel', Insel && (() => new Insel(actor => this._add(actor, {...ISLAND, live: () => overWindow(actor)})))],
                ['_sounds', Sounds && (() => new Sounds(actor => this._add(actor, {...MENU, live: () => overWindow(actor)}), DIR))],
                ['_desktop', () => new Desktop(() => this._widgets?._root)],
                ['_widgets', Widgets && (() => new Widgets(() => this._insel, () => this._leiste))]]) {
                try {
                    this[key] = make?.();
                    this[key]?.enable();
                } catch (e) {
                    logError(e, `Glas ${key}`);
                }
            }
        }
        if (Hintergrund?.vorhanden() && Main.sessionMode.currentMode === 'user') {
            this._hintergrund = new Hintergrund(setWallpaper, inUse);
            hooks.changed = () => this._hintergrund?.check();
            this._hintergrund.enable();
        }
    }

    disable() {
        hooks.changed = () => {};
        this._colorMonitor?.cancel();
        if (this._colorTimer)
            GLib.source_remove(this._colorTimer);
        this._unloadColors?.();
        if (this._debug)
            GLib.source_remove(this._debug);
        this._hintergrund?.disable();
        this._hintergrund = null;
        this._leiste?.disable();
        this._leiste = null;
        for (const key of ['_desktop', '_sounds', '_widgets', '_insel', '_schweben', '_menues', '_nachrichten', '_uebersicht', '_dock_']) {
            try {
                this[key]?.disable();
            } catch (e) {
                logError(e, `Glas ${key}`);
            }
            this[key] = null;
        }
        for (const [object, id] of this._signals)
            object.disconnect(id);
        this._signals = [];
        [...this._zooms.values()].forEach(zoom => this._unzoom(zoom));
        this._hideBackdrop();
        hooks.keep = () => false;
        for (const [actor, id] of this._actors) {
            actor.disconnect(id);
            actor.remove_effect_by_name(NAME);
        }
        for (const [w, entry] of this._windows) {
            entry.ids.forEach(id => w.disconnect(id));
            entry.unwatch?.();
            entry.actor?.remove_effect_by_name(NAME);
            this._soften(entry, false);
        }
        this._actors.clear();
        this._windows.clear();
        for (const [a, id] of this._uncached) {
            a.disconnect(id);
            a.offscreen_redirect = Clutter.OffscreenRedirect.ALWAYS;
        }
        this._uncached.clear();
        delete globalThis.glasStats;
        shutdown();
        shutdownKlar();
    }

    // Akzentfarben aus dem Hintergrund (farben/farben.sh). Neue Farben gelten sofort.
    _colors() {
        const file = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/glas-hintergrund/farben.css`);
        const theme = () => St.ThemeContext.get_for_stage(global.stage).get_theme();
        const load = () => {
            this._unloadColors?.();
            if (!file.query_exists(null))
                return;
            const used = theme();
            used.load_stylesheet(file);
            this._unloadColors = () => {
                this._unloadColors = null;
                used.unload_stylesheet(file);
            };
        };
        try {
            load();
        } catch (e) {
            logError(e, 'Glas-Farben');
        }
        this._colorMonitor = file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._colorMonitor.connect('changed', () => {
            if (this._colorTimer)
                GLib.source_remove(this._colorTimer);
            this._colorTimer = GLib.timeout_add(GLib.PRIORITY_LOW, 300, () => {
                this._colorTimer = 0;
                try {
                    load();
                } catch (e) {
                    logError(e, 'Glas-Farben');
                }
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    // Existiert nur, solange die Uebersicht offen ist, und nutzt das schon geladene Hintergrundbild
    _showBackdrop() {
        this._hideBackdrop();
        const container = new St.Widget({name: 'glasBackdrop', reactive: false});
        Main.layoutManager.overviewGroup.insert_child_at_index(container, 0);
        const managers = Main.layoutManager.monitors.map((monitor, monitorIndex) => {
            const manager = new Background.BackgroundManager({container, monitorIndex, vignette: false});
            const glass = new St.Widget({
                x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height, reactive: false,
            });
            glass.add_effect_with_name(NAME, new GlassEffect({...OVERVIEW}));
            container.add_child(glass);
            return manager;
        });
        this._backdrop = {container, managers};
    }

    _hideBackdrop() {
        this._backdrop?.managers.forEach(manager => manager.destroy());
        this._backdrop?.container.destroy();
        this._backdrop = null;
    }

    _connect(object, signal, callback) {
        this._signals.push([object, object.connect(signal, callback)]);
    }

    _add(actor, options) {
        if (this._actors.has(actor))
            return;
        // Dock und Menues zeichnen sich sonst aus einem Zwischenspeicher, das Glas darin bliebe stehen
        for (let a = actor; a; a = a.get_parent()) {
            if (a.offscreen_redirect !== Clutter.OffscreenRedirect.ALWAYS)
                continue;
            const cached = a;
            cached.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
            this._uncached.set(cached, cached.connect('destroy', () => this._uncached.delete(cached)));
        }
        actor.add_effect_with_name(NAME, new GlassEffect({radius: () => themeRadius(actor), ...options}));
        this._actors.set(actor, actor.connect('destroy', () => this._actors.delete(actor)));
    }

    _watchRoot(root) {
        const watch = child => {
            if (child === global.window_group || child === Main.layoutManager.overviewGroup)
                return;
            const id = child.connect('notify::mapped', () => child.mapped && this._scan(child, 0));
            this._signals.push([child, id]);
            const gone = child.connect('destroy', () => {
                this._signals = this._signals.filter(([object]) => object !== child);
            });
            this._signals.push([child, gone]);
            this._scan(child, 0);
        };
        root.get_children().forEach(watch);
        this._connect(root, 'child-added', (_r, child) => watch(child));
    }

    _scan(actor, depth) {
        if (actor.get_name?.() === 'dashtodockContainer') {
            this._dock(actor);
            return;
        }
        if (actor instanceof St.Widget) {
            for (const [cls, options] of SURFACES) {
                if (actor.has_style_class_name(cls)) {
                    this._add(actor, {...(isAppMenu(actor) ? APP_MENU : options), live: options === OVERVIEW ? () => false : () => overWindow(actor)});
                    return;
                }
            }
        }
        if (depth < 7)
            actor.get_children().forEach(child => this._scan(child, depth + 1));
    }

    _dock(container) {
        const find = (actor, depth) => {
            if (actor.get_name?.() === 'dash' && actor._background)
                return actor._background;
            if (depth > 5)
                return null;
            for (const child of actor.get_children()) {
                const hit = find(child, depth + 1);
                if (hit)
                    return hit;
            }
            return null;
        };
        const background = find(container, 0);
        if (!background)
            return;
        this._add(background, {...DOCK});
        this._zoomDock(background.get_parent());
    }

    _zoomDock(dash) {
        if (!dash?._box || this._zooms.has(dash))
            return;
        const zoom = {dash, hovered: null, ids: [], clip: dash._boxContainer?.clip_to_view, slider: null};
        this._zooms.set(dash, zoom);
        const on = (object, signal, callback) => zoom.ids.push([object, object.connect(signal, callback)]);

        // Icons duerfen ueber den Rand des Docks hinausragen
        for (let a = dash.get_parent(); a && !zoom.slider; a = a.get_parent()) {
            if ('slide_x' in a || 'slideX' in a)
                zoom.slider = a;
        }
        const child = zoom.slider?.child;
        if (child) {
            zoom.child = child;
            const setClip = child.set_clip;
            const {slider} = zoom;
            child.set_clip = (...box) => {   // beim Ein- und Ausfahren weiter abschneiden
                if ((slider.slideX ?? slider.slide_x) >= 1)
                    child.remove_clip();
                else
                    setClip.apply(child, box);
            };
            child.queue_relayout();
        }

        const watch = item => {
            const button = item.child;
            if (!button || !('hover' in button) || zoom.ids.some(([object]) => object === button))
                return;
            let menuOpen = false;
            on(button, 'notify::hover', () => {
                if (button.hover && !menuOpen)
                    this._zoomTo(zoom, item);
                else if (zoom.hovered === item)
                    this._zoomTo(zoom, null);
            });
            // Offenes Menue: Icon zurueck an seinen Platz, sonst schneidet das Menue es an
            if (GObject.signal_lookup('menu-state-changed', button.constructor.$gtype)) {
                on(button, 'menu-state-changed', (_b, open) => {
                    menuOpen = open;
                    this._zoomTo(zoom, !open && button.hover ? item : null);
                });
            }
            on(button, 'destroy', () => {
                zoom.ids = zoom.ids.filter(([object]) => object !== button);
                if (zoom.hovered === item)
                    zoom.hovered = null;
            });
        };
        dash._box.get_children().forEach(watch);
        on(dash._box, 'child-added', (_b, item) => watch(item));
        if (dash._showAppsIcon)
            watch(dash._showAppsIcon);
        on(Main.overview, 'item-drag-begin', () => this._zoomTo(zoom, null));
        on(dash, 'destroy', () => {
            zoom.ids = zoom.ids.filter(([object]) => object === Main.overview);
            this._unzoom(zoom, true);
        });
    }

    _zoomTo(zoom, hovered) {
        const {dash} = zoom;
        zoom.hovered = hovered;
        // Nur wenn alle Icons ins Dock passen, sonst liefen gescrollte Icons ueber den Rand
        const adjustment = dash._isHorizontal ? dash._scrollView.hadjustment : dash._scrollView.vadjustment;
        dash._boxContainer.clip_to_view = adjustment.upper > adjustment.page_size + 1;

        const items = [...dash._box.get_children(), dash._showAppsIcon]
            .filter(item => item?.child && 'hover' in item.child)
            .map(item => ({item, pos: item.get_transformed_position()[dash._isHorizontal ? 0 : 1]}))
            .sort((a, b) => a.pos - b.pos).map(({item}) => item);
        const center = hovered ? items.indexOf(hovered) : -1;
        const side = dash._position;
        const forward = side === St.Side.RIGHT || side === St.Side.BOTTOM ? -1 : 1;
        items.forEach((item, i) => {
            const icon = item.child._iconContainer ?? item.child.child;
            if (!icon)
                return;
            const [scale, slide, spread] = (center >= 0 && ZOOM[Math.abs(i - center)]) || [1, 0, 0];
            const along = Math.sign(i - center) * spread;
            if (scale === 1 && icon.scale_x === 1 && icon.translation_x === 0 && icon.translation_y === 0)
                return;
            icon.set_pivot_point(...{[St.Side.RIGHT]: [1, 0.5], [St.Side.LEFT]: [0, 0.5],
                [St.Side.TOP]: [0.5, 0], [St.Side.BOTTOM]: [0.5, 1]}[side]);
            icon.ease({
                scale_x: scale, scale_y: scale,
                translation_x: dash._isHorizontal ? along : forward * slide,
                translation_y: dash._isHorizontal ? forward * slide : along,
                duration: ZOOM_TIME, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        });
    }

    _unzoom(zoom, destroyed = false) {
        zoom.ids.forEach(([object, id]) => object.disconnect(id));
        zoom.ids = [];
        this._zooms.delete(zoom.dash);
        if (destroyed)
            return;
        for (const item of [...zoom.dash._box.get_children(), zoom.dash._showAppsIcon]) {
            const icon = item?.child?._iconContainer ?? item?.child?.child;
            icon?.remove_all_transitions();
            icon?.set({scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0});
        }
        zoom.dash._boxContainer.clip_to_view = zoom.clip;
        if (zoom.child) {
            delete zoom.child.set_clip;
            zoom.child.queue_relayout();
        }
    }

    _window(w) {
        if (!w || this._windows.has(w))
            return;
        const entry = {ids: [], actor: null};
        const update = () => this._updateWindow(w, entry);
        for (const signal of ['notify::wm-class', 'notify::gtk-application-id', 'notify::fullscreen',
            'notify::maximized-horizontally', 'notify::maximized-vertically', 'notify::window-type', 'shown'])
            entry.ids.push(w.connect(signal, update));
        entry.ids.push(w.connect('unmanaged', () => {
            entry.ids.forEach(id => w.disconnect(id));
            this._windows.delete(w);
        }));
        this._windows.set(w, entry);
        update();
    }

    // Merkt sich, welche Fenster komplett unter einem Vollbild auf ihrem Monitor liegen
    _stack() {
        const full = new Set();
        const windows = global.display.sort_windows_by_stacking([...this._windows.keys()].filter(w => w.get_compositor_private()));
        for (const w of windows.reverse()) {   // von oben nach unten
            const entry = this._windows.get(w), monitor = w.get_monitor();
            entry.covered = full.has(monitor);
            if (w.is_fullscreen() && !w.minimized && w.showing_on_its_workspace())
                full.add(monitor);
        }
        hooks.changed();
    }

    // Ganzes Fenster leicht durchsichtig
    _fade(entry, on) {
        if (on && !entry.faded) {
            const actor = entry.actor;
            const apply = child => {
                child.opacity = SOFT_OPACITY;
            };
            actor.get_children().forEach(apply);
            entry.faded = {actor, id: actor.connect('child-added', (_a, child) => apply(child))};
        } else if (!on && entry.faded) {
            const {actor, id} = entry.faded;
            entry.faded = null;
            actor.disconnect(id);
            actor.get_children().forEach(child => {
                child.opacity = 255;
            });
        }
    }

    // Macht die dunklen Flaechen einer App durchsichtig (klar.js). GNOME gibt nur das Bild der Hauptebene heraus,
    // weitere Ebenen (Videos) zeichnet es selbst und deckend darueber.
    _soften(entry, on, colors) {
        if (!on || !colors)
            this._fade(entry, on);
        if (on && colors && !entry.soft) {
            const actor = entry.actor;
            const main = () => {
                const find = a => a.constructor.name.includes('SurfaceActor') ? a : a.get_children().map(find).find(Boolean);
                return actor.get_children().map(find).find(Boolean);
            };
            const soft = entry.soft = {surface: null, ids: [], apply: () => {
                const surface = main() ?? null;
                if (surface === soft.surface)
                    return;
                soft.clear();
                if (!surface)
                    return;
                soft.surface = surface;
                surface.add_effect_with_name(KLAR, new KlarEffect(() => actor.get_texture()?.get_texture(), colors));
                soft.gone = surface.connect('destroy', () => (soft.surface = null));
            }, clear: () => {
                if (!soft.surface)
                    return;
                soft.surface.disconnect(soft.gone);
                soft.surface.remove_effect_by_name(KLAR);
                soft.surface = null;
            }};
            soft.ids = [actor.connect('child-added', () => soft.apply()), actor.connect('child-removed', () => soft.apply())];
            soft.apply();
        } else if (!on && entry.soft) {
            const soft = entry.soft;
            entry.soft = null;
            soft.ids.forEach(id => entry.actor?.disconnect(id));
            soft.clear();
        }
    }

    // Auswahllisten und Hinweise haengt Firefox als Unterflaechen in sein Fenster, immer als Paar gleicher Groesse.
    // Das erste Paar ist das Fenster selbst, einzelne Unterflaechen (Videos) bleiben unberuehrt.
    _watchPopups(w, entry, actor) {
        if (entry.popups === actor)
            return;
        entry.popups = actor;
        const seen = new Set(), glass = new Set();
        let idle = 0, off = false;
        const scan = () => {
            idle = 0;
            const wanted = new Set();
            for (const box of actor.get_children()) {
                const list = box.get_children();
                for (let i = 2; i + 1 < list.length; i++) {
                    const a = list[i], b = list[i + 1];
                    if (a.width >= 2 && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height) {
                        wanted.add(a);
                        i++;
                    }
                }
            }
            for (const a of [...glass]) {
                if (!wanted.has(a)) {
                    a.remove_effect_by_name(NAME);
                    glass.delete(a);
                }
            }
            for (const a of wanted) {
                if (glass.has(a))
                    continue;
                glass.add(a);
                if (a.width >= POPUP_MIN && a.height >= POPUP_MIN)
                    grow([a, a.get_next_sibling()].filter(Boolean));
                a.add_effect_with_name(NAME, new GlassEffect({...POPUP, radius: () => Math.min(POPUP_RADIUS, a.height / 2),
                    covered: () => entry.covered,
                    rect: () => a.width < POPUP_MIN || a.height < POPUP_MIN ? null : {x: 0, y: 0, width: a.width, height: a.height}}));
            }
        };
        const later = () => {
            if (off)   // beim Abbau des Fensters melden sich die Unterflaechen noch einmal
                return;
            idle ||= GLib.idle_add(GLib.PRIORITY_HIGH, () => {
                scan();
                return GLib.SOURCE_REMOVE;
            });
        };
        const watch = (object, depth) => {
            if (seen.has(object))
                return;
            const ids = [];
            seen.add(object);
            if (depth < 2) {
                ids.push(object.connect('child-added', (_o, child) => {
                    watch(child, depth + 1);
                    later();
                }), object.connect('child-removed', later));
                object.get_children().forEach(child => watch(child, depth + 1));
            } else {
                ids.push(object.connect('notify::allocation', later));
            }
            object._glasIds = ids;
            ids.push(object.connect('destroy', () => {
                seen.delete(object);
                glass.delete(object);
            }));
        };
        watch(actor, 0);
        later();
        entry.unwatch = destroyed => {
            entry.popups = entry.unwatch = null;
            off = true;
            if (idle)
                GLib.source_remove(idle);
            idle = 0;
            if (destroyed)
                return;
            glass.forEach(a => a.remove_effect_by_name(NAME));
            seen.forEach(object => object._glasIds.forEach(id => object.disconnect(id)));
        };
        actor.connect('destroy', () => entry.unwatch?.(true));
    }

    _updateWindow(w, entry) {
        const actor = w.get_compositor_private();
        const gtkPopup = actor && isGtkPopup(w), popup = gtkPopup || actor && isFirefoxPopup(w);
        if (popup) {
            if (!actor.get_effect(NAME)) {
                actor.add_effect_with_name(NAME, new GlassEffect({...(gtkPopup ? GTK_POPUP : POPUP), radius: () => Math.min(gtkPopup ? GTK_RADIUS : POPUP_RADIUS, w.get_frame_rect().height / 2),
                    covered: () => entry.covered,
                    mask: gtkPopup ? () => {
                        const image = actor.get_texture()?.get_texture(), f = w.get_frame_rect(), b = w.get_buffer_rect();
                        return image?.get_n_planes() === 1 ? {texture: image.get_plane(0),
                            area: [(f.x - b.x) / b.width, (f.y - b.y) / b.height, f.width / b.width, f.height / b.height]} : null;
                    } : null,
                    rect: () => {
                        const f = w.get_frame_rect(), b = w.get_buffer_rect();
                        return f.width < POPUP_MIN || f.height < POPUP_MIN ? null
                            : {x: f.x - b.x, y: f.y - b.y, width: f.width, height: f.height};
                    }}));
                entry.actor = actor;
                actor.connect('destroy', () => {
                    entry.actor = null;
                });
                if (gtkPopup) {
                    const start = () => {
                        const f = w.get_frame_rect(), [, y] = global.get_pointer();
                        grow([actor], f.y + f.height <= y + 4 ? 1 : 0);   // nach oben aufgeklappt
                    };
                    actor.mapped ? start() : actor.connect('notify::mapped', () => actor.mapped && start());
                }
            }
            return;
        }
        if (actor && FIREFOX.test(w.get_wm_class() ?? ''))
            this._watchPopups(w, entry, actor);
        const type = w.get_window_type();
        const normal = type === Meta.WindowType.NORMAL || type === Meta.WindowType.DIALOG ||
            type === Meta.WindowType.MODAL_DIALOG;
        const ids = [w.get_wm_class(), w.get_gtk_application_id()].filter(Boolean);
        const matches = list => ids.some(id => list.some(pattern => pattern.test(id)));
        const terminal = matches(TERMINALS);
        const gtk = terminal || matches(APPS) || Boolean(w.get_gtk_application_id());
        const soft = !gtk && ids.length > 0 && !matches(SOLID) && !matches(NEVER) &&
            !(entry.game ??= isGame(w));
        const wanted = actor && normal && !w.is_fullscreen() && (soft || gtk) &&
            !matches(NEVER);
        const effect = actor?.get_effect(NAME);
        if (wanted && !effect) {
            actor.add_effect_with_name(NAME, new GlassEffect({
                ...(soft ? SOFT_WINDOW : WINDOW),
                radius: () => w.is_maximized() ? 0 : APP_RADIUS,
                covered: () => entry.covered,
                rect: () => {
                    const f = w.get_frame_rect();
                    const b = w.get_buffer_rect();
                    return {x: f.x - b.x, y: f.y - b.y, width: f.width, height: f.height};
                },
            }));
            entry.actor = actor;
            actor.connect('destroy', () => {
                entry.actor = null;
                entry.soft = entry.faded = null;
            });
            this._soften(entry, soft || terminal, terminal ? {round: () => w.is_maximized() ? 0 : APP_RADIUS} : palette(ids));
        } else if (!wanted && effect) {
            actor.remove_effect(effect);
            this._soften(entry, false);
            entry.actor = null;
        }
    }
}
