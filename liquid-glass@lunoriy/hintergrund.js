// Bewegter Hintergrund: startet den eigenen Player (liquid-glass/hintergrund) und haengt seine Fenster als Desktop ein, eins je Monitor.
// Der Player decodiert nur einmal, alle Monitore zeigen dieselben Bilder.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DATA = `${GLib.get_user_data_dir()}/glas-hintergrund`;
const SIGHUP = 1, SIGUSR1 = 10, SIGUSR2 = 12, SIGTERM = 15;

function read(name) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(`${DATA}/${name}`)[1]).trim();
    } catch {
        return '';
    }
}

export class Hintergrund {
    static vorhanden() {
        return ['glas-hintergrund', 'video.h264', 'fps'].every(f => GLib.file_test(`${DATA}/${f}`, GLib.FileTest.EXISTS));
    }

    // inUse() sagt, ob gerade Glas zu sehen ist; publish(liste) gibt die Hintergrundfenster an das Glas weiter
    constructor(publish, inUse) {
        this._publish = publish;
        this._inUse = inUse;
    }

    enable() {
        this._signals = [];
        this._timers = new Map();
        this._windows = [];
        this._crashes = 0;
        const on = (object, signal, callback) => this._signals.push([object, object.connect(signal, callback)]);
        on(global.display, 'window-created', (_d, w) => this._adopt(w));
        on(Main.layoutManager, 'monitors-changed', () => this._later('monitors', 500, () => {
            if (this._count === Main.layoutManager.monitors.length)
                this._place();
            else
                this._start();
        }));
        on(global.display, 'in-fullscreen-changed', () => this.check());
        for (const signal of ['showing', 'hidden'])
            on(Main.overview, signal, () => this.check());
        this._start();
    }

    disable() {
        this._signals.forEach(([object, id]) => object.disconnect(id));
        this._signals = [];
        this._timers.forEach(id => GLib.source_remove(id));
        this._timers.clear();
        this._stop();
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

    _stop() {
        this._process?.send_signal(SIGTERM);
        this._process = this._client = null;
        this._windows = [];
    }

    _start() {
        this._stop();
        this._count = Main.layoutManager.monitors.length;
        if (!this._count)
            return;
        const argv = [`${DATA}/glas-hintergrund`, `${DATA}/video.h264`, read('fps'), `${this._count}`];
        const percent = parseFloat(read('lautstaerke')) || 0;   // wie der Regler in GNOME, deshalb hoch drei
        if (percent > 0 && GLib.file_test(`${DATA}/ton.pcm`, GLib.FileTest.EXISTS))
            argv.push(`${DATA}/ton.pcm`, `${Math.min(1, percent / 100) ** 3}`);
        try {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            this._client = Meta.WaylandClient.new_subprocess(global.context, launcher, argv);
            launcher.close();   // sonst bleibt die Verbindung offen und alte Fenster verschwinden erst beim Aufraeumen
        } catch (e) {
            logError(e, 'Glas-Hintergrund');
            return;
        }
        const process = this._process = this._client.get_subprocess();
        this._mode = SIGUSR2;
        const started = GLib.get_monotonic_time();
        process.wait_async(null, () => {
            if (this._process !== process)
                return;
            this._process = this._client = null;
            this._windows = [];
            this._crashes = GLib.get_monotonic_time() - started > 60e6 ? 0 : this._crashes + 1;
            if (this._crashes < 5)
                this._later('restart', 1000 * this._crashes + 200, () => this._start());
            else
                console.error('Glas-Hintergrund: Player beendet sich immer wieder, gebe auf');
        });
        this._later('check', 1500, () => this._check());
    }

    _adopt(w) {
        if (!this._client?.owns_window(w))
            return;
        this._windows.push(w);
        w.set_type(Meta.WindowType.DESKTOP);
        w.hide_from_window_list();
        w.stick();
        const id = w.connect('shown', () => {
            w.disconnect(id);
            this._place();
        });
    }

    _place() {
        this._windows.forEach((w, i) => {
            const m = Main.layoutManager.monitors[i];
            if (m)
                w.move_resize_frame(false, m.x, m.y, m.width, m.height);
        });
        this._publish(this._windows.flatMap((w, i) => {
            const m = Main.layoutManager.monitors[i], actor = w.get_compositor_private();
            return m && actor ? [{actor, x: m.x, y: m.y, width: m.width, height: m.height}] : [];
        }));
    }

    check() {
        if (!this._timers.has('check'))
            this._later('check', 60, () => this._check());
    }

    // Laeuft, solange der Hintergrund selbst oder eine Glasflaeche zu sehen ist. Pause nur, wenn auf jedem Monitor
    // allein ein Vollbild (Spiel, Film) zu sehen ist.
    _check() {
        if (!this._process)
            return;
        const free = Main.layoutManager.monitors.some(m => !m.inFullscreen) && !Main.overview.visible;
        const mode = free ? SIGUSR2 : this._inUse() ? SIGHUP : SIGUSR1;
        if (mode === this._mode)
            return;
        this._mode = mode;
        this._process.send_signal(mode);
    }
}
