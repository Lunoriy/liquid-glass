// Schlanke obere Leiste: Logo-Menue, Apps, Places, Workspaces und Messwerte in einem.
// Ersetzt logomenu, apps-menu, places-menu, space-bar und Vitals. Grundregeln: Menues entstehen erst beim Oeffnen
// und werden danach verworfen, Beschriftungen aendern sich nur bei neuem Text, ein einziger Zeitgeber fuer alles.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';

const TICK = 2;       // Sekunden zwischen zwei Messungen
const GPU_TICK = 4;   // nvidia-smi laeuft einmal dauerhaft und meldet sich in diesem Abstand
const wm = global.workspace_manager;
const decoder = new TextDecoder();

function read(path) {
    try {
        return decoder.decode(GLib.file_get_contents(path)[1]);
    } catch {
        return '';
    }
}
const size = b => b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`;

// Menue, dessen Inhalt nur existiert, solange es offen ist
const LazyButton = GObject.registerClass({
    GTypeName: `GlasLeisteButton${import.meta.url.split("?v=")[1] ?? ""}`,   // je Ladevorgang eindeutig, sonst scheitert das Neuladen
}, class GlasLeisteButton extends PanelMenu.Button {
    _init(name, build) {
        super._init(0.5, name);
        const {menu} = this;
        const open = menu.open.bind(menu);
        menu.open = animate => {
            if (!menu.isOpen) {
                this._dropLater(false);
                menu.removeAll();
                build(menu);
            }
            open(animate);
        };
        menu.connect('open-state-changed', (_m, isOpen) => this._dropLater(!isOpen));
        this.connect('destroy', () => this._dropLater(false));
    }

    _dropLater(on) {
        if (this._drop)
            GLib.source_remove(this._drop);
        this._drop = on ? GLib.timeout_add(GLib.PRIORITY_LOW, 600, () => {
            this._drop = 0;
            this.menu.removeAll();
            return GLib.SOURCE_REMOVE;
        }) : 0;
    }
});

function add(menu, text, callback) {
    const item = new PopupMenu.PopupMenuItem(text);
    item.connect('activate', callback);
    menu.addMenuItem(item);
    return item;
}
const line = menu => menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
const label = text => new St.Label({text, y_expand: true, y_align: Clutter.ActorAlign.CENTER});

export class Leiste {
    constructor(dir) {
        this._dir = dir;
    }

    enable() {
        this._ids = [];
        this._buttons = [];
        this._logo();
        this._apps();
        this._places();
        this._workspaces();
        this._sensors();
        this._activities = Main.panel.statusArea.activities?.container;
        this._activities?.hide();
    }

    disable() {
        this._off = true;   // Aufraeumen loest selbst noch Signale aus
        this._selection?.stop();
        for (const key of ['workspace-menu', 'workspace-left', 'workspace-right'])
            Main.wm.removeKeybinding(key);
        for (const id of [this._timer, this._update])
            id && GLib.source_remove(id);
        this._timer = this._update = 0;
        this._gpuCancel?.cancel();
        this._gpuProcess?.force_exit();
        this._gpuProcess = null;
        this._ids.forEach(([object, id]) => object.disconnect(id));
        this._buttons.forEach(button => button.destroy());
        this._buttons = [];
        this._boxes = [];
        if (!Main.sessionMode.isLocked)
            this._activities?.show();
    }

    _on(object, signal, callback) {
        this._ids.push([object, object.connect(signal, callback)]);
    }

    _icon(name, size, style) {
        return new St.Icon({gicon: Gio.icon_new_for_string(`${this._dir}/bilder/${name}-symbolic.svg`), icon_size: size, style_class: style});
    }

    _place(name, button, index, box) {
        this._buttons.push(button);
        Main.panel.addToStatusArea(name, button, index, box);
    }

    // ---------------------------------------------------------------- Logo
    _logo() {
        const button = new LazyButton('Logo', menu => {
            add(menu, 'About My System', () => Util.spawn(['gnome-control-center', 'system', 'about']));
            line(menu);
            add(menu, 'App Grid', () => Main.overview.showApps());
            line(menu);
            add(menu, 'Software Center', () => Util.trySpawnCommandLine('gnome-software'));
            add(menu, 'System Monitor', () => Util.trySpawnCommandLine('gnome-system-monitor'));
            add(menu, 'Terminal', () => Util.trySpawnCommandLine('alacritty'));
            add(menu, 'Extensions', () => Shell.AppSystem.get_default().lookup_app('org.gnome.Extensions.desktop')?.activate());
            line(menu);
            add(menu, 'Force Quit App', () => this._forceQuit());
        });
        button.add_child(this._icon('arch-logo', 30, 'system-status-icon'));
        // Mittelklick oeffnet die Uebersicht
        button.connect('captured-event', (_a, event) => {
            if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_MIDDLE)
                return Clutter.EVENT_PROPAGATE;
            button.menu.close();
            Main.overview.toggle();
            return Clutter.EVENT_STOP;
        });
        this._place('glas-logo', button, 0, 'left');
    }

    async _forceQuit() {
        const {SelectionWindow} = await import('./beenden.js');
        this._selection?.stop();
        this._selection = new SelectionWindow();
        this._selection.connect('stop', () => (this._selection = null));
    }

    // ---------------------------------------------------------------- Apps
    _apps() {
        const button = new LazyButton('Apps', menu => this._buildApps(menu));
        button.add_child(label('Apps'));
        this._place('glas-apps', button, 1, 'left');
    }

    _groups() {
        const system = Shell.AppSystem.get_default();
        const groups = [['Favorites', global.settings.get_strv('favorite-apps').map(id => system.lookup_app(id)).filter(Boolean)]];
        const NAMES = [['Internet', /^Network$/], ['Games', /^Game$/], ['Graphics', /^Graphics$/], ['Sound & Video', /^(AudioVideo|Audio|Video)$/],
            ['Office', /^Office$/], ['Programming', /^Development$/], ['Education', /^(Education|Science)$/], ['System Tools', /^(System|Settings)$/], ['Accessories', /^Utility$/]];
        const found = new Map(NAMES.map(([name]) => [name, []]));
        const other = [];
        for (const info of system.get_installed()) {
            const app = info.should_show() && system.lookup_app(info.get_id());
            if (!app)
                continue;
            const own = (info.get_categories() ?? '').split(';');
            const hit = NAMES.find(([, match]) => own.some(c => match.test(c)));
            (hit ? found.get(hit[0]) : other).push(app);
        }
        for (const [name, apps] of [...found, ['Other', other]]) {
            if (apps.length)
                groups.push([name, apps.sort((a, b) => a.get_name().localeCompare(b.get_name()))]);
        }
        return groups;
    }

    _buildApps(menu) {
        const section = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(section);
        const row = new St.BoxLayout({style_class: 'glas-apps'});
        const left = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        const right = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        const scroll = new St.ScrollView({child: right, style_class: 'glas-apps-liste', hscrollbar_policy: St.PolicyType.NEVER, x_expand: true});
        row.add_child(left);
        row.add_child(scroll);
        section.actor.add_child(row);

        const items = [];
        const show = (item, apps) => {
            items.forEach(other => other[other === item ? 'add_style_class_name' : 'remove_style_class_name']('glas-gewaehlt'));
            right.destroy_all_children();
            scroll.vadjustment.value = 0;
            for (const app of apps) {
                const entry = new PopupMenu.PopupBaseMenuItem();
                entry.add_child(app.create_icon_texture(24));
                entry.add_child(new St.Label({text: app.get_name(), y_align: Clutter.ActorAlign.CENTER}));
                entry.connect('activate', () => {
                    menu.close();
                    app.open_new_window(-1);
                });
                right.add_child(entry);
            }
        };
        for (const [name, apps] of this._groups()) {
            const item = new PopupMenu.PopupMenuItem(name);
            item.connect('notify::active', () => item.active && show(item, apps));
            items.push(item);
            left.add_child(item);
            if (items.length === 1)
                show(item, apps);
        }
    }

    // ---------------------------------------------------------------- Places
    _places() {
        const button = new LazyButton('Places', menu => this._buildPlaces(menu));
        button.add_child(label('Places'));
        this._place('glas-places', button, 2, 'left');
    }

    _buildPlaces(menu) {
        const go = (name, icon, uri) => {
            const item = new PopupMenu.PopupImageMenuItem(name, icon);
            item.connect('activate', () => Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null, (_o, result) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(result);
                } catch (e) {
                    Main.notifyError(`Could not open “${name}”`, e.message);
                }
            }));
            menu.addMenuItem(item);
            return item;
        };
        const home = Gio.File.new_for_path(GLib.get_home_dir());
        const shown = new Set([home.get_uri()]);
        go('Home', 'user-home-symbolic', home.get_uri());
        const D = GLib.UserDirectory;
        for (const [dir, icon] of [[D.DIRECTORY_DOCUMENTS, 'folder-documents'], [D.DIRECTORY_DOWNLOAD, 'folder-download'], [D.DIRECTORY_MUSIC, 'folder-music'],
            [D.DIRECTORY_PICTURES, 'folder-pictures'], [D.DIRECTORY_VIDEOS, 'folder-videos']]) {
            const path = GLib.get_user_special_dir(dir);
            const file = path && Gio.File.new_for_path(path);
            if (!file || shown.has(file.get_uri()) || !file.query_exists(null))
                continue;
            shown.add(file.get_uri());
            go(file.get_basename(), `${icon}-symbolic`, file.get_uri());
        }
        go('Trash', 'user-trash-symbolic', 'trash:///');

        // Laufwerke und Netzwerk: nur beim Oeffnen nachgesehen, keine Dauerueberwachung
        const monitor = Gio.VolumeMonitor.get();
        line(menu);
        go('Computer', 'drive-harddisk-symbolic', 'file:///');
        for (const volume of monitor.get_volumes().filter(v => !v.get_mount())) {
            const item = new PopupMenu.PopupImageMenuItem(volume.get_name(), volume.get_symbolic_icon());
            item.connect('activate', () => volume.mount(Gio.MountMountFlags.NONE, new Gio.MountOperation(), null, (v, result) => {
                try {
                    v.mount_finish(result);
                    Gio.AppInfo.launch_default_for_uri(v.get_mount().get_default_location().get_uri(), global.create_app_launch_context(0, -1));
                } catch (e) {
                    Main.notifyError(`Could not open “${v.get_name()}”`, e.message);
                }
            }));
            menu.addMenuItem(item);
        }
        for (const mount of monitor.get_mounts().filter(m => !m.is_shadowed())) {
            const uri = mount.get_default_location().get_uri();
            shown.add(uri);
            const item = go(mount.get_name(), mount.get_symbolic_icon(), uri);
            if (!mount.can_eject() && !mount.can_unmount())
                continue;
            const eject = new St.Button({style_class: 'button glas-auswerfen', x_expand: true, x_align: Clutter.ActorAlign.END,
                child: new St.Icon({icon_name: 'media-eject-symbolic', style_class: 'popup-menu-icon'})});
            eject.connect('clicked', () => {
                const how = mount.can_eject() ? 'eject' : 'unmount';
                mount[`${how}_with_operation`](Gio.MountUnmountFlags.NONE, new Gio.MountOperation(), null, (m, result) => {
                    try {
                        m[`${how}_with_operation_finish`](result);
                    } catch (e) {
                        Main.notifyError(`Could not eject “${m.get_name()}”`, e.message);
                    }
                });
                menu.close();
            });
            item.add_child(eject);
        }

        const marks = read(`${GLib.get_user_config_dir()}/gtk-3.0/bookmarks`).split('\n').filter(Boolean).map(entry => {
            const cut = entry.indexOf(' ');
            const uri = cut < 0 ? entry : entry.slice(0, cut);
            return [uri, cut < 0 ? decodeURIComponent(uri.split('/').pop() || uri) : entry.slice(cut + 1)];
        }).filter(([uri]) => !shown.has(uri));
        if (marks.length)
            line(menu);
        marks.forEach(([uri, name]) => go(name, uri.startsWith('file:') ? 'folder-symbolic' : 'folder-remote-symbolic', uri));
    }

    // ---------------------------------------------------------------- Workspaces
    _workspaces() {
        this._names = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._boxes = [];
        const button = this._bar = new LazyButton('Workspaces', menu => this._buildWorkspaceMenu(menu));
        button._clickGesture?.set_enabled(false);
        button.track_hover = false;
        button.add_style_class_name('glas-workspaces');
        this._row = new St.BoxLayout();
        button.add_child(this._row);
        this._place('glas-workspaces', button, 3, 'left');

        const refresh = () => this._refreshSoon();
        for (const signal of ['active-workspace-changed', 'workspaces-reordered', 'workspace-added', 'workspace-removed'])
            this._on(wm, signal, refresh);
        this._on(global.window_manager, 'map', refresh);
        this._on(global.window_manager, 'destroy', refresh);
        this._on(global.display, 'window-created', (_d, w) => {
            const id = w.connect('workspace-changed', refresh);
            w.connect('unmanaged', () => w.disconnect(id));
        });
        this._on(this._names, 'changed::workspace-names', refresh);
        this._on(Main.panel, 'scroll-event', (_a, event) => this._scroll(event));

        const source = Gio.SettingsSchemaSource.new_from_directory(`${this._dir}/schemas`, Gio.SettingsSchemaSource.get_default(), false);
        const settings = new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.glas-leiste', true)});
        const key = (name, callback) => Main.wm.addKeybinding(name, settings, Meta.KeyBindingFlags.NONE, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, callback);
        key('workspace-menu', () => button.menu.toggle());
        key('workspace-left', () => this._move(wm.get_active_workspace_index(), wm.get_active_workspace_index() - 1));
        key('workspace-right', () => this._move(wm.get_active_workspace_index(), wm.get_active_workspace_index() + 1));
        this._refresh();
    }

    _refreshSoon() {
        if (this._off)
            return;
        this._update ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._update = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        const n = wm.n_workspaces;
        while (this._boxes.length > n)
            this._boxes.pop().destroy();
        while (this._boxes.length < n)
            this._boxes.push(this._box(this._boxes.length));
        const names = this._names.get_strv('workspace-names');
        const active = wm.get_active_workspace_index();
        for (let i = 0; i < n; i++) {
            const used = wm.get_workspace_by_index(i).list_windows().some(w => !w.skip_taskbar && !w.on_all_workspaces);
            const extra = i > 0 && i === n - 1 && !used && Meta.prefs_get_dynamic_workspaces();
            const text = extra ? '+' : names[i] || `${i + 1}`;
            const style = `glas-ws${i === active ? ' aktiv' : used ? '' : ' leer'}`;
            const {child} = this._boxes[i];
            if (child.text !== text)
                child.text = text;
            if (child.style_class !== style)
                child.style_class = style;
        }
    }

    _box(index) {
        const box = new St.Bin({reactive: true, can_focus: true, track_hover: true,
            child: new St.Label({y_align: Clutter.ActorAlign.CENTER, style_class: 'glas-ws'})});
        this._row.add_child(box);
        let pressed = 0;
        box.connect('button-press-event', (_a, event) => {
            if (event.get_button() === Clutter.BUTTON_SECONDARY) {
                this._bar.menu.toggle();
                return Clutter.EVENT_STOP;
            }
            pressed = event.get_time();
            return Clutter.EVENT_PROPAGATE;
        });
        box.connect('button-release-event', (_a, event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY || !pressed || event.get_time() - pressed > 300)
                return Clutter.EVENT_PROPAGATE;
            pressed = 0;
            this._go(index);
            return Clutter.EVENT_STOP;
        });
        // Ziehen auf einen anderen Workspace sortiert um
        box._delegate = {
            glasWorkspace: index,
            getDragActor: () => new St.Label({text: box.child.text, style_class: 'glas-ws aktiv'}),
            getDragActorSource: () => box,
            handleDragOver: source => source.glasWorkspace === undefined ? DND.DragMotionResult.CONTINUE : DND.DragMotionResult.MOVE_DROP,
            acceptDrop: source => {
                if (source.glasWorkspace === undefined)
                    return false;
                this._move(source.glasWorkspace, index);
                return true;
            },
        };
        DND.makeDraggable(box, {});
        return box;
    }

    _go(index) {
        if (index === wm.get_active_workspace_index())
            Main.overview.toggle();
        else
            wm.get_workspace_by_index(index)?.activate(global.get_current_time());
    }

    _move(from, to) {
        const workspace = wm.get_workspace_by_index(from);
        if (!workspace || from === to || to < 0 || to >= wm.n_workspaces)
            return;
        wm.reorder_workspace(workspace, to);
        // eigene Namen wandern mit
        const names = this._names.get_strv('workspace-names');
        if (names[from] || names[to]) {
            while (names.length <= Math.max(from, to))
                names.push('');
            names.splice(to, 0, ...names.splice(from, 1));
            this._names.set_strv('workspace-names', names);
        }
    }

    _scroll(event) {
        const step = {[Clutter.ScrollDirection.UP]: -1, [Clutter.ScrollDirection.DOWN]: 1}[event.get_scroll_direction()];
        if (!step)
            return Clutter.EVENT_PROPAGATE;
        const now = Date.now();
        if (now >= (this._scrolled ?? 0) + 200) {
            this._scrolled = now;
            wm.get_workspace_by_index(wm.get_active_workspace_index() + step)?.activate(global.get_current_time());
        }
        return Clutter.EVENT_STOP;
    }

    _buildWorkspaceMenu(menu) {
        const index = wm.get_active_workspace_index();
        const names = this._names.get_strv('workspace-names');
        const old = names[index] ?? '';
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Rename current workspace'));
        const item = new PopupMenu.PopupBaseMenuItem({activate: false});
        const entry = new St.Entry({text: old, x_expand: true, can_focus: true});
        item.add_child(entry);
        menu.addMenuItem(item);
        item.connect('notify::active', () => item.active && entry.grab_key_focus());
        entry.clutter_text.connect('activate', () => menu.close());
        const closed = menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen) {
                entry.grab_key_focus();
                entry.clutter_text.set_selection(0, -1);
                return;
            }
            menu.disconnect(closed);
            const name = entry.text.trim();
            if (name === old)
                return;
            while (names.length <= index)
                names.push('');
            names[index] = name;
            while (names.length && !names.at(-1))
                names.pop();
            this._names.set_strv('workspace-names', names);
        });
        line(menu);
        if (!Meta.prefs_get_dynamic_workspaces())
            add(menu, 'Add new workspace', () => wm.append_new_workspace(false, global.get_current_time()));
        add(menu, 'Remove current workspace', () => wm.n_workspaces > 1 && wm.remove_workspace(wm.get_active_workspace(), global.get_current_time()));
    }

    // ---------------------------------------------------------------- Messwerte
    _sensors() {
        const button = this._meter = new LazyButton('Sensors', menu => this._buildSensorMenu(menu));
        const row = new St.BoxLayout({style_class: 'glas-werte'});
        button.add_child(row);
        this._labels = {};
        for (const [name, icon] of [['cpu', 'cpu'], ['ram', 'memory'], ['vram', 'gpu'], ['temp', 'temperature'], ['net', 'network-download']]) {
            row.add_child(this._icon(icon, 16, 'system-status-icon'));
            this._labels[name] = new St.Label({text: '…', y_align: Clutter.ActorAlign.CENTER, style_class: `glas-wert glas-wert-${name}`});
            row.add_child(this._labels[name]);
        }
        this._place('glas-werte', button, 0, 'right');

        this._chips = [];
        for (let i = 0; i < 24; i++) {
            const dir = `/sys/class/hwmon/hwmon${i}`;
            const name = read(`${dir}/name`).trim();
            if (/^(coretemp|k10temp|nvme)$/.test(name))
                this._chips.push([name, `${dir}/temp1_input`]);
        }
        this._cpuTemp = this._chips.find(([name]) => name !== 'nvme')?.[1];
        this._cards = [];
        try {
            const list = Gio.File.new_for_path('/sys/class/net').enumerate_children('standard::name', 0, null);
            for (let info; (info = list.next_file(null));) {
                if (GLib.file_test(`/sys/class/net/${info.get_name()}/device`, GLib.FileTest.EXISTS))
                    this._cards.push(info.get_name());
            }
        } catch {}
        this._value = {};
        this._measure();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, TICK, () => {
            if (!Main.layoutManager.primaryMonitor?.inFullscreen)
                this._measure();
            return GLib.SOURCE_CONTINUE;
        });
        this._gpu().catch(e => e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || console.log(`Glas: ${e.message}`));
    }

    async _gpu() {
        if (!GLib.find_program_in_path('nvidia-smi'))
            return;
        this._gpuCancel = new Gio.Cancellable();
        this._gpuProcess = Gio.Subprocess.new(['nvidia-smi', '--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu',
            '--format=csv,noheader,nounits', '-l', `${GPU_TICK}`], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const stream = new Gio.DataInputStream({base_stream: this._gpuProcess.get_stdout_pipe()});
        const next = () => new Promise((resolve, reject) => stream.read_line_async(GLib.PRIORITY_LOW, this._gpuCancel, (s, result) => {
            try {
                resolve(s.read_line_finish_utf8(result)[0]);
            } catch (e) {
                reject(e);
            }
        }));
        for (let text; (text = await next()) !== null;) {
            const [used, total, load, temp] = text.split(',').map(Number);
            if (total > 0) {
                Object.assign(this._value, {vramUsed: used, vramTotal: total, gpu: load, gpuTemp: temp});
                this._set('vram', `${Math.round(used / total * 100)}%`);
            }
        }
    }

    _set(name, text) {
        if (this._labels[name].text !== text)
            this._labels[name].text = text;
    }

    _measure() {
        const v = this._value;
        const stat = read('/proc/stat');
        const cpu = stat.slice(5, stat.indexOf('\n')).split(' ').map(Number);
        const idle = cpu[3] + cpu[4];
        const total = cpu.slice(0, 8).reduce((a, b) => a + b, 0);
        if (this._cpu && total > this._cpu[1]) {
            v.cpu = Math.round(100 * (1 - (idle - this._cpu[0]) / (total - this._cpu[1])));
            this._set('cpu', `${v.cpu}%`);
        }
        this._cpu = [idle, total];

        const memory = read('/proc/meminfo');
        const field = name => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(memory)?.[1] ?? 0) * 1024;
        v.ramTotal = field('MemTotal');
        v.ram = v.ramTotal - field('MemAvailable');
        this._memory = field;
        this._set('ram', `${Math.round(100 * v.ram / v.ramTotal)}%`);

        if (this._cpuTemp) {
            v.temp = Math.round(Number(read(this._cpuTemp)) / 1000);
            this._set('temp', `${v.temp}°C`);
        }

        const now = GLib.get_monotonic_time();
        const sum = kind => this._cards.reduce((n, card) => n + Number(read(`/sys/class/net/${card}/statistics/${kind}_bytes`)), 0);
        const net = [sum('rx'), sum('tx'), now];
        if (this._net) {
            const seconds = (now - this._net[2]) / 1e6;
            v.down = Math.max(0, (net[0] - this._net[0]) / seconds);
            v.up = Math.max(0, (net[1] - this._net[1]) / seconds);
            this._set('net', `${size(v.down)}/s`);
        }
        this._net = net;
        this.onValues?.(v);   // fuer die Fenster der Hochhaeuser (widgets.js)
        if (this._rows && this._meter.menu.isOpen)
            this._fill();
    }

    _buildSensorMenu(menu) {
        this._rows = new Map();
        const row = name => {
            const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'glas-messzeile'});
            item.add_child(new St.Label({text: name, x_expand: true}));
            const value = new St.Label({text: '–'});
            item.add_child(value);
            menu.addMenuItem(item);
            this._rows.set(name, value);
        };
        const blocks = [['Processor', 'CPU temperature', 'Load average'], ['Memory', 'Swap'], ['Graphics', 'Video memory', 'GPU temperature'],
            ['Download', 'Upload', 'Received since boot', 'Sent since boot'], [...this._chips.filter(([n]) => n === 'nvme').map((_c, i) => `SSD ${i + 1}`), 'Uptime']];
        blocks.forEach((names, i) => {
            i && line(menu);
            names.forEach(row);
        });
        line(menu);
        add(menu, 'System Monitor', () => Util.trySpawnCommandLine('gnome-system-monitor'));
        const gone = menu.connect('open-state-changed', (_m, isOpen) => {
            if (!isOpen) {
                menu.disconnect(gone);
                this._rows = null;
            }
        });
        this._fill();
    }

    _fill() {
        const v = this._value;
        const mib = 1048576;
        const up = Number(read('/proc/uptime').split(' ')[0]);
        const swap = this._memory('SwapTotal');
        const texts = {
            'Processor': `${v.cpu ?? '–'}%`, 'CPU temperature': `${v.temp ?? '–'}°C`, 'Load average': read('/proc/loadavg').split(' ').slice(0, 3).join('  '),
            'Memory': `${size(v.ram)} / ${size(v.ramTotal)}`, 'Swap': swap ? `${size(swap - this._memory('SwapFree'))} / ${size(swap)}` : 'off',
            'Graphics': `${v.gpu ?? '–'}%`, 'Video memory': v.vramTotal ? `${size(v.vramUsed * mib)} / ${size(v.vramTotal * mib)}` : '–', 'GPU temperature': `${v.gpuTemp ?? '–'}°C`,
            'Download': `${size(v.down ?? 0)}/s`, 'Upload': `${size(v.up ?? 0)}/s`, 'Received since boot': size(this._net[0]), 'Sent since boot': size(this._net[1]),
            'Uptime': `${Math.floor(up / 86400) ? `${Math.floor(up / 86400)} d ` : ''}${Math.floor(up % 86400 / 3600)} h ${Math.floor(up % 3600 / 60)} min`,
        };
        this._chips.filter(([name]) => name === 'nvme').forEach(([, path], i) => (texts[`SSD ${i + 1}`] = `${Math.round(Number(read(path)) / 1000)}°C`));
        for (const [name, value] of this._rows) {
            if (value.text !== texts[name])
                value.text = texts[name];
        }
    }
}
