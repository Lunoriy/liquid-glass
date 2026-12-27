// Widgets, die zum Hintergrundbild gehoeren: hier Technik, Galerie und die grossen Widgets, die vielen kleinen stehen in mehr.js.
// Ohne Karten direkt ins Bild geschrieben und hinter der Figur (szene.js), nur die Uhr ist aus Glas (glasform.js).
// Ziehen verschiebt, Rechtsklick oeffnet die Galerie, Mausrad auf der Uhr stellt einen Timer. Fuellt ein Fenster den Bildschirm, ruhen sie.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Meta from 'gi://Meta';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import Shell from 'gi://Shell';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const CONFIG = `${GLib.get_user_config_dir()}/glas-widgets.json`;
const LIMITS = `${GLib.get_user_data_dir()}/glas-limits.json`;   // schreibt die Firefox-Startseite, enthaelt nur Prozentwerte und Zeiten
const FIGURE = `${GLib.get_user_data_dir()}/glas-hintergrund/figur.png`;
// Plaetze fuer 2560x1440, andere Groessen werden umgerechnet. size: Platzbedarf, bis die Daten da sind
const ITEMS = {
    uhr: {name: 'Clock', at: [1352, 26]}, wetter: {name: 'Weather', at: [1462, 372], size: [362, 80]}, mond: {name: 'Moon', at: [2290, 56]},
    musik: {name: 'Music', at: [1690, 1262], size: [712, 180]}, limits: {name: 'Claude and Codex', at: [196, 1190], size: [330, 190]}, kalender: {name: 'Calendar', at: [1462, 484], size: [232, 200]},
    stadt: {name: 'System in the city', at: [1690, 770]}, countdown: {name: 'Countdown', at: [2190, 300], size: [140, 72]}, aufgaben: {name: 'Tasks', at: [1462, 704], size: [200, 60]},
    server: {name: 'Server', at: [2190, 404], size: [235, 110]}, speicher: {name: 'Storage', at: [2190, 540], size: [235, 100]}, netz: {name: 'Network', at: [740, 1290], size: [270, 95]},
};
const LINE = 150, SNAP = 12, WEATHER_EVERY = 1800, BANDS = 40, TIMER_STEP = 5;   // px, Sekunden, Balken, Minuten

// Hochhaeuser im Bild, deren Fenster mit der Auslastung leuchten: Fensterflaeche relativ zum Widget, Farbe
const TOWERS = [
    {id: 'cpu', name: 'CPU', x: 22, y: 160, w: 112, h: 316, sign: 74, rgb: [1, 0.86, 0.55]},
    {id: 'ram', name: 'RAM', x: 264, y: 260, w: 134, h: 212, sign: 10, rgb: [1, 0.66, 0.5]},
    {id: 'gpu', name: 'GPU', x: 414, y: 146, w: 92, h: 330, sign: 38, dx: 66, rgb: [0.72, 0.9, 1]},
];
const SPARKS = [[255, 214, 140], [255, 130, 150], [140, 205, 255], [190, 255, 210], [225, 170, 255]];

const CGROUPS = '/sys/fs/cgroup/system.slice', SERVICES = {jellyfin: 'Jellyfin', nginx: 'nginx'}, KNOWN = {apache2: 'Apache', mariadbd: 'MariaDB', postgres: 'Postgres', 'redis-server': 'Redis', node: 'Node'};
const SERVER_EVERY = 4, DISK_EVERY = 60;   // Sekunden

const {MORE, MORE_ON, GROUPS, HISTORY, label, day, size, read, tube, graph} = await import(`./mehr.js?v=${import.meta.url.split('?v=')[1] ?? ''}`);
const {GlasText} = await import(`./glasform.js?v=${import.meta.url.split('?v=')[1] ?? ''}`);
const {FigurEffect, StillEffect} = await import(`./szene.js?v=${import.meta.url.split('?v=')[1] ?? ''}`);
const V = Clutter.Orientation.VERTICAL;
// WMO-Wettercode: Symbol, Text, Farbklasse
const icon = code => code <= 0 ? ['weather-clear', 'Clear', 'sonne'] : code <= 2 ? ['weather-few-clouds', 'Partly cloudy', 'sonne'] : code <= 3 ? ['weather-overcast', 'Cloudy', 'wolke']
    : code <= 48 ? ['weather-fog', 'Fog', 'wolke'] : code <= 67 || (code >= 80 && code <= 82) ? ['weather-showers', 'Rain', 'regen']
        : code <= 77 || (code >= 85 && code <= 86) ? ['weather-snow', 'Snow', 'schnee'] : ['weather-storm', 'Thunderstorm', 'sonne'];
const weatherIcon = (code, size, more = {}) => new St.Icon({icon_name: `${icon(code)[0]}-symbolic`, icon_size: size, style_class: `glas-widget-${icon(code)[2]}`, ...more});

// Mond in seiner heutigen Phase, 0 Neumond, 0.5 Vollmond
const moonPhase = () => ((Date.now() / 86400000 + 2440587.5 - 2451550.1) / 29.530588) % 1;
function moon(size) {
    const area = new St.DrawingArea({width: size, height: size});
    area.connect('repaint', () => {
        const cr = area.get_context(), [w] = area.get_surface_size(), c = w / 2, r = w * 0.27, p = moonPhase(), k = Math.cos(2 * Math.PI * p), side = p < 0.5 ? 1 : -1;
        const full = (1 - k) / 2, glow = new Cairo.RadialGradient(c, c, r * 0.8, c, c, c);
        glow.addColorStopRGBA(0, 0.75, 0.86, 1, 0.34 * full);
        glow.addColorStopRGBA(0.45, 0.6, 0.76, 1, 0.1 * full);
        glow.addColorStopRGBA(1, 0.5, 0.7, 1, 0);
        cr.setSource(glow);
        cr.paint();
        cr.arc(c, c, r, 0, 2 * Math.PI);
        cr.setSourceRGBA(0.75, 0.85, 1, 0.07);
        cr.fill();
        for (let i = 0; i <= 40; i++)
            cr.lineTo(c + side * r * Math.cos(Math.PI * (i / 40 - 0.5)), c + r * Math.sin(Math.PI * (i / 40 - 0.5)));
        for (let i = 40; i >= 0; i--)
            cr.lineTo(c + side * r * k * Math.cos(Math.PI * (i / 40 - 0.5)), c + r * Math.sin(Math.PI * (i / 40 - 0.5)));
        cr.closePath();
        cr.setSourceRGBA(0.95, 0.97, 1, 0.94);
        cr.fillPreserve();
        cr.clip();
        for (const [x, y, s] of [[-0.35, -0.3, 0.32], [0.18, -0.38, 0.22], [0.3, 0.05, 0.26], [-0.12, 0.28, 0.2], [-0.5, 0.16, 0.16]]) {
            const spot = new Cairo.RadialGradient(c + x * r, c + y * r, 0, c + x * r, c + y * r, s * r * 1.5);
            spot.addColorStopRGBA(0, 0.45, 0.55, 0.74, 0.34);
            spot.addColorStopRGBA(0.5, 0.45, 0.55, 0.74, 0.2);
            spot.addColorStopRGBA(1, 0.45, 0.55, 0.74, 0);
            cr.setSource(spot);
            cr.paint();
        }
        cr.$dispose();
    });
    return area;
}

function json(path) {
    try {
        return JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
    } catch {
        return null;
    }
}

export class Widgets {
    // insel() liefert die Pille, von ihr kommen die Musikwerte. leiste() misst CPU, RAM und GPU
    constructor(insel, leiste) {
        this._now = {};    // letzte Messwerte der Leiste
        this._hist = {};   // Verlaeufe
        this._updates = new Map();
        this._units = new Map();
        this._leiste = leiste;
        this._extra = new Set();
        this._insel = insel;
    }

    enable() {
        this._ids = [];
        this._timers = new Map();
        this._cards = new Map();
        this._config = {ort: null, szene: {}, ...json(CONFIG)};
        if (!this._config.an) {   // frueher stand dort, was aus ist
            const off = this._config.aus ?? ['kalender'];
            this._config.an = [...Object.keys(ITEMS).filter(id => !off.includes(id)), ...MORE_ON];
        }
        delete this._config.aus;
        delete this._config.wo;
        this._config.ort ??= this._gnomeCity();
        this._cancel = new Gio.Cancellable();
        this._root = new St.Widget({name: 'glasWidgets', reactive: false});
        global.window_group.add_child(this._root);
        // Reihenfolge: was hinter der Figur liegt, die Figur, der Rest
        this._back = new Clutter.Actor();
        this._figure = new Clutter.Actor({visible: GLib.file_test(FIGURE, GLib.FileTest.EXISTS)});
        this._front = new Clutter.Actor();
        // Ruhige Widgets werden zu je einem fertigen Bild zusammengefasst, das nur bei Aenderungen neu entsteht statt mit jedem Videobild.
        this._still = new Clutter.Actor();
        this._back.add_child(this._still);
        for (const group of [this._still, this._front])
            group.add_effect(new StillEffect());
        [this._back, this._figure, this._front].forEach(a => this._root.add_child(a));
        const effect = this._cut = new FigurEffect(FIGURE, () => this._rects());
        this._figure.add_effect(effect);
        this._figureFile = Gio.File.new_for_path(FIGURE).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._on(this._figureFile, 'changed', () => this._later('figur', 500, () => {
            effect.reload();
            this._shape = undefined;
            this._place();
            this._figure.visible = GLib.file_test(FIGURE, GLib.FileTest.EXISTS);
        }));
        this._on(global.display, 'restacked', () => this._raise());
        this._on(Main.layoutManager, 'monitors-changed', () => this._place());
        for (const signal of ['size-changed', 'minimize', 'unminimize', 'map', 'destroy', 'switch-workspace'])
            this._on(global.window_manager, signal, () => this._soon());
        this._on(global.display, 'in-fullscreen-changed', () => this._soon());
        this._on(global.workspace_manager, 'active-workspace-changed', () => this._covered());
        for (const signal of ['showing', 'hidden'])
            this._on(Main.overview, signal, () => this._covered());
        this._clock = new GnomeDesktop.WallClock();
        this._on(this._clock, 'notify::clock', () => this._time());
        this._monitor = Gio.File.new_for_path(LIMITS).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._on(this._monitor, 'changed', () => this._later('limits', 300, () => this._fillLimits()));
        const events = this._events = Main.panel.statusArea.dateMenu?._eventSource;
        if (events)
            this._on(events, 'changed', () => this._time(true));
        this._now = this._leiste()?._value ?? {};
        for (const id of this._config.an)
            this._make(id);
        this._weather();
        const insel = this._insel();
        if (insel)
            insel.onLevels = (values, player) => this._levels(values, player);
        const leiste = this._leiste();
        if (leiste)
            leiste.onValues = v => {
                this._now = v;
                for (const [id, value] of [['cpu', v.cpu], ['gpu', v.gpu]])
                    Number.isFinite(value) && this._push(id, value);
                this._cityLoad(v);
                this._net(v);
                this._changed('live');
            };
        this._watchMessages();
        this._raise();
        this._place();
        // Die Schriftgroessen stehen erst kurz nach dem Start fest: dann endgueltig platzieren und weich einblenden
        this._root.opacity = 0;
        this._later('start', 500, () => {
            this._cards.forEach(card => (card._placed = false));
            this._place();
            this._root.ease({opacity: 255, duration: 600, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        });
    }

    disable() {
        this._off = true;
        this._cancel.cancel();
        this._timers.forEach(id => GLib.source_remove(id));
        this._timers.clear();
        this._ids.forEach(([object, id]) => object.disconnect(id));
        this._monitor.cancel();
        this._figureFile.cancel();
        const insel = this._insel();
        if (insel)
            insel.onLevels = null;
        const leiste = this._leiste();
        if (leiste)
            leiste.onValues = null;
        this._sources.forEach((id, source) => source.disconnect(id));
        this._sources.clear();
        this._grab?.dismiss();
        this._menu?.destroy();
        this._root.destroy();
        this._cards.clear();
        this._session?.abort();
    }

    // Ort aus GNOME Wetter, falls dort einer eingestellt ist
    _gnomeCity() {
        try {
            const settings = new Gio.Settings({schema_id: 'org.gnome.shell.weather'});
            const [, [name, , , places]] = settings.get_value('locations').recursiveUnpack()[0];
            const [lat, lon] = places[0].map(r => Math.round(r * 18000 / Math.PI) / 100);
            return Number.isFinite(lat + lon) ? {name, lat, lon} : null;
        } catch {
            return null;
        }
    }

    _on(object, signal, callback) {
        this._ids.push([object, object.connect(signal, callback)]);
    }

    _later(name, ms, callback) {
        if (this._timers.has(name))
            GLib.source_remove(this._timers.get(name));
        this._timers.set(name, GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => {
            this._timers.delete(name);
            callback();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _save() {
        Gio.File.new_for_path(CONFIG).replace_contents(new TextEncoder().encode(JSON.stringify(this._config, null, 1)), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    }

    // direkt ueber die Hintergrundfenster des Players, unter alle anderen
    _raise() {
        const top = global.window_group.get_children().filter(a => a.meta_window?.get_window_type() === Meta.WindowType.DESKTOP).at(-1) ?? Main.layoutManager._backgroundGroup;
        if (top?.get_parent() === global.window_group && this._root.get_previous_sibling() !== top)
            global.window_group.set_child_above_sibling(this._root, top);
        this._soon();
    }

    _soon() {
        if (!this._off)
            this._later('covered', 120, () => this._covered());
    }

    _covered() {
        const m = Main.layoutManager.primaryIndex, workspace = global.workspace_manager.get_active_workspace();
        const full = global.get_window_actors().some(({meta_window: w}) => w.get_window_type() !== Meta.WindowType.DESKTOP && w.get_monitor() === m &&
            !w.minimized && w.located_on_workspace(workspace) && (w.is_fullscreen() || w.is_maximized()));
        const visible = !full || Main.overview._shown || Main.overview.visible, back = visible && !this._root.visible;
        this._root.visible = visible;
        if (back) {   // war verdeckt und hat geruht: sofort aktuelle Werte
            this._time();
            for (const id of this._updates.keys())
                (MORE[id].src === 'live' || (MORE[id].every && MORE[id].every < 60)) && this._refresh(id);
        }
    }

    _place() {
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        this._root.set_size(global.stage.width, global.stage.height);
        this._figure.set_position(m.x, m.y);
        this._figure.set_size(m.width, m.height);
        const k = m.width / 2560, waiting = [];
        for (const [id, card] of this._cards) {
            const home = ITEMS[id]?.at, at = this._config.szene[id] ?? (home && [home[0] * k, home[1] * m.height / 1440]);
            if (at)
                card.set_position(...this._keep(card, m.x + at[0], m.y + at[1]));
            else
                waiting.push([id, card]);
            card._placed = Boolean(at);
        }
        for (const [id, card] of waiting) {
            const at = MORE[id].at && [MORE[id].at[0] * k, MORE[id].at[1] * m.height / 1440];
            card.set_position(...at && this._empty(id, ...at, m) ? [Math.round(m.x + at[0]), Math.round(m.y + at[1])] : this._free(id, m, k));
            card._placed = true;
        }
        this._cards.forEach((card, id) => this._layer(id, card));
        this._front.visible = this._front.get_n_children() > 0;
        this._soon();
    }

    _size(id, card) {
        if (MORE[id])   // feste Masse, gemessene stimmen kurz nach dem Anmelden noch nicht
            return MORE[id].size;
        const [w, h] = (ITEMS[id] ?? MORE[id]).size ?? [0, 0];
        return [Math.max(w, card.get_preferred_width(-1)[1]), Math.max(h, card.get_preferred_height(-1)[1])];
    }

    _empty(id, x, y, m, gap = 0) {
        const [w, h] = this._size(id, this._cards.get(id));
        return [...this._cards].filter(([o, c]) => o !== id && c._placed).every(([o, c]) => {
            const [cw, ch] = this._size(o, c), a = c.x - m.x, b = c.y - m.y;
            return x + w + gap <= a || x >= a + cw + gap || y + h + gap <= b || y >= b + ch + gap;
        });
    }

    // Freier Platz: zuerst am Himmel, dann auf der Jacke, zuletzt irgendwo
    _free(id, m, k) {
        const [w, h] = this._size(id, this._cards.get(id)), gap = 16, step = 12;
        const taken = [...this._cards].filter(([o, c]) => o !== id && c._placed).map(([o, c]) => [c.x - m.x, c.y - m.y, ...this._size(o, c)]);
        for (const [x1, y1, x2, y2] of [[1440, 340, 2464, 800], [170, 1130, 1640, 1424], [1340, 800, 2464, 1424], [30, 60, 1400, 1130]].map(z => z.map(v => v * k))) {
            for (let y = y1; y + h <= y2; y += step) {
                for (let x = x1; x + w <= x2; x += step) {
                    if (taken.every(([a, b, c, d]) => x + w + gap <= a || x >= a + c + gap || y + h + gap <= b || y >= b + d + gap))
                        return [Math.round(m.x + x), Math.round(m.y + y)];
                }
            }
        }
        return [Math.round(m.x + (m.width - w) / 2), Math.round(m.y + (m.height - h) / 2)];   // alles voll
    }

    // Wie viel von einem Rechteck deckt die Figur ab? 0 bis 1
    _hidden(x, y, w, h) {
        if (this._shape === undefined) {
            this._shape = null;
            try {
                const p = GdkPixbuf.Pixbuf.new_from_file_at_scale(FIGURE, 160, 90, false), data = p.get_pixels();
                this._shape = (a, b) => data[Math.max(0, Math.min(89, b)) * p.rowstride + Math.max(0, Math.min(159, a)) * p.n_channels] / 255;
            } catch {}
        }
        const m = Main.layoutManager.primaryMonitor;
        if (!this._shape || !this._figure.visible)
            return 0;
        let sum = 0;
        for (let i = 0; i < 64; i++)
            sum += this._shape(Math.floor((x + w * (i % 8 + 0.5) / 8) * 160 / m.width), Math.floor((y + h * (Math.floor(i / 8) + 0.5) / 8) * 90 / m.height));
        return sum / 64;
    }

    // Hinter der Figur liegt nur, was dort noch lesbar ist
    _layer(id, card) {
        this._cut.moved();
        const m = Main.layoutManager.primaryMonitor, [w, h] = this._size(id, card);
        const parent = this._hidden(card.x - m.x, card.y - m.y, w, h) < (id === 'uhr' || id === 'mond' ? 0.6 : 0.12) ? id === 'uhr' || id === 'musik' ? this._back : this._still : this._front;
        if (card.get_parent() === parent)
            return;
        card.get_parent().remove_child(card);
        parent.add_child(card);
        this._front.visible = this._front.get_n_children() > 0;
    }

    // Ein Stueck muss immer greifbar bleiben, der Rest darf aus dem Bild ragen
    _keep(card, x, y) {
        const m = Main.layoutManager.primaryMonitor;
        return [Math.round(Math.max(m.x - card.width / 2, Math.min(m.x + m.width - card.width / 2, x))),
            Math.round(Math.max(m.y - card.height / 4, Math.min(m.y + m.height - card.height / 2, y)))];
    }

    // Wo die Figur ueber den Widgets liegt
    _rects() {
        const list = [...this._extra], m = this._figure;
        for (const [id, card] of this._cards) {
            if (card.get_parent() === this._front || !card.visible)
                continue;
            const time = id === 'uhr' ? card.get_first_child() : null, top = card.y - m.y;
            const x = card.x - m.x - 12, width = card.width + 24, split = time ? time.height - 4 : -12;
            if (time)   // nur die Ziffern verlaufen im Dunst, das Datum bleibt klar
                list.push({x, y: top - 12, width, height: split + 12, fade: [top + split * 0.36, top + split]});
            list.push({x, y: top + split, width, height: card.height + 12 - split, fade: null});
        }
        return list;
    }

    // Verlauf fortschreiben
    _push(id, value) {
        this._hist[id] = [...this._hist[id] ?? [], value].slice(-HISTORY);
    }

    // Programm im Hintergrund ausfuehren, liefert seine Ausgabe
    _run(argv) {
        return new Promise(resolve => {
            try {
                const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE});
                launcher.setenv('LC_ALL', 'C', true);
                launcher.spawnv(argv).communicate_utf8_async(null, this._cancel, (p, r) => {
                    try {
                        resolve(p.communicate_utf8_finish(r)[1] ?? '');
                    } catch {
                        resolve('');
                    }
                });
            } catch {
                resolve('');
            }
        });
    }

    _refresh(id) {
        try {
            this._updates.get(id)?.()?.catch?.(e => logError(e, `Glas-Widget ${id}`));
        } catch (e) {
            logError(e, `Glas-Widget ${id}`);
            this._updates.delete(id);
        }
    }

    // Neue Messwerte oder neues Wetter
    _changed(src) {
        if (src === 'live' && !this._root.visible)
            return;
        for (const id of this._updates.keys())
            MORE[id].src === src && this._refresh(id);
    }

    _makeMore(id, card) {
        const def = MORE[id];
        this._updates.set(id, def.build(card, this));
        card.connect('destroy', () => this._updates.delete(id));
        const tick = () => {
            // haeufige Widgets ruhen, solange sie niemand sieht
            if (this._root.visible || def.always || def.every >= 60)
                this._refresh(id);
            if (def.every && this._updates.has(id))
                this._later(`mehr-${id}`, def.every * 1000, tick);
        };
        this._refresh(id);
        if (def.every)
            this._later(`mehr-${id}`, def.every * 1000, tick);
    }

    _make(id) {
        if (this._cards.has(id) || !(ITEMS[id] || MORE[id]))
            return;
        const card = new St.BoxLayout({orientation: V, style_class: `glas-szene glas-szene-${id}`, reactive: true});
        this._cards.set(id, card);
        (id === 'uhr' || id === 'musik' ? this._back : this._still).add_child(card);
        for (const what of ['notify::size', 'notify::visible', 'destroy'])
            card.connect(what, () => this._off || this._cut.moved());
        let start = null;
        const end = () => {
            start = null;
            this._grab?.dismiss();
            this._grab = null;
        };
        card.connect('button-press-event', (_a, event) => {
            if (event.get_button() === Clutter.BUTTON_SECONDARY) {
                this._openMenu();
                return Clutter.EVENT_STOP;
            }
            if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            start = [...event.get_coords(), card.x, card.y, false];
            this._grab = global.stage.grab(card);
            return Clutter.EVENT_STOP;
        });
        card.connect('motion-event', (_a, event) => {
            if (!start)
                return Clutter.EVENT_PROPAGATE;
            const [x, y] = event.get_coords(), dx = x - start[0], dy = y - start[1];
            if (!start[4] && Math.hypot(dx, dy) < 6)
                return Clutter.EVENT_STOP;
            start[4] = true;
            const near = (value, targets) => targets.find(t => Math.abs(t - value) <= SNAP) ?? value, others = [...this._cards.values()].filter(c => c !== card);
            card.set_position(...this._keep(card, near(start[2] + dx, others.map(c => c.x)), near(start[3] + dy, others.map(c => c.y))));
            this._cut.moved();
            return Clutter.EVENT_STOP;
        });
        card.connect('button-release-event', () => {
            if (!start)
                return Clutter.EVENT_PROPAGATE;
            const moved = start[4], at = start.slice(0, 2), m = Main.layoutManager.primaryMonitor;
            end();
            if (moved) {
                this._config.szene[id] = [card.x - m.x, card.y - m.y];
                this._save();
                this._layer(id, card);
            } else {
                this._click(id, ...at);
            }
            return Clutter.EVENT_STOP;
        });
        if (id === 'uhr')
            card.connect('scroll-event', (_a, event) => this._wind({[Clutter.ScrollDirection.UP]: TIMER_STEP, [Clutter.ScrollDirection.DOWN]: -TIMER_STEP}[event.get_scroll_direction()]));
        card.connect('destroy', end);
        if (MORE[id]) {
            if (MORE[id].scroll)
                card.connect('scroll-event', (_a, event) => {
                    const step = {[Clutter.ScrollDirection.UP]: 1, [Clutter.ScrollDirection.DOWN]: -1}[event.get_scroll_direction()];
                    if (step) {
                        MORE[id].scroll(this, step);
                        this._refresh(id);
                    }
                    return Clutter.EVENT_STOP;
                });
            this._makeMore(id, card);
            return;
        }
        ({uhr: () => this._time(true), wetter: () => this._weather(), kalender: () => this._time(true), limits: () => this._fillLimits(),
            mond: () => card.add_child(moon(230)), musik: () => this._makeMusic(card),
            server: () => this._server(), speicher: () => this._disks(), netz: () => this._makeNet(card),
            stadt: () => this._makeCity(card), countdown: () => this._countdown(), aufgaben: () => this._tasks()})[id]();
    }

    _click(id, x, y) {
        const hit = actor => {
            const [ax, ay] = actor.get_transformed_position();
            return x >= ax && x < ax + actor.width && y >= ay && y < ay + actor.height;
        };
        if (MORE[id]) {
            MORE[id].click?.(this, hit, this._cards.get(id));
            this._refresh(id);
            return;
        }
        if (id === 'musik') {
            const player = this._insel()?._player;
            this._buttons?.find(([icon]) => hit(icon))?.[1](player);
            return;
        }
        if (id === 'server') {
            Gio.AppInfo.launch_default_for_uri('http://localhost:8096/', global.create_app_launch_context(0, -1));
            return;
        }
        if (id === 'speicher' || id === 'netz') {
            Shell.AppSystem.get_default().lookup_app(id === 'netz' ? 'org.gnome.SystemMonitor.desktop' : 'org.gnome.baobab.desktop')?.activate();
            return;
        }
        if (id === 'aufgaben') {
            const i = this._cards.get(id).get_children().findIndex(hit);
            const task = this._config.aufgaben?.[i];
            if (task)
                this._toggle(task);
            else
                this._ask('New task', 'What needs to be done?', text => {
                    if (text) {
                        this._config.aufgaben = [...this._config.aufgaben ?? [], {text}];
                        this._save();
                        this._tasks();
                    }
                });
            return;
        }
        if (id === 'countdown') {
            this._fireworks(5);
            return;
        }
        if (id === 'mond') {
            this._shootingStar();
            return;
        }
        if (id === 'stadt') {
            Shell.AppSystem.get_default().lookup_app('org.gnome.SystemMonitor.desktop')?.activate();
            return;
        }
        if (id === 'uhr' && this._alarm)
            this._stopTimer();
        else if (id === 'uhr')
            Main.panel.statusArea.dateMenu?.menu.toggle();
        else if (id === 'wetter')
            Shell.AppSystem.get_default().lookup_app('org.gnome.Weather.desktop')?.activate();
        else if (id === 'limits')
            Gio.AppInfo.launch_default_for_uri('https://claude.ai/settings/usage', global.create_app_launch_context(0, -1));
    }

    // ---------------------------------------------------------------- Timer
    _wind(step) {
        if (!step)
            return Clutter.EVENT_PROPAGATE;
        const left = this._alarm ? Math.ceil((this._alarm - Date.now()) / 60000) : 0;
        const minutes = Math.max(0, Math.min(180, step > 0 ? Math.floor(left / TIMER_STEP) * TIMER_STEP + step : Math.ceil(left / TIMER_STEP) * TIMER_STEP + step));
        if (!minutes) {
            this._stopTimer();
        } else {
            this._alarm = Date.now() + minutes * 60000;
            this._minutes = minutes;
            this._tick();
        }
        return Clutter.EVENT_STOP;
    }

    _tick() {
        if (this._alarm <= Date.now()) {
            const {_minutes: minutes} = this;
            this._stopTimer();
            Main.notify('Timer', `${minutes} minutes are over.`);
            this._fireworks(3);
            global.display.get_sound_player().play_from_theme('complete', 'Timer', null);
            return;
        }
        this._subtitle();
        this._later('timer', 1000 - (Date.now() - this._alarm + 1e9) % 1000, () => this._tick());
    }

    _stopTimer() {
        this._alarm = 0;
        if (this._timers.has('timer'))
            GLib.source_remove(this._timers.get('timer'));
        this._timers.delete('timer');
        this._subtitle();
    }

    // Zeile unter der Uhr: Datum, laufender Timer oder der naechste Termin von heute
    _subtitle() {
        const line = this._cards.get('uhr')?.get_child_at_index(1);
        if (!line)
            return;
        const now = new Date(), parts = [day(now, {weekday: 'long', day: 'numeric', month: 'long'})];
        if (this._alarm) {
            const s = Math.max(0, Math.round((this._alarm - now) / 1000));
            parts.push(`Timer ${Math.floor(s / 60)}:${`${s % 60}`.padStart(2, '0')}`);
        } else {
            try {
                const next = this._events?.getEvents(now, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)).find(e => e.date > now);
                if (next)
                    parts.push(`${next.date.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})} ${next.summary}`);
            } catch {}
        }
        const text = parts.join('   ·   ');
        if (line.text !== text)
            line.text = text;
    }

    // ---------------------------------------------------------------- Himmel: kurzlebige Lichter hinter der Figur
    _sky(ms, height) {
        const m = Main.layoutManager.primaryMonitor, sky = new Clutter.Actor({x: m.x, y: m.y, width: m.width, height: m.height * height, clip_to_allocation: true});
        const rect = {x: 0, y: 0, width: m.width, height: m.height * height, fade: null};
        this._back.insert_child_at_index(sky, 0);   // hinter Uhr und Schrift
        this._extra.add(rect);
        this._cut.moved();
        this._later(`himmel-${this._skies = (this._skies ?? 0) + 1}`, ms, () => {
            this._extra.delete(rect);
            this._cut.moved();
            sky.destroy();
        });
        return sky;
    }

    // Neue Benachrichtigung: eine Sternschnuppe zieht hinter ihr vorbei
    _shootingStar() {
        if (this._off || !this._root.visible || this._star)
            return;
        this._star = true;
        this._later('stern', 1500, () => (this._star = false));
        const sky = this._sky(1400, 0.6), k = sky.width / 2560, star = new St.Widget({style_class: 'glas-szene-stern', x: 2380 * k, y: (40 + Math.random() * 120) * k, opacity: 0});
        star.set_pivot_point(0, 0.5);
        star.rotation_angle_z = -17;
        sky.add_child(star);
        star.ease({opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => star.ease({opacity: 0, duration: 420, delay: 480, mode: Clutter.AnimationMode.EASE_IN_QUAD})});
        star.ease_property('translation-x', -1500 * k, {duration: 1100, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        star.ease_property('translation-y', 459 * k, {duration: 1100, mode: Clutter.AnimationMode.EASE_IN_QUAD});
    }

    _watchMessages() {
        this._sources = new Map();
        const watch = source => {
            this._sources.has(source) || this._sources.set(source, source.connect('notification-added', () => this._shootingStar()));
        };
        Main.messageTray.getSources().forEach(watch);
        this._on(Main.messageTray, 'source-added', (_t, source) => watch(source));
        this._on(Main.messageTray, 'source-removed', (_t, source) => {
            if (this._sources.has(source))
                source.disconnect(this._sources.get(source));
            this._sources.delete(source);
        });
    }

    // Feuerwerk ueber der Stadt
    _fireworks(count) {
        if (this._off || !this._root.visible || this._show)
            return;
        this._show = true;
        const every = 420, sky = this._sky(count * every + 2300, 0.75), k = sky.width / 2560;
        this._later('feuerwerk-ende', count * every + 2400, () => (this._show = false));
        for (let i = 0; i < count; i++)
            this._later(`feuerwerk-${i}`, 1 + i * every, () => this._burst(sky, (1450 + Math.random() * 850) * k, (150 + Math.random() * 420) * k, k));
    }

    _burst(sky, x, y, k) {
        const [r, g, b] = SPARKS[Math.floor(Math.random() * SPARKS.length)], up = new St.Widget({style: 'background-color: #fff; border-radius: 3px;', width: 5, height: 16, x, y: sky.height});
        sky.add_child(up);
        up.ease({y, duration: 620, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => {
            up.destroy();
            // Jede Explosion wird nur zweimal gemalt (aussen, innen) und dann vergroessert und ausgeblendet
            for (const [reach, n, time] of [[(190 + Math.random() * 110) * k, 46, 1500], [120 * k, 26, 1150]]) {
                const size = Math.ceil(reach * 2), area = new St.DrawingArea({width: size, height: size, x: x - reach, y: y - reach, scale_x: 0.08, scale_y: 0.08});
                area.set_pivot_point(0.5, 0.5);
                area.connect('repaint', () => this._paintBurst(area, n, [r / 255, g / 255, b / 255]));
                sky.add_child(area);
                area.ease({scale_x: 1, scale_y: 1, duration: time, mode: Clutter.AnimationMode.EASE_OUT_EXPO});
                area.ease_property('translation-y', 46 * k, {duration: time + 300, mode: Clutter.AnimationMode.EASE_IN_QUAD});
                area.ease({opacity: 0, duration: time * 0.6, delay: time * 0.55, mode: Clutter.AnimationMode.EASE_IN_QUAD, onComplete: () => area.destroy()});
            }
        }});
    }

    _paintBurst(area, n, rgb) {
        const cr = area.get_context(), [w] = area.get_surface_size(), c = w / 2;
        const glow = new Cairo.RadialGradient(c, c, 0, c, c, c);
        glow.addColorStopRGBA(0, ...rgb, 0.38);
        glow.addColorStopRGBA(0.5, ...rgb, 0.1);
        glow.addColorStopRGBA(1, ...rgb, 0);
        cr.setSource(glow);
        cr.paint();
        cr.setLineCap(Cairo.LineCap.ROUND);
        for (let i = 0; i < n; i++) {
            const a = 2 * Math.PI * (i + Math.sin(i * 12.9) * 0.3) / n, d = c * (0.8 + 0.14 * Math.sin(i * 78.2)), from = d * 0.42, dx = Math.cos(a), dy = Math.sin(a);
            const trail = new Cairo.LinearGradient(c + dx * from, c + dy * from, c + dx * d, c + dy * d);
            trail.addColorStopRGBA(0, ...rgb, 0);
            trail.addColorStopRGBA(1, ...rgb, 0.95);
            cr.setSource(trail);
            cr.setLineWidth(2.6);
            cr.moveTo(c + dx * from, c + dy * from);
            cr.lineTo(c + dx * d, c + dy * d);
            cr.stroke();
            cr.setSourceRGBA(1, 1, 1, 0.95);
            cr.arc(c + dx * d, c + dy * d, 3, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }

    // ---------------------------------------------------------------- Stadt: Fenster leuchten mit der Auslastung
    _makeCity(card) {
        const box = new St.Widget({width: 620, height: 486});
        this._load = {};
        this._windows = new St.DrawingArea({width: 174, height: 162, scale_x: 3, scale_y: 3});   // klein gemalt und vergroessert, so unscharf wie die Stadt
        this._windows.connect('repaint', area => {
            const cr = area.get_context();
            cr.scale(1 / 3, 1 / 3);
            for (const t of TOWERS) {
                const load = this._load[t.id] ?? 0, cols = Math.floor(t.w / 15), rows = Math.floor(t.h / 14);
                for (let r = 0; r < rows; r++) {
                    for (let c = 0; c < cols; c++) {
                        // jedes Fenster hat seine feste Schwelle: unten zuerst, dazwischen bleibt mal eins dunkel
                        const noise = Math.abs(Math.sin((r * 12.99 + c * 78.23 + t.x) * 43.7)) % 1;
                        if ((r + 0.5 + (noise - 0.5) * 7) / rows * 100 > load || noise < 0.16)
                            continue;
                        const x = t.x + c * 15 + 3, y = t.y + t.h - (r + 1) * 14 + 3, glow = 0.35 + 0.65 * noise;
                        cr.setSourceRGBA(...t.rgb, 0.2 * glow);
                        cr.rectangle(x - 3, y - 3, 14, 12);
                        cr.fill();
                        cr.setSourceRGBA(...t.rgb, 0.85 * glow);
                        cr.rectangle(x, y, 8, 6);
                        cr.fill();
                    }
                }
            }
            cr.$dispose();
        });
        box.add_child(this._windows);
        this._signs = {};
        for (const t of TOWERS) {
            const text = this._signs[t.id] = label('', '', {x_align: Clutter.ActorAlign.CENTER, x_expand: true});
            const sign = new St.Bin({child: text, style_class: `glas-szene-schild ${t.id}`, x: t.x + t.w / 2 - 62 + (t.dx ?? 0), y: t.sign - 6, width: 124});
            box.add_child(sign);
        }
        card.add_child(box);
        card.connect('destroy', () => (this._windows = this._signs = null));
        this._cityLoad(this._leiste()?._value);
    }

    _cityLoad(v) {
        if (!this._windows || !v || !this._root.visible)
            return;
        const now = {cpu: v.cpu, ram: v.ramTotal ? 100 * v.ram / v.ramTotal : undefined, gpu: v.gpu};
        let changed = false;
        for (const t of TOWERS) {
            const p = Math.round(now[t.id] ?? 0);
            if (this._load[t.id] === p)
                continue;
            changed = true;
            this._load[t.id] = p;
            this._signs[t.id].text = `${t.name} ${p} %`;
        }
        if (changed)
            this._windows.queue_repaint();
    }

    // ---------------------------------------------------------------- Server: Dienste und Container
    // Liest nur die offenen Zaehler des Kernels. Dafuer ist weder root noch die Docker-Gruppe noetig.
    _server() {
        const card = this._cards.get('server');
        if (!card || this._off)
            return;
        this._later('server', SERVER_EVERY * 1000, () => this._server());
        if (card.get_n_children() && !this._root.visible)
            return;
        if (!this._scan || Date.now() - this._scan > 20000) {
            this._scan = Date.now();
            const found = Object.keys(SERVICES).filter(n => GLib.file_test(`/usr/lib/systemd/system/${n}.service`, GLib.FileTest.EXISTS)).map(n => `${n}.service`);
            try {
                const dir = GLib.Dir.open(CGROUPS, 0);
                for (let n; (n = dir.read_name());)
                    n.startsWith('docker-') && n.endsWith('.scope') && found.push(n);
                dir.close();
            } catch {}
            for (const id of found) {
                if (this._units.has(id))
                    continue;
                const service = SERVICES[id.replace('.service', '')], comm = service ? '' : read(`/proc/${read(`${CGROUPS}/${id}/cgroup.procs`).split('\n')[0]}/comm`).trim();
                if (service || comm)
                    this._units.set(id, {name: service ?? KNOWN[comm] ?? comm, docker: !service, cpu: 0, history: []});
            }
        }
        const now = GLib.get_monotonic_time();
        for (const [id, u] of this._units) {
            const used = Number(/usage_usec (\d+)/.exec(read(`${CGROUPS}/${id}/cpu.stat`))?.[1] ?? NaN);
            u.on = Number.isFinite(used);
            if (!u.on) {
                u.last = null;
                // ein neu gestarteter Container bekommt eine neue Kennung, der alte Eintrag geht dann weg
                if (u.docker && [...this._units].some(([o, v]) => o !== id && v.docker && v.name === u.name && v.on))
                    this._units.delete(id);
                continue;
            }
            u.cpu = u.last ? Math.max(0, (used - u.last[0]) / (now - u.last[1]) * 100) : 0;
            u.last = [used, now];
            u.history = [...u.history, u.cpu].slice(-HISTORY);
            u.memory = Number(read(`${CGROUPS}/${id}/memory.current`)) - Number(/^inactive_file (\d+)/m.exec(read(`${CGROUPS}/${id}/memory.stat`))?.[1] ?? 0);
            u.busy = id === 'jellyfin.service' && read(`${CGROUPS}/${id}/cgroup.procs`).trim().split('\n').some(p => read(`/proc/${p}/comm`).startsWith('ffmpeg'));
        }
        const middle = {y_align: Clutter.ActorAlign.CENTER};
        if (card.get_n_children() !== this._units.size || !this._units.size) {
            card.destroy_all_children();
            if (!this._units.size)
                card.add_child(label('No services running', 'glas-szene-klein'));
            for (const u of this._units.values()) {
                const row = new St.BoxLayout({style_class: 'glas-szene-dienst'});
                u.dot = new St.Widget({...middle});
                u.text = label('', 'glas-szene-klein', {...middle, width: 52});
                u.text.clutter_text.set({x_align: Clutter.ActorAlign.END});
                u.use = label('', 'glas-szene-klein hell', {...middle, width: 44});
                u.graph = graph(34, 20, () => [[u.history, [0.62, 0.85, 1], 20]]);
                row.add_child(u.dot);
                row.add_child(label(u.name, 'glas-szene-klein hell', {...middle, width: 60}));
                [u.graph, u.use, u.text].forEach(a => row.add_child(a));
                card.add_child(row);
            }
        }
        for (const u of this._units.values()) {
            u.dot.style_class = `glas-szene-punkt ${!u.on ? 'aus' : u.busy ? 'aktiv' : 'an'}`;
            u.use.text = !u.on ? 'off' : `${u.cpu < 10 ? u.cpu.toFixed(1) : Math.round(u.cpu)} %`;
            u.text.text = !u.on ? '' : u.busy ? 'transcode' : size(u.memory);
            u.graph.queue_repaint();
        }
    }

    // ---------------------------------------------------------------- Speicherplatz
    async _disks() {
        const card = this._cards.get('speicher');
        if (!card || this._off)
            return;
        this._later('speicher', DISK_EVERY * 1000, () => this._disks());
        const seen = new Set(), mounts = read('/proc/mounts').split('\n').map(l => l.split(' '))
            .filter(([dev, path]) => dev.startsWith('/dev/') && !/^\/(boot|efi|var\/lib|snap|run\/(?!media))/.test(path) && !seen.has(dev) && seen.add(dev)).slice(0, 4);
        // asynchron, damit eine haengende Platte nie die Oberflaeche anhaelt
        const list = (await Promise.all(mounts.map(([, path]) => new Promise(resolve => Gio.File.new_for_path(path).query_filesystem_info_async('filesystem::size,filesystem::free', GLib.PRIORITY_LOW, this._cancel, (f, r) => {
            try {
                const info = f.query_filesystem_info_finish(r);
                resolve({name: path === '/' ? 'System' : path === '/home' ? 'Home' : GLib.path_get_basename(path).replace(/^./, c => c.toUpperCase()), all: info.get_attribute_uint64('filesystem::size'), free: info.get_attribute_uint64('filesystem::free')});
            } catch {
                resolve(null);
            }
        }))))).filter(d => d?.all);
        if (this._off || this._cards.get('speicher') !== card)
            return;
        card.destroy_all_children();
        for (const d of list) {
            const p = 100 * (1 - d.free / d.all), row = new St.BoxLayout({orientation: V, style_class: 'glas-szene-wert'}), head = new St.BoxLayout();
            head.add_child(label(d.name, 'glas-szene-klein hell', {x_expand: true}));
            head.add_child(label(`${size(d.free)} free`, 'glas-szene-klein'));
            row.add_child(head);
            row.add_child(tube(234, p, p >= 92 ? ' voll' : p >= 80 ? ' mittel' : ''));
            card.add_child(row);
        }
    }

    // ---------------------------------------------------------------- Netzwerk
    _makeNet(card) {
        const head = new St.BoxLayout();
        this._netText = [label('', 'glas-szene-klein hell', {x_expand: true}), label('', 'glas-szene-klein')];
        this._netText.forEach(l => head.add_child(l));
        this._wave = graph(270, 64, () => [[this._hist.down ?? [], [0.55, 0.82, 1], 200000], [this._hist.up ?? [], [1, 0.72, 0.85], 200000]]);
        card.add_child(head);
        card.add_child(this._wave);
        card.connect('destroy', () => (this._wave = this._netText = null));
        this._net(this._leiste()?._value);
    }

    _net(v) {
        if (!v || !Number.isFinite(v.down))
            return;
        this._push('down', v.down);
        this._push('up', v.up);
        if (!this._wave || !this._root.visible)
            return;
        this._netText[0].text = `Down  ${size(v.down)}/s`;
        this._netText[1].text = `Up  ${size(v.up)}/s`;
        this._wave.queue_repaint();
    }

    // ---------------------------------------------------------------- Countdown: Neujahr oder ein eigener Tag
    _countdown() {
        const card = this._cards.get('countdown');
        if (!card)
            return;
        const now = new Date(), midnight = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
        const own = this._config.ziel, first = now.getMonth() === 0 && now.getDate() === 1;
        const at = own ? new Date(own.at) : new Date(now.getFullYear() + (first ? 0 : 1), 0, 1), left = at - now;
        if (own && left < -86400000) {   // vorbei: wieder Neujahr
            this._config.ziel = null;
            this._save();
            this._countdown();
            return;
        }
        const name = own?.name ?? 'New Year', days = Math.round((midnight(at) - midnight(now)) / 86400000), s = Math.ceil(left / 1000), two = n => `${n}`.padStart(2, '0');
        const big = left <= 0 ? own ? 'Today' : `${now.getFullYear()}` : left < 86400000 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${days} days`;
        if (!card.get_n_children()) {
            card.add_child(label('', 'glas-szene-tagezahl'));
            card.add_child(label('', 'glas-szene-text'));
        }
        const [a, b] = card.get_children();
        a.text = big;
        b.text = left <= 0 ? own ? name : 'Happy New Year!' : `until ${name}`;
        if (this._left > 0 && left <= 0 && this._leftTo === +at)
            this._fireworks(14);
        this._left = left;
        this._leftTo = +at;
        if (left > 0 && left < 86400000)
            this._later('countdown', left % 1000 + 5, () => this._countdown());
    }

    _askCountdown() {
        this._ask('Countdown', 'Birthday 2027-03-14', text => {
            const [all, y, m, d, h, min] = /(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/.exec(text) ?? [], at = all && new Date(y, m - 1, d, h ?? 0, min ?? 0);
            if (text && !(at > Date.now())) {
                Main.notify('Countdown', 'Write a name and a future date, for example: Birthday 2027-03-14');
                return;
            }
            this._config.ziel = text ? {name: text.replace(all, '').trim() || 'the day', at: +at} : null;
            this._save();
            this._countdown();
        });
    }

    // ---------------------------------------------------------------- Aufgaben
    _tasks() {
        const card = this._cards.get('aufgaben');
        if (!card)
            return;
        card.destroy_all_children();
        const middle = {y_align: Clutter.ActorAlign.CENTER};
        for (const task of this._config.aufgaben ?? []) {
            const row = new St.BoxLayout({style_class: `glas-szene-aufgabe${task.fertig ? ' fertig' : ''}`});
            row.add_child(new St.Icon({icon_name: task.fertig ? 'object-select-symbolic' : 'radio-symbolic', icon_size: 16, ...middle}));
            const text = label(task.text, 'glas-szene-aufgabentext', middle);
            text.clutter_text.set({ellipsize: 3, use_markup: false});
            row.add_child(text);
            card.add_child(row);
        }
        const add = new St.BoxLayout({style_class: 'glas-szene-aufgabe neu'});
        add.add_child(new St.Icon({icon_name: 'list-add-symbolic', icon_size: 16, ...middle}));
        add.add_child(label('Add a task', 'glas-szene-aufgabentext', middle));
        card.add_child(add);
    }

    // Abhaken, nach kurzer Zeit verschwindet die Aufgabe. Noch ein Klick davor holt sie zurueck
    _toggle(task) {
        task.fertig = !task.fertig;
        this._save();
        this._tasks();
        this._later('aufgaben', 4000, () => {
            this._config.aufgaben = this._config.aufgaben.filter(t => !t.fertig);
            this._save();
            this._tasks();
        });
    }

    // ---------------------------------------------------------------- Musik: Lichter, die sich im Wasser spiegeln
    _makeMusic(card) {
        const head = new St.BoxLayout({style_class: 'glas-szene-musikzeile', x_align: Clutter.ActorAlign.START}), middle = {y_align: Clutter.ActorAlign.CENTER};
        this._song = label('', 'glas-szene-lied', middle);
        this._buttons = [['media-skip-backward', p => p?.previous()], ['media-playback-pause', p => p?.playPause()], ['media-skip-forward', p => p?.next()]].map(([name, act]) =>
            [new St.Icon({icon_name: `${name}-symbolic`, icon_size: 18, style_class: 'glas-szene-taste', ...middle}), act]);
        this._buttons.forEach(([icon]) => head.add_child(icon));
        head.add_child(this._song);
        this._lights = new St.BoxLayout({style_class: 'glas-szene-lichter'});
        for (let i = 0; i < BANDS; i++) {
            const bar = new St.Widget({style_class: 'glas-szene-licht', scale_y: 0});
            bar.set_pivot_point(0.5, 0);
            this._lights.add_child(bar);
        }
        card.add_child(head);
        card.add_child(this._lights);
        card.opacity = 0;
        card.hide();
        card.connect('destroy', () => (this._lights = this._song = this._buttons = null));
    }

    _levels(values, player) {
        const card = this._cards.get('musik');
        if (!card || !this._lights || this._off)
            return;
        const on = Boolean(values);
        if (on !== Boolean(this._playing)) {
            this._playing = on;
            card.remove_all_transitions();
            if (on)
                card.show();
            card.ease({opacity: on ? 255 : 0, duration: 700, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => on || card.hide()});
        }
        if (!on || !this._root.visible)
            return;
        const text = [player?.trackTitle, (player?.trackArtists ?? []).join(', ')].filter(Boolean).join('  –  ');
        if (this._song.text !== text)
            this._song.text = text;
        this._lights.get_children().forEach((bar, i) => {
            const v = (values[i] ?? 0) / 100;
            if (Math.abs(bar.scale_y - v) > 0.02)
                bar.scale_y = v;
        });
    }

    _newMenu() {
        this._menu?.destroy();
        const [x, y] = global.get_pointer();
        Main.layoutManager.setDummyCursorGeometry(x, y, 0, 0);
        const menu = this._menu = new PopupMenu.PopupMenu(Main.layoutManager.dummyCursor, 0, St.Side.TOP);
        menu.actor.hide();
        Main.uiGroup.add_child(menu.actor);
        const manager = new PopupMenu.PopupMenuManager(this._root);
        manager.addMenu(menu);
        menu.connect('open-state-changed', (_m, open) => {
            if (!open)
                this._later('menu', 400, () => {
                    menu.destroy();
                    if (this._menu === menu)
                        this._menu = null;
                });
        });
        return menu;
    }

    // Kleines Eingabefeld am Mauszeiger
    _ask(title, hint, done) {
        const menu = this._newMenu();
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(title));
        const item = new PopupMenu.PopupBaseMenuItem({activate: false}), entry = new St.Entry({hint_text: hint, x_expand: true, can_focus: true, width: 280});
        item.add_child(entry);
        item.connect('notify::active', () => item.active && entry.grab_key_focus());
        entry.clutter_text.connect('activate', () => {
            const text = entry.text.trim();
            menu.close();
            done(text);
        });
        menu.addMenuItem(item);
        menu.open(BoxPointer.PopupAnimation.FULL);
        entry.grab_key_focus();
        return entry;
    }

    _switch(id, on) {
        this._config.an = this._config.an.filter(a => a !== id);
        if (on) {
            this._config.an.push(id);
            this._make(id);
            const home = (ITEMS[id] ?? MORE[id]).at, monitor = Main.layoutManager.primaryMonitor, k = monitor.width / 2560;
            // ist der angestammte Platz belegt, einen freien suchen
            if (home && !['uhr', 'mond', 'stadt'].includes(id) && !this._empty(id, home[0] * k, home[1] * monitor.height / 1440, monitor)) {
                const [x, y] = this._free(id, monitor, k);
                this._config.szene[id] = [x - monitor.x, y - monitor.y];
            }
            if (id === 'wetter' || (MORE[id]?.src === 'wetter' && !this._forecast))
                this._weather();
            this._place();
            const card = this._cards.get(id), m = Main.layoutManager.primaryMonitor;
            if (MORE[id] && !MORE[id].at)   // gefundenen Platz merken, sonst wandert es beim naechsten Start
                this._config.szene[id] = [card.x - m.x, card.y - m.y];
        } else {
            this._cards.get(id)?.destroy();
            this._cards.delete(id);
            delete this._config.szene[id];
        }
        this._save();
    }

    _openMenu() {
        const menu = this._newMenu();
        menu.actor.style = `max-height: ${Math.round(Main.layoutManager.primaryMonitor.height * 0.48)}px;`;   // lange Gruppen rollen
        const all = {Main: Object.entries(ITEMS)};
        GROUPS.forEach(g => (all[g] = Object.entries(MORE).filter(([, d]) => d.group === g)));
        for (const [group, list] of Object.entries(all)) {
            const count = () => `${group}   ${list.filter(([id]) => this._cards.has(id)).length} of ${list.length}`;
            const sub = new PopupMenu.PopupSubMenuMenuItem(count());
            for (const [id, {name}] of list) {
                const item = new PopupMenu.PopupSwitchMenuItem(name, this._cards.has(id));
                item.activate = () => item.toggle();   // Menue bleibt offen, damit man mehrere waehlen kann
                item.connect('toggled', (_i, on) => {
                    this._switch(id, on);
                    sub.label.text = count();
                });
                sub.menu.addMenuItem(item);
            }
            menu.addMenuItem(sub);
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Weather city'));
        const item = new PopupMenu.PopupBaseMenuItem({activate: false});
        const entry = new St.Entry({text: this._config.ort?.name ?? '', hint_text: 'Your city', x_expand: true, can_focus: true});
        item.add_child(entry);
        item.connect('notify::active', () => item.active && entry.grab_key_focus());
        entry.clutter_text.connect('activate', () => {
            const text = entry.text.trim();
            menu.close();
            if (text)
                this._city(text);
        });
        menu.addMenuItem(item);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const reset = new PopupMenu.PopupMenuItem('Reset positions');
        reset.connect('activate', () => {
            this._config.szene = {};
            this._save();
            this._cards.forEach(card => (card._placed = false));
            this._place();
        });
        menu.addMenuItem(reset);
        const date = new PopupMenu.PopupMenuItem('Set countdown…');
        date.connect('activate', () => this._later('datum', 450, () => this._askCountdown()));
        menu.addMenuItem(date);
        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    // ---------------------------------------------------------------- Uhr und Kalender
    _time(force) {
        const now = new Date();
        const minute = Math.floor(now / 60000);
        if (!force && minute === this._minute)
            return;
        this._minute = minute;
        this._countdown();
        const clock = this._cards.get('uhr');
        if (clock) {
            if (!clock.get_n_children()) {
                const time = new St.Widget({x_align: Clutter.ActorAlign.START});
                time.add_effect(this._digits = new GlasText(300, 800, -9));
                clock.add_child(time);
                clock.add_child(label('', 'glas-szene-datum'));
            }
            this._digits.setText(now.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'}), clock.get_theme_node().get_font().get_family());
            this._subtitle();
        }
        if (now.getHours() === 0 && now.getMinutes() === 0)
            this._cards.get('mond')?.get_first_child()?.queue_repaint();
        const cal = this._cards.get('kalender');
        if (!cal || (cal.get_n_children() && this._day === now.toDateString()))
            return;
        this._day = now.toDateString();
        cal.destroy_all_children();
        cal.add_child(label(day(now, {month: 'long', year: 'numeric'}), 'glas-szene-konto'));
        const first = new Date(now.getFullYear(), now.getMonth(), 1);
        const start = new Date(first);
        start.setDate(1 - (first.getDay() + 6) % 7);
        const line = cells => {
            const row = new St.BoxLayout({x_expand: true});
            cells.forEach(([text, style]) => row.add_child(new St.Bin({x_expand: true, child: label(text, `glas-widget-tag ${style}`)})));
            cal.add_child(row);
        };
        line(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(d => [d, 'kopf']));
        for (let w = 0; w < 6; w++) {
            const days = [...Array(7).keys()].map(i => new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + i));
            if (w && days[0].getMonth() !== now.getMonth())
                break;
            line(days.map(d => [`${d.getDate()}`, d.toDateString() === this._day ? 'heute' : d.getMonth() === now.getMonth() ? '' : 'fremd']));
        }
    }

    // ---------------------------------------------------------------- Wetter
    _get(url) {
        this._session ??= new Soup.Session({timeout: 15});
        const message = Soup.Message.new('GET', url);
        return new Promise((resolve, reject) => this._session.send_and_read_async(message, GLib.PRIORITY_LOW, this._cancel, (s, r) => {
            try {
                const bytes = s.send_and_read_finish(r);
                if (message.status_code !== 200)
                    throw new Error(`HTTP ${message.status_code}`);
                resolve(JSON.parse(new TextDecoder().decode(bytes.get_data())));
            } catch (e) {
                reject(e);
            }
        }));
    }

    async _city(text) {
        try {
            const hit = (await this._get(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(text)}`)).results?.[0];
            if (this._off)
                return;
            if (!hit) {
                Main.notify('Weather', `City “${text}” not found.`);
                return;
            }
            this._config.ort = {name: hit.name, lat: hit.latitude, lon: hit.longitude};
            this._save();
            this._weather();
        } catch (e) {
            if (!this._off)
                Main.notify('Weather', 'Could not look up the city right now.');
        }
    }

    async _weather() {
        const card = this._cards.get('wetter'), {ort} = this._config;
        if (this._off || (!card && ![...this._cards.keys()].some(id => MORE[id]?.src === 'wetter')))
            return;
        if (!ort) {
            if (!card)
                return;
            card.destroy_all_children();
            card.add_child(label('Weather', 'glas-szene-konto'));
            card.add_child(label('Right-click to set your city', 'glas-szene-klein'));
            return;
        }
        this._later('weather', WEATHER_EVERY * 1000, () => this._weather());
        let w;
        try {
            w = await this._get(`https://api.open-meteo.com/v1/forecast?latitude=${ort.lat}&longitude=${ort.lon}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,relative_humidity_2m,surface_pressure&hourly=temperature_2m,precipitation_probability&daily=uv_index_max,weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset&timezone=auto&forecast_days=5`);
        } catch {
            if (!this._off && card?.get_stage() && !card.get_n_children()) {
                card.add_child(label(ort.name, 'glas-szene-konto'));
                card.add_child(label('Weather is unavailable right now', 'glas-szene-klein'));
            }
            if (!this._off)
                this._later('weather', 120000, () => this._weather());
            return;
        }
        if (this._off)
            return;
        this._forecast = w;
        this._changed('wetter');
        if (!card || this._cards.get('wetter') !== card)
            return;
        const text = icon(w.current.weather_code)[1], round = Math.round, middle = {y_align: Clutter.ActorAlign.CENTER};
        card.destroy_all_children();
        // naechster Sonnenauf- oder -untergang, Zeiten kommen in Ortszeit
        const clock = w.current.time, sun = [...w.daily.sunrise.map(t => ['Sunrise', t]), ...w.daily.sunset.map(t => ['Sunset', t])].filter(([, t]) => t > clock).sort((a, b) => a[1] < b[1] ? -1 : 1)[0];
        const row = new St.BoxLayout({style_class: 'glas-szene-reihe'});
        row.add_child(weatherIcon(w.current.weather_code, 34, middle));
        row.add_child(label(`${round(w.current.temperature_2m)}°`, 'glas-szene-grad', middle));
        row.add_child(label(`${text}, feels like ${round(w.current.apparent_temperature)}°\n${ort.name}${sun ? `   ·   ${sun[0]} ${sun[1].slice(11)}` : ''}`, 'glas-szene-text', middle));
        card.add_child(row);
        const days = new St.BoxLayout({style_class: 'glas-szene-tage'});
        w.daily.time.slice(1).forEach((d, i) => {
            const box = new St.BoxLayout({style_class: 'glas-szene-tag'});
            box.add_child(label(day(new Date(`${d}T12:00`), {weekday: 'short'}), 'glas-szene-klein', middle));
            box.add_child(weatherIcon(w.daily.weather_code[i + 1], 16, middle));
            box.add_child(label(`${round(w.daily.temperature_2m_max[i + 1])}°`, 'glas-szene-klein hell', middle));
            days.add_child(box);
        });
        card.add_child(days);
    }

    // ---------------------------------------------------------------- Limits
    _fillLimits() {
        const card = this._cards.get('limits');
        if (!card || this._off)
            return;
        card.destroy_all_children();
        const data = json(LIMITS);
        const groups = [['Claude', data?.claude], ['Codex', data?.codex]].filter(([, list]) => Array.isArray(list) && list.length);
        if (!groups.length) {
            card.add_child(label('Claude and Codex', 'glas-szene-konto'));
            card.add_child(label('Appears once Firefox has read your limits', 'glas-szene-klein'));
            return;
        }
        const short = n => ({'5 hours': '5 h', 'Week, all models': 'Week'})[n] ?? `${n}`.replace(/^Week, /, '');
        for (const [name, accounts] of groups) {
            for (const a of accounts) {
                card.add_child(label(accounts.length > 1 ? `${name}  ${a.name}` : name, 'glas-szene-konto'));
                const row = new St.BoxLayout({style_class: 'glas-szene-werte'});
                for (const v of (a.werte ?? []).slice(0, 3)) {
                    const over = v.neu && v.neu < Date.now();   // inzwischen zurueckgesetzt
                    const p = over ? 0 : Math.max(0, Math.min(100, Number(v.prozent) || 0)), state = p >= 90 ? ' voll' : p >= 70 ? ' mittel' : '';
                    const box = new St.BoxLayout({orientation: V, style_class: 'glas-szene-wert'}), d = new Date(v.neu ?? 0);
                    const until = !over && v.neu && p >= 70 ? `  until ${d - Date.now() < 86400000 ? d.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'}) : day(d, {weekday: 'short'})}` : '';
                    box.add_child(label(`${short(v.name)}  ${Math.round(p)} %${until}`, 'glas-szene-klein hell'));
                    box.add_child(tube(LINE, p, state));
                    row.add_child(box);
                }
                card.add_child(row);
            }
        }
    }
}
