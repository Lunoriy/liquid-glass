// Eigenes Dock am rechten Rand des Hauptmonitors, ersetzt Dash to Dock. Nutzt GNOMEs App-Icons samt Menue und Ziehen.
// Eingefahren ist es komplett ausgeblendet und kostet nichts.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const SIZES = [64, 56, 48, 40, 32, 24];   // groesste Icon-Groesse, die in 90 % der Hoehe passt
const GAP = 12;          // Abstand zwischen Icons
const EDGE = 8;          // Abstand zum Bildschirmrand
const PAD = 10;          // Innenabstand
const ROOM = 70;         // Platz links fuer herausgleitende Icons
const SLIDE = 200;       // Ein- und Ausfahren in ms
const PRESSURE = 100;    // so fest muss die Maus gegen den Rand druecken
// Icons gleiten beim Ueberfahren nach vorn wie bei macOS: [Groesse, nach vorn in px, zur Seite in px]
const ZOOM = [[1.32, 12, 0], [1.12, 4, 7]];
const ZOOM_TIME = 190;

const id = import.meta.url.split('?v=')[1] ?? '';
const tracker = Shell.WindowTracker.get_default();
const windowsOf = app => app.get_windows().filter(w => !w.skip_taskbar);

const AppButton = GObject.registerClass({
    GTypeName: `GlasDockApp${id}`,
}, class GlasDockApp extends Dash.DashIcon {
    _init(app) {
        super._init(app);
        this._popupMenuSide = St.Side.RIGHT;
    }

    _updateRunningStyle() {
        this._dot.hide();   // eigene Punkte, einer je Fenster
    }

    activate(button) {
        const state = Clutter.get_current_event()?.get_state() ?? 0;
        const open = windowsOf(this.app).filter(w => !w.minimized);
        const shift = state & Clutter.ModifierType.SHIFT_MASK;
        const plain = button !== Clutter.BUTTON_MIDDLE && !(state & Clutter.ModifierType.CONTROL_MASK);
        if (plain && open.length && !Main.overview.visible && (shift || tracker.focus_app === this.app))
            open.forEach(w => w.minimize());
        else
            super.activate(button);
    }
});

const PlaceButton = GObject.registerClass({
    GTypeName: `GlasDockPlace${id}`,
    Signals: {'menu-state-changed': {param_types: [GObject.TYPE_BOOLEAN]}},
}, class GlasDockPlace extends St.Button {
    _init(name, icon, activate, actions) {
        super._init({style_class: 'overview-tile', reactive: true, can_focus: true, track_hover: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE, accessible_name: name});
        this.name_ = name;
        this._icon = new St.Icon({style_class: 'overview-icon', ...icon});
        this._iconContainer = new St.Bin({child: this._icon});
        this.set_child(this._iconContainer);
        this.connect('clicked', (_b, button) => {
            if (button !== Clutter.BUTTON_SECONDARY) {
                activate();
            } else if (actions) {
                this._openMenu(actions);
            }
        });
        this.connect('destroy', () => this._menu?.destroy());
    }

    setSize(size) {
        this._icon.icon_size = size;
    }

    _openMenu(actions) {
        if (!this._menu) {
            this._menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.RIGHT);
            this._menu.actor.add_style_class_name('app-menu');
            this._menu.actor.hide();
            Main.uiGroup.add_child(this._menu.actor);
            this._manager = new PopupMenu.PopupMenuManager(this);
            this._manager.addMenu(this._menu);
            this._menu.connect('open-state-changed', (_m, open) => this.emit('menu-state-changed', open));
        }
        this._menu.removeAll();
        actions().forEach(([text, callback]) => this._menu.addAction(text, callback));
        this._menu.open();
    }
});

const launch = uri => {
    Main.overview.hide();
    Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null, (_s, result) => {
        try {
            Gio.AppInfo.launch_default_for_uri_finish(result);
        } catch (e) {
            Main.notifyError('Could not open location', e.message);
        }
    });
};

export class Dock {
    // glass(actor, live) legt das Glas auf eine Flaeche; live(): das echte Bild dahinter nehmen
    constructor(glass) {
        this._glass = glass;
    }

    enable() {
        this._signals = [];
        this._timers = new Map();
        this._items = new Map();
        this._windows = new Map();
        this._sources = [];
        this._remote = new Map();
        this._counts = new Map();
        this._holds = new Set();   // Gruende, warum das Dock offen bleibt
        this._shown = null;

        this.root = new St.Widget({name: 'glasDock', reactive: false, clip_to_allocation: true});
        this.strip = new St.Widget({style_class: 'glas-dock', reactive: true, track_hover: true, layout_manager: new Clutter.BinLayout()});
        this.background = new St.Widget({style_class: 'glas-dock-flaeche', x_expand: true, y_expand: true});
        this.box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER});
        this.marker = new St.Widget({style_class: 'glas-dock-marke', visible: false});
        this.label = new St.Label({style_class: 'dash-label', visible: false});
        this.box._delegate = this;
        this.strip.add_child(this.background);
        this.strip.add_child(this.box);
        this.root.add_child(this.strip);
        this.root.add_child(this.marker);
        Main.layoutManager.addChrome(this.root, {affectsStruts: false, trackFullscreen: false});
        Main.uiGroup.add_child(this.label);
        // Liegt ein Fenster dahinter, zeigt das Glas dieses, sonst nur den Bildschirmhintergrund
        this._glass(this.background, () => this._over && !Main.overview.visible);

        // GNOMEs eigenes Dash in der Uebersicht weicht unserem Dock
        this._controls = Main.overview._overview._controls;
        this._oldDash = Main.overview.dash;
        this._oldDash.get_preferred_height = () => [0, 0];
        this._oldDash.hide();
        this._on(this._oldDash, 'notify::visible', () => this._oldDash.visible && this._oldDash.hide());

        const sync = () => this._later('sync', 30, () => this._sync());
        const check = () => this._later('check', 60, () => this._check());
        this._on(AppFavorites.getAppFavorites(), 'changed', sync);
        this._on(Shell.AppSystem.get_default(), 'app-state-changed', sync);
        this._on(Shell.AppSystem.get_default(), 'installed-changed', () => {
            this._items.forEach((item, key) => key.startsWith('app:') && this._drop(key));
            sync();
        });
        this._on(tracker, 'notify::focus-app', () => this._dots());
        this._on(Main.layoutManager, 'monitors-changed', sync);
        this._on(global.display, 'workareas-changed', sync);
        this._on(global.display, 'in-fullscreen-changed', check);
        this._on(global.display, 'window-created', (_d, w) => this._watch(w));
        this._on(global.display, 'window-demands-attention', () => this._hold('urgent', 2500));
        this._on(global.display, 'window-marked-urgent', () => this._hold('urgent', 2500));
        for (const signal of ['map', 'minimize', 'unminimize', 'destroy', 'switch-workspace'])
            this._on(global.window_manager, signal, check);
        global.get_window_actors().forEach(a => this._watch(a.meta_window));

        this._on(Main.overview, 'showing', () => this._hold('overview'));
        this._on(Main.overview, 'hiding', () => {
            this._fromDesktop = false;
            this._release('overview');
        });
        this._on(Main.overview, 'item-drag-begin', () => {
            this._zoomTo(null);
            this._hold('drag');
        });
        for (const signal of ['item-drag-end', 'item-drag-cancelled']) {
            this._on(Main.overview, signal, () => {
                this.marker.hide();
                this._release('drag');
            });
        }
        if (Main.overview.visible)
            this._holds.add('overview');

        this.strip.connect('notify::hover', () => {
            if (this.strip.hover)
                this._hold('hover');
            else
                this._later('leave', 200, () => !this.strip.hover && this._release('hover'));
        });
        this.strip.connect('scroll-event', (_a, event) => this._scroll(event));

        const monitor = this._volumes = Gio.VolumeMonitor.get();
        for (const signal of ['mount-added', 'mount-removed', 'mount-changed'])
            this._on(monitor, signal, sync);
        try {
            this._trash = Gio.File.new_for_uri('trash:///');
            this._trashMonitor = this._trash.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._on(this._trashMonitor, 'changed', () => this._later('trash', 500, () => this._trashIcon()));
        } catch {
            this._trash = null;
        }

        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._on(this._notifications, 'changed::show-banners', () => this._badges());
        this._on(Main.messageTray, 'source-added', () => this._count());
        this._on(Main.messageTray, 'source-removed', () => this._count());
        this._launcher = Gio.DBus.session.signal_subscribe(null, 'com.canonical.Unity.LauncherEntry', 'Update', null, null,
            Gio.DBusSignalFlags.NONE, (_c, sender, _p, _i, _s, params) => {
                const [uri, props] = params.deepUnpack();
                const key = uri.replace(/^\w+:\/\//, '');
                const old = this._remote.get(key) ?? {};
                this._remote.set(key, {
                    sender,
                    count: Number(props['count']?.deepUnpack() ?? old.count ?? 0),
                    visible: props['count-visible']?.deepUnpack() ?? old.visible ?? false,
                });
                this._badges();
            });
        this._names = Gio.DBus.session.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus', null,
            Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, params) => {
                const [name, , owner] = params.deepUnpack();
                if (owner || !this._remote.size)
                    return;
                for (const [key, {sender}] of this._remote) {
                    if (sender === name)
                        this._remote.delete(key);
                }
                this._badges();
            });

        this._pressure = new Layout.PressureBarrier(PRESSURE, 1000, Shell.ActionMode.NORMAL);
        this._pressure.connect('trigger', () => {
            if (!Main.layoutManager.primaryMonitor?.inFullscreen)
                this._hold('peek', 700);   // danach haelt nur noch die Maus darauf
        });
        this._sync();
        this._count();
    }

    disable() {
        this._signals.forEach(([object, sid]) => object.disconnect(sid));
        this._sources.forEach(([object, sid]) => object.disconnect(sid));
        this._windows.forEach((ids, w) => ids.forEach(sid => w.disconnect(sid)));
        this._timers.forEach(sid => GLib.source_remove(sid));
        this._timers.clear();
        this._windows.clear();
        Gio.DBus.session.signal_unsubscribe(this._launcher);
        Gio.DBus.session.signal_unsubscribe(this._names);
        this._trashMonitor?.cancel();
        this._dropBarrier();
        this._pressure.destroy();
        [...this._items.keys()].forEach(key => this._drop(key));
        this.label.destroy();
        Main.layoutManager.removeChrome(this.root);
        this.root.destroy();
        this._controls.style = null;
        delete this._oldDash.get_preferred_height;
        this._oldDash.show();
        this._oldDash.queue_relayout();
        this._off = true;
    }

    _on(object, signal, callback) {
        this._signals.push([object, object.connect(signal, callback)]);
    }

    _later(name, ms, callback) {
        if (this._timers.has(name)) {
            if (ms < 100)
                return;   // schon geplant
            GLib.source_remove(this._timers.get(name));
        }
        this._timers.set(name, GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(name);
            callback();
            return GLib.SOURCE_REMOVE;
        }));
    }

    // ------------------------------------------------------------ Inhalt
    _sync() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || this._off)
            return;
        const favorites = AppFavorites.getAppFavorites().getFavorites();
        const pinned = new Set(favorites.map(a => a.get_id()));
        const running = Shell.AppSystem.get_default().get_running().filter(a => !pinned.has(a.get_id()) && windowsOf(a).length);
        const list = favorites.map(app => [`app:${app.get_id()}`, () => new AppButton(app)]);
        if (running.length)
            list.push(['sep:1', null], ...running.map(app => [`app:${app.get_id()}`, () => new AppButton(app)]));
        const mounts = this._volumes.get_mounts().filter(m => !m.is_shadowed() && (m.can_eject() || m.can_unmount()));
        if (mounts.length || this._trash)
            list.push(['sep:2', null]);
        for (const mount of mounts) {
            const uri = mount.get_root().get_uri();
            list.push([`mount:${uri}`, () => new PlaceButton(mount.get_name(), {gicon: mount.get_icon()}, () => launch(uri), () => [
                ['Open', () => launch(uri)],
                [mount.can_eject() ? 'Eject' : 'Unmount', () => this._eject(mount)],
            ])]);
        }
        if (this._trash) {
            list.push(['trash', () => new PlaceButton('Trash', {icon_name: 'user-trash'}, () => launch('trash:///'), () => [
                ['Open', () => launch('trash:///')],
                ['Empty Trash…', () => this._emptyTrash()],
            ])]);
        }
        list.push(['apps', () => new PlaceButton('Show Apps', {icon_name: 'view-app-grid-symbolic'}, () => this._toggleApps())]);

        // Icon-Groesse
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const icons = list.filter(([, make]) => make).length, seps = list.length - icons;
        const fits = s => icons * (s + GAP) + seps * (1 + GAP) + 2 * PAD <= area.height * 0.9;
        const size = SIZES.find(fits) ?? SIZES.at(-1);

        const keys = new Set(list.map(([key]) => key));
        [...this._items.keys()].filter(key => !keys.has(key)).forEach(key => this._drop(key));
        list.forEach(([key, make], index) => {
            let item = this._items.get(key);
            if (!item) {
                item = make ? this._item(key, make()) : new St.Widget({style_class: 'glas-dock-trenner', x_align: Clutter.ActorAlign.CENTER});
                this._items.set(key, item);
                this.box.add_child(item);
                if (key === 'trash')
                    this._trashIcon();
            }
            if (this.box.get_child_at_index(index) !== item)
                this.box.set_child_at_index(item, index);
            if (item.button) {
                item.set_size(size, size + GAP);
                if (item.button.icon)
                    item.button.icon.setIconSize(size);
                else
                    item.button.setSize(item.key === 'apps' ? Math.round(size * 0.8) : size);
            } else {
                item.set_size(Math.round(size * 0.7), 1);
                item.margin_top = item.margin_bottom = GAP / 2;
            }
        });

        // Lage: rechts, mittig
        const width = size + 2 * PAD, height = icons * (size + GAP) + seps * (1 + GAP) + 2 * PAD;
        const span = width + EDGE;
        this._rect = {x: monitor.x + monitor.width - span, y: area.y + Math.round((area.height - height) / 2), width: span, height};
        this._span = span;
        this.root.set_position(this._rect.x - ROOM, area.y);
        this.root.set_size(span + ROOM, area.height);
        this.strip.set_position(ROOM, this._rect.y - area.y);
        this.strip.set_size(span, height);
        this.strip.style = `padding-right: ${EDGE}px;`;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        this._controls.style = `padding-right: ${Math.round(span / scaleFactor)}px;`;
        this._setBarrier();
        this._dots();
        this._badges();
        this._check();
    }

    _item(key, button) {
        const item = new St.Widget({layout_manager: new Clutter.BinLayout()});
        item.key = key;
        item.button = button;
        button.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true});
        item.add_child(button);
        let menuOpen = false;
        button.connect('notify::hover', () => {
            if (button.hover && !menuOpen)
                this._zoomTo(item);
            else if (this._hovered === item)
                this._zoomTo(null);
        });
        button.connect('menu-state-changed', (_b, open) => {
            menuOpen = open;
            this._zoomTo(!open && button.hover ? item : null);
            open ? this._hold('menu') : this._release('menu');
        });
        if (button.app) {
            item.dots = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'glas-dock-punkte',
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true, translation_x: PAD - 2});
            item.add_child(item.dots);
            item.badge = new St.Label({style_class: 'glas-dock-zahl', visible: false, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START, x_expand: true, y_expand: true});
            button._iconContainer.add_child(item.badge);
            button.app.connectObject('windows-changed', () => this._later('sync', 30, () => this._sync()), item);
        }
        return item;
    }

    // Vom Desktop aus: App-Liste auf und wieder zu. In der Uebersicht: zwischen Fenstern und App-Liste wechseln
    _toggleApps() {
        const now = GLib.get_monotonic_time() / 1000;
        if (now < (this._toggled ?? 0) + 400)
            return;   // Doppelklick soll nicht gleich wieder schliessen
        this._toggled = now;
        const {showAppsButton} = this._oldDash;
        if (!Main.overview.visible || Main.overview.closing) {
            this._fromDesktop = true;
            Main.overview.showApps();
        } else if (showAppsButton.checked && this._fromDesktop) {
            Main.overview.hide();
        } else {
            showAppsButton.checked = !showAppsButton.checked;
        }
    }

    _drop(key) {
        const item = this._items.get(key);
        this._items.delete(key);
        if (this._hovered === item)
            this._zoomTo(null);
        item.button?.app?.disconnectObject(item);
        item.destroy();
    }

    _dots() {
        for (const item of this._items.values()) {
            if (!item.dots)
                continue;
            const {app} = item.button;
            const n = Math.min(4, windowsOf(app).length);
            while (item.dots.get_n_children() > n)
                item.dots.get_last_child().destroy();
            while (item.dots.get_n_children() < n)
                item.dots.add_child(new St.Widget({style_class: 'glas-dock-punkt'}));
            item.dots.opacity = tracker.focus_app === app ? 255 : 150;
        }
    }

    _trashIcon() {
        const item = this._items.get('trash');
        if (!item)
            return;
        this._trash.query_info_async('standard::icon', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, (f, result) => {
            try {
                const icon = f.query_info_finish(result).get_icon();
                if (!this._off && this._items.get('trash') === item)
                    item.button._icon.gicon = icon;
            } catch {
                // Papierkorb gerade nicht lesbar, Icon bleibt
            }
        });
    }

    // Nautilus fragt selbst nach, bevor es leert
    _emptyTrash() {
        Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2', 'org.gnome.Nautilus.FileOperations2', 'EmptyTrash',
            new GLib.Variant('(ba{sv})', [true, {}]), null, Gio.DBusCallFlags.NONE, -1, null, (c, result) => {
                try {
                    c.call_finish(result);
                } catch (e) {
                    Main.notifyError('Could not empty the trash', e.message);
                }
            });
    }

    _eject(mount) {
        const how = mount.can_eject() ? 'eject' : 'unmount';
        mount[`${how}_with_operation`](Gio.MountUnmountFlags.NONE, new Gio.MountOperation(), null, (m, result) => {
            try {
                m[`${how}_with_operation_finish`](result);
            } catch (e) {
                Main.notifyError(`Could not eject “${m.get_name()}”`, e.message);
            }
        });
    }

    // ------------------------------------------------------------ Zaehler
    _count() {
        this._sources.forEach(([object, sid]) => object.disconnect(sid));
        this._sources = [];
        this._counts.clear();
        const again = () => this._later('count', 50, () => this._count());
        for (const source of Main.messageTray.getSources()) {
            this._sources.push([source, source.connect('notification-added', again)]);
            const app = source.app ?? source._app;
            const key = app?.get_id?.() ?? app?.id;
            for (const n of source.notifications) {
                const sid = n.connect('destroy', () => {
                    this._sources = this._sources.filter(([object]) => object !== n);
                    again();
                });
                this._sources.push([n, sid]);
                if (key && !(n.resident && n.acknowledged))
                    this._counts.set(key, (this._counts.get(key) ?? 0) + 1);
            }
        }
        this._badges();
    }

    _badges() {
        const on = this._notifications.get_boolean('show-banners');
        for (const {badge, button} of this._items.values()) {
            if (!badge)
                continue;
            const key = button.app.get_id();
            const remote = this._remote.get(key);
            const n = on ? (remote?.visible ? remote.count : this._counts.get(key)) ?? 0 : 0;
            badge.visible = n > 0;
            if (n > 0)
                badge.text = n > 99 ? '99+' : `${n}`;
        }
    }

    // ------------------------------------------------------------ Ein- und Ausfahren
    _hold(why, ms = 0) {
        this._holds.add(why);
        if (ms)
            this._later(`hold-${why}`, ms, () => this._release(why));
        this._check();
    }

    _release(why) {
        if (this._holds.delete(why))
            this._check();
    }

    _watch(w) {
        if (this._windows.has(w))
            return;
        const check = () => this._later('check', 60, () => this._check());
        const ids = ['position-changed', 'size-changed', 'workspace-changed'].map(s => w.connect(s, check));
        ids.push(w.connect('unmanaged', () => {
            this._windows.delete(w);
            check();
        }));
        this._windows.set(w, ids);
    }

    _covered() {
        const active = global.workspace_manager.get_active_workspace(), r = this._rect;
        return [...this._windows.keys()].some(w => {
            if (w.minimized || w.is_override_redirect() || [Meta.WindowType.DESKTOP, Meta.WindowType.DOCK].includes(w.window_type) || !w.located_on_workspace(active))
                return false;
            const f = w.get_frame_rect();
            return f.x < r.x + r.width && f.x + f.width > r.x && f.y < r.y + r.height && f.y + f.height > r.y;
        });
    }

    _check() {
        if (this._off || !this._rect)
            return;
        const monitor = Main.layoutManager.primaryMonitor, over = this._covered();
        if (over !== this._over) {
            this._over = over;
            this.background.queue_redraw();
        }
        const show = this._holds.has('overview') || (!monitor?.inFullscreen && (this._holds.size > 0 || !over));
        if (show === this._shown)
            return;
        const first = this._shown === null;
        this._shown = show;
        this.strip.remove_all_transitions();
        if (first)
            this.strip.translation_x = show ? 0 : this._span;
        this.root.visible = show || !first;
        if (!show)
            this._zoomTo(null);
        this.strip.ease({
            translation_x: show ? 0 : this._span,
            duration: first ? 0 : SLIDE,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._shown)
                    this.root.hide();
            },
        });
    }

    _setBarrier() {
        const {x, y, width, height} = this._rect;
        const key = [x, y, width, height].join();
        if (this._barrierKey === key)
            return;
        this._dropBarrier();
        this._barrierKey = key;
        this._barrier = new Meta.Barrier({backend: global.backend, x1: x + width, x2: x + width, y1: y, y2: y + height, directions: Meta.BarrierDirection.NEGATIVE_X});
        this._pressure.addBarrier(this._barrier);
    }

    _dropBarrier() {
        if (!this._barrier)
            return;
        this._pressure.removeBarrier(this._barrier);
        this._barrier.destroy();
        this._barrier = this._barrierKey = null;
    }

    // ------------------------------------------------------------ Maus
    _zoomTo(hovered) {
        this._hovered = hovered;
        const items = this.box.get_children().filter(item => item.button);
        const center = hovered ? items.indexOf(hovered) : -1;
        items.forEach((item, i) => {
            const icon = item.button._iconContainer;
            const [scale, slide, spread] = (center >= 0 && ZOOM[Math.abs(i - center)]) || [1, 0, 0];
            if (scale === 1 && icon.scale_x === 1 && icon.translation_x === 0 && icon.translation_y === 0)
                return;
            icon.set_pivot_point(1, 0.5);
            icon.ease({
                scale_x: scale, scale_y: scale, translation_x: -slide, translation_y: Math.sign(i - center) * spread,
                duration: ZOOM_TIME, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        });
        if (!hovered) {
            this.label.hide();
            return;
        }
        this.label.text = hovered.button.app?.get_name() ?? hovered.button.name_;
        this.label.show();
        const [w, h] = this.label.get_size();
        const [x, y] = hovered.get_transformed_position();
        this.label.set_position(Math.round(x - w - hovered.width * 0.32 - 26), Math.round(y + (hovered.height - h) / 2));
    }

    _scroll(event) {
        const step = {[Clutter.ScrollDirection.UP]: -1, [Clutter.ScrollDirection.DOWN]: 1}[event.get_scroll_direction()];
        const now = GLib.get_monotonic_time() / 1000;
        if (!step || now < (this._scrolled ?? 0) + 200)
            return Clutter.EVENT_STOP;
        this._scrolled = now;
        const manager = global.workspace_manager;
        const next = manager.get_active_workspace_index() + step;
        if (next >= 0 && next < manager.n_workspaces)
            Main.wm.actionMoveWorkspace(manager.get_workspace_by_index(next));
        return Clutter.EVENT_STOP;
    }

    // ------------------------------------------------------------ Icons ziehen: anheften und umsortieren
    _target(source, y) {
        const app = source?.app;
        if (!(app instanceof Shell.App) || app.is_window_backed() || !global.settings.is_writable('favorite-apps'))
            return null;
        const favorites = AppFavorites.getAppFavorites().getFavorites().map(a => this._items.get(`app:${a.get_id()}`)).filter(Boolean);
        const pos = favorites.filter(item => item.y + item.height / 2 < y).length;
        const line = favorites[pos]?.y ?? (favorites.length ? favorites.at(-1).y + favorites.at(-1).height : 0);
        return {app, pos, line};
    }

    handleDragOver(source, _actor, _x, y) {
        const target = this._target(source, y);
        if (!target)
            return DND.DragMotionResult.NO_DROP;
        const [, top] = this.box.get_transformed_position();
        const [, rootTop] = this.root.get_transformed_position();
        this.marker.set_position(ROOM + PAD, Math.round(top - rootTop + target.line - 1));
        this.marker.set_size(this._span - EDGE - 2 * PAD, 3);
        this.marker.show();
        return AppFavorites.getAppFavorites().isFavorite(target.app.get_id()) ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.COPY_DROP;
    }

    acceptDrop(source, _actor, _x, y) {
        const target = this._target(source, y);
        this.marker.hide();
        if (!target)
            return false;
        const favorites = AppFavorites.getAppFavorites(), key = target.app.get_id();
        const from = favorites.getFavorites().findIndex(a => a.get_id() === key);
        const pos = from >= 0 && from < target.pos ? target.pos - 1 : target.pos;
        this._later('drop', 10, () => {
            if (from < 0)
                favorites.addFavoriteAtPos(key, pos);
            else if (from !== pos)
                favorites.moveFavoriteToPos(key, pos);
        });
        return true;
    }
}
