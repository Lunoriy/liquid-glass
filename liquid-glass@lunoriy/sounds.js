// Soundboard: glass window with all sounds from ~/Music/Soundboard, also opens above fullscreen games.
// Every sound plays twice: into soundboard_mix (what the others hear, needs a separate service) and quietly into the own headphones.
// Super+B opens it, Ctrl+Alt+1 to 9 play directly, Ctrl+Alt+0 stops everything.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const MIX = 'soundboard_mix', COLUMNS = 4, MAX_AT_ONCE = 6;
const TYPES = /\.(wav|mp3|ogg|oga|opus|flac|m4a|aac|webm|mp4|mkv|mov)$/i;
const TOOL = `${GLib.get_user_data_dir()}/soundboard/prepare.sh`;
const CACHE = `${GLib.get_user_cache_dir()}/soundboard`;
const CONFIG = `${GLib.get_user_config_dir()}/glass-sounds.json`;
const V = Clutter.Orientation.VERTICAL, MID = {y_align: Clutter.ActorAlign.CENTER};

export class Sounds {
    // glass(actor) puts glass behind the window
    constructor(glass, dir) {
        this._glass = glass;
        this._dir = dir;
    }

    enable() {
        this._running = new Map();   // key: set of running processes
        this._ready = new Map();     // file: promise of the prepared version
        this._timers = new Map();
        this._config = {others: 0.9, me: 0.5};
        try {
            Object.assign(this._config, JSON.parse(new TextDecoder().decode(GLib.file_get_contents(CONFIG)[1])));
        } catch {}
        const music = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_MUSIC) ?? `${GLib.get_home_dir()}/Music`;
        this.folder = `${music}/Soundboard`;
        GLib.mkdir_with_parents(this.folder, 0o755);
        GLib.mkdir_with_parents(CACHE, 0o700);
        this._monitor = Gio.File.new_for_path(this.folder).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._monitor.connect('changed', () => this._later('scan', 700, () => this._scan()));

        this._button = new PanelMenu.Button(0.5, 'Soundboard', true);
        this._button.add_child(new St.Icon({icon_name: 'audio-speakers-symbolic', style_class: 'system-status-icon'}));
        this._button.connect('button-press-event', () => {
            this.toggle();
            return Clutter.EVENT_STOP;
        });
        Main.panel.addToStatusArea('glass-sounds', this._button, 0, 'right');

        const source = Gio.SettingsSchemaSource.new_from_directory(`${this._dir}/schemas`, Gio.SettingsSchemaSource.get_default(), false);
        const settings = new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.glass-sounds', true)});
        this._keys = [];
        const key = (name, callback) => {
            Main.wm.addKeybinding(name, settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.SYSTEM_MODAL, callback);
            this._keys.push(name);
        };
        key('soundboard', () => this.toggle());
        key('soundboard-stop', () => this.stop());
        for (let i = 1; i <= 9; i++)
            key(`sound-${i}`, () => this.sounds[i - 1] && this.play(this.sounds[i - 1]));
        this._scan();
    }

    disable() {
        this._off = true;
        this.close(true);
        this.stop();
        this._keys.forEach(name => Main.wm.removeKeybinding(name));
        this._timers.forEach(id => GLib.source_remove(id));
        this._timers.clear();
        this._monitor.cancel();
        this._button.destroy();
    }

    _later(name, ms, callback) {
        if (this._timers.has(name))
            GLib.source_remove(this._timers.get(name));
        this._timers.set(name, GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(name);
            callback();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _save() {
        this._later('save', 600, () => GLib.file_set_contents(CONFIG, JSON.stringify(this._config)));
    }

    // ---------------------------------------------------------------- Files
    _scan() {
        const found = [];
        try {
            const dir = GLib.Dir.open(this.folder, 0);
            for (let n; (n = dir.read_name());)
                TYPES.test(n) && !n.startsWith('.') && found.push(n);
            dir.close();
        } catch {}
        found.sort((a, b) => a.localeCompare(b, 'en', {numeric: true}));
        this.sounds = found.map(n => ({path: `${this.folder}/${n}`, name: n.replace(TYPES, '').replace(/^\d+[ ._-]+/, '')}));
        this._fill();
        // prepare one after the other, so they do not all compute at once
        this.sounds.reduce((p, s) => p.then(() => !this._off && this._prepare(s)).catch(() => {}), Promise.resolve());
    }

    _run(argv) {
        return new Promise((resolve, reject) => {
            const p = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            p.wait_check_async(null, (_p, r) => {
                try {
                    resolve(p.wait_check_finish(r));
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    // Version with even loudness, once per file and change
    _prepare(sound) {
        let stamp = '';
        try {
            const info = Gio.File.new_for_path(sound.path).query_info('time::modified,standard::size', 0, null);
            stamp = `${info.get_attribute_uint64('time::modified')} ${info.get_size()}`;
        } catch {}
        const out = `${CACHE}/${GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, `${sound.path} ${stamp}`, -1)}.wav`;
        if (GLib.file_test(out, GLib.FileTest.EXISTS))
            return Promise.resolve(out);
        if (!this._ready.has(out))
            this._ready.set(out, this._run([TOOL, sound.path, out]).then(() => out).finally(() => this._ready.delete(out)));
        return this._ready.get(out);
    }

    // ---------------------------------------------------------------- Playback
    async play(sound) {
        let file;
        try {
            file = await this._prepare(sound);
        } catch {
            if (!this._off)
                Main.notify('Soundboard', `“${sound.name}” could not be read.`);
            return;
        }
        this._start(sound.path, file);
    }

    _start(id, file) {
        if (this._off)
            return;
        if ([...this._running.values()].reduce((n, s) => n + s.size, 0) >= MAX_AT_ONCE * 2)
            this.stop();
        if (!this._others()) {
            if (!this._warned)
                Main.notify('Soundboard', 'The virtual microphone is not running. Only you can hear the sounds.');
            this._warned = true;
        }
        const set = this._running.get(id) ?? new Set();
        this._running.set(id, set);
        const targets = [];
        if (this._others())
            targets.push([this._config.others, ['--target', MIX]]);
        if (this._config.me > 0.01)
            targets.push([this._config.me, []]);
        for (const [volume, target] of targets) {
            const p = Gio.Subprocess.new(['pw-play', '--volume', (volume * volume).toFixed(3), '--latency', '40ms', '--media-role', 'Game', ...target, file], Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            set.add(p);
            p.wait_async(null, (_p, r) => {
                try {
                    p.wait_finish(r);
                } catch {}
                set.delete(p);
                if (!this._off)
                    this._mark();
            });
        }
        this._mark();
    }

    // Is the service with the virtual microphone running? Without it pw-play would fall back to the headphones
    _others() {
        const now = GLib.get_monotonic_time();
        if (!this._checked || now - this._checked > 5e6) {
            this._checked = now;
            this._online = getMixerControl().get_sinks().some(s => s.name === MIX);
        }
        return this._online;
    }

    stop() {
        this._running.forEach(set => set.forEach(p => p.force_exit()));
        this._running.clear();
        this._mark();
    }

    // Read text aloud
    async say(text) {
        const out = `${CACHE}/speech-${GLib.get_monotonic_time()}`;
        try {
            await this._run(['espeak-ng', '-v', /[äöüß]|\b(ich|du|ist|der|die|das|und|nicht)\b/i.test(text) ? 'de' : 'en', '-s', '150', '-w', `${out}.raw`, '--', text]);
            await this._run([TOOL, `${out}.raw`, `${out}.wav`]);
            this._start('speech', `${out}.wav`);
        } catch {
            Main.notify('Soundboard', 'Could not speak this text.');
        }
        this._later('speech', 60000, () => this._run(['find', CACHE, '-name', 'speech-*', '-mmin', '+1', '-delete']).catch(() => {}));
    }

    // ---------------------------------------------------------------- Window
    toggle() {
        this._win ? this.close() : this.open();
    }

    open() {
        const m = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const shade = this._win = new St.Widget({reactive: true, x: m.x, y: m.y, width: m.width, height: m.height, layout_manager: new Clutter.BinLayout()});
        Main.layoutManager.addTopChrome(shade);
        const grab = Main.pushModal(shade, {actionMode: Shell.ActionMode.SYSTEM_MODAL});
        if (grab.is_revoked?.()) {
            Main.popModal(grab);
            shade.destroy();
            this._win = null;
            return;
        }
        this._grab = grab;
        const card = this._card = new St.BoxLayout({orientation: V, style_class: 'glass-sounds', reactive: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true});
        shade.add_child(card);
        this._glass(card);
        shade.connect('button-press-event', (_a, e) => {
            const [x, y] = e.get_coords(), [cx, cy] = card.get_transformed_position();
            if (x < cx || y < cy || x > cx + card.width || y > cy + card.height)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });
        shade.connect('key-press-event', (_a, e) => {
            const k = e.get_key_symbol(), n = k - Clutter.KEY_1, pad = k - Clutter.KEY_KP_1;
            if (k === Clutter.KEY_Escape)
                this.close();
            else if (global.stage.key_focus === this._entry?.clutter_text)
                return Clutter.EVENT_PROPAGATE;
            else if (k === Clutter.KEY_0 || k === Clutter.KEY_KP_0 || k === Clutter.KEY_space)
                this.stop();
            else if (this.sounds[n >= 0 && n < 9 ? n : pad >= 0 && pad < 9 ? pad : -1])
                this.play(this.sounds[n >= 0 && n < 9 ? n : pad]);
            else
                return Clutter.EVENT_PROPAGATE;
            return Clutter.EVENT_STOP;
        });

        const head = new St.BoxLayout({style_class: 'glass-sounds-head'}), state = this._state = new St.Label({style_class: 'glass-island-quiet', x_expand: true, ...MID});
        head.add_child(new St.Label({text: 'Soundboard', style_class: 'glass-sounds-title', ...MID}));
        head.add_child(state);
        const small = (icon, name, act) => {
            const b = new St.Button({style_class: 'glass-island-button', accessible_name: name, child: new St.Icon({icon_name: icon, icon_size: 18})});
            b.connect('clicked', act);
            head.add_child(b);
        };
        small('media-playback-stop-symbolic', 'Stop all', () => this.stop());
        small('folder-open-symbolic', 'Open the sounds folder', () => {
            this.close();
            Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(this.folder).get_uri(), global.create_app_launch_context(0, -1));
        });
        card.add_child(head);
        this._scroll = new St.ScrollView({style_class: 'glass-sounds-scroll', hscrollbar_policy: St.PolicyType.NEVER, overlay_scrollbars: true});
        this._grid = new St.BoxLayout({orientation: V, style_class: 'glass-sounds-grid'});
        this._scroll.set_child(this._grid);
        card.add_child(this._scroll);
        this._entry = new St.Entry({hint_text: 'Type something to say it out loud, then press Enter', style_class: 'glass-sounds-text', can_focus: true, x_expand: true});
        this._entry.clutter_text.connect('activate', () => {
            const text = this._entry.text.trim().slice(0, 300);
            this._entry.text = '';
            if (text)
                this.say(text);
        });
        card.add_child(this._entry);
        const levels = new St.BoxLayout({style_class: 'glass-sounds-slider'});
        for (const [name, id] of [['Others hear', 'others'], ['You hear', 'me']]) {
            const s = new Slider(this._config[id]);
            s.x_expand = true;
            s.y_align = Clutter.ActorAlign.CENTER;
            s.connect('notify::value', () => {
                this._config[id] = s.value;
                this._save();
            });
            const row = new St.BoxLayout({style_class: 'glass-island-row', x_expand: true});
            row.add_child(new St.Label({text: name, style_class: 'glass-island-quiet', ...MID}));
            row.add_child(s);
            levels.add_child(row);
        }
        card.add_child(levels);
        this._fill();
        shade.grab_key_focus();
        card.set_pivot_point(0.5, 0.5);
        card.set({opacity: 0, scale_x: 0.94, scale_y: 0.94});
        card.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 220, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
    }

    close(now = false) {
        const win = this._win;
        if (!win)
            return;
        Main.popModal(this._grab);
        this._win = this._grab = this._grid = this._entry = this._state = this._tiles = null;
        win.reactive = false;
        if (now)
            win.destroy();
        else
            this._card.ease({opacity: 0, scale_x: 0.96, scale_y: 0.96, duration: 140, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onStopped: () => win.destroy()});
    }

    _fill() {
        if (!this._grid)
            return;
        this._grid.destroy_all_children();
        this._tiles = new Map();
        let row;
        this.sounds.forEach((s, i) => {
            if (i % COLUMNS === 0)
                this._grid.add_child(row = new St.BoxLayout({style_class: 'glass-sounds-row'}));
            const box = new St.BoxLayout({style_class: 'glass-sounds-content', x_expand: true}), name = new St.Label({text: s.name, x_expand: true, ...MID});
            name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            box.add_child(name);
            if (i < 9)
                box.add_child(new St.Label({text: `${i + 1}`, style_class: 'glass-sounds-count', ...MID}));
            const tile = new St.Button({style_class: 'glass-sounds-key', can_focus: true, child: box});
            tile.connect('clicked', () => this.play(s));
            row.add_child(tile);
            this._tiles.set(s.path, tile);
        });
        if (!this.sounds.length)
            this._grid.add_child(new St.Label({text: 'Put sound files into Music/Soundboard', style_class: 'glass-island-quiet'}));
        this._mark();
    }

    _mark() {
        if (!this._tiles)
            return;
        this._tiles.forEach((tile, path) => (this._running.get(path)?.size ? tile.add_style_pseudo_class('checked') : tile.remove_style_pseudo_class('checked')));
        this._state.text = this._others() ? 'Pick “Soundboard-Mic” as input in Discord' : 'Virtual microphone is off, only you hear this';
    }
}
