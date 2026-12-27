// Dynamic Island: Pille neben der Uhr mit Cover, Titel und Musikbalken. Beim Hovern klappt eine Karte mit Steuerung
// und Lautstaerke auf. Die Karte ist kein Menue, damit sie der App darunter nicht den Fokus nimmt.
// Die Balken kommen von cava; der Prozess laeuft nur, solange Musik spielt und die Pille zu sehen ist.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

const BARS = 5, BANDS = 40, FPS = 25, WIDTH = 380;
const OPEN_DELAY = 180, CLOSE_DELAY = 280, PAUSE_HIDE = 300;   // ms, ms, Sekunden
const CACHE = `${GLib.get_user_runtime_dir()}/glas-insel`;
const MAX_COVER = 8 * 1024 * 1024, SIZE = 256, KEEP = 12, RETRY = [400, 1500, 4000, 10000, 30000];   // Byte, Pixel, Bilder, ms

const time = us => {
    const s = Math.max(0, Math.floor(us / 1e6)), m = Math.floor(s / 60);
    return `${m >= 60 ? `${Math.floor(m / 60)}:${`${m % 60}`.padStart(2, '0')}` : m}:${`${s % 60}`.padStart(2, '0')}`;
};
const button = (icon, size, callback) => {
    const b = new St.Button({style_class: 'glas-insel-knopf', can_focus: false, child: new St.Icon({icon_name: icon, icon_size: size})});
    b.connect('clicked', callback);
    return b;
};

export class Insel {
    // glass(actor) legt Glas hinter die Karte
    constructor(glass) {
        this._glass = glass;
    }

    enable() {
        this._ids = [];
        this._timers = new Map();
        this._players = new Map();
        this._last = new Map();      // wann ein Player zuletzt spielte
        this._cover = this._coverUrl = this._coverTitle = '';
        this._covers = new Map();    // Adresse: {path, tint}, die letzten Bilder
        GLib.mkdir_with_parents(CACHE, 0o700);
        try {   // Reste vom letzten Mal
            const dir = GLib.Dir.open(CACHE, 0);
            for (let n; (n = dir.read_name());)
                n !== 'cava.conf' && GLib.unlink(`${CACHE}/${n}`);
            dir.close();
        } catch {}

        const pill = this._pill = new PanelMenu.Button(0.5, 'Island', true);
        pill.add_style_class_name('glas-insel');
        const row = this._row = new St.BoxLayout({style_class: 'glas-insel-pille', y_align: Clutter.ActorAlign.CENTER});
        this._thumb = new St.Bin({style_class: 'glas-insel-bild', y_align: Clutter.ActorAlign.CENTER, child: new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 12})});
        this._title = new St.Label({style_class: 'glas-insel-titel', y_align: Clutter.ActorAlign.CENTER});
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._bars = new St.BoxLayout({style_class: 'glas-insel-balken', y_align: Clutter.ActorAlign.CENTER});
        for (let i = 0; i < BARS; i++) {
            const bar = new St.Widget({style_class: 'glas-insel-strich', y_align: Clutter.ActorAlign.CENTER, scale_y: 0.2});
            bar.set_pivot_point(0.5, 0.5);
            this._bars.add_child(bar);
        }
        [this._thumb, this._title, this._bars].forEach(a => row.add_child(a));
        pill.add_child(row);
        Main.panel.addToStatusArea('glas-insel', pill, 1, 'center');
        pill.hide();
        this._on(pill, 'notify::hover', () => this._hover());
        this._on(pill, 'button-press-event', (_a, e) => {
            if (e.get_button() === Clutter.BUTTON_MIDDLE)
                this._player?.playPause();
            else
                this._player?.raise();
            return Clutter.EVENT_STOP;
        });
        this._on(pill, 'scroll-event', (_a, e) => {
            const step = {[Clutter.ScrollDirection.UP]: 0.04, [Clutter.ScrollDirection.DOWN]: -0.04}[e.get_scroll_direction()];
            if (step)
                this._setVolume(this._volume() + step);
            return Clutter.EVENT_STOP;
        });

        this._mixer = getMixerControl();
        this._source = new Mpris.MprisSource();
        this._on(this._source, 'player-added', (_s, p) => this._add(p));
        this._on(this._source, 'player-removed', (_s, p) => this._remove(p));
        this._source.players.forEach(p => this._add(p));
        this._on(global.display, 'in-fullscreen-changed', () => {
            this._close();
            this._spectrum();
        });
        // auch in der Uebersicht offen, solange die Maus darauf steht; ueber einem Vollbild danach nicht
        this._on(Main.overview, 'showing', () => this._hover());
        this._on(Main.overview, 'hidden', () => Main.layoutManager.primaryMonitor?.inFullscreen ? this._close() : this._hover());
        this._update();
    }

    disable() {
        this._off = true;
        this._timers.forEach(id => GLib.source_remove(id));
        this._timers.clear();
        this._stopSpectrum();
        this._ids.forEach(([object, id]) => object.disconnect(id));
        this._players.forEach((id, p) => p.disconnect(id));
        this._players.clear();
        this._card?.destroy();
        this._card = null;
        this._pill.destroy();
        this._cancel?.cancel();
        this._session?.abort();
    }

    _on(object, signal, callback) {
        this._ids.push([object, object.connect(signal, callback)]);
    }

    _later(name, ms, callback) {
        this._clear(name);
        this._timers.set(name, GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(name);
            callback();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _clear(name) {
        if (this._timers.has(name))
            GLib.source_remove(this._timers.get(name));
        this._timers.delete(name);
    }

    // ---------------------------------------------------------------- Quellen
    _add(player) {
        if (this._off || this._players.has(player) || player._busName?.endsWith('.playerctld'))   // spiegelt nur andere Player
            return;
        this._players.set(player, player.connect('changed', () => this._soon()));
        this._soon();
    }

    _remove(player) {
        if (this._players.has(player))
            player.disconnect(this._players.get(player));
        this._players.delete(player);
        this._last.delete(player);
        this._soon();
    }

    _soon() {
        if (!this._off)
            this._later('update', 40, () => this._update());
    }

    _update() {
        const now = GLib.get_monotonic_time() / 1e6;
        for (const p of this._players.keys()) {
            if (p.status === 'Playing' || !this._last.has(p))
                this._last.set(p, now);
        }
        const rest = p => p.status === 'Playing' ? 0 : now - this._last.get(p);
        const list = [...this._players.keys()].filter(p => p.status !== 'Stopped' && p.trackTitle && rest(p) < PAUSE_HIDE).sort((a, b) => rest(a) - rest(b));
        this._player = list[0] ?? null;
        if (this._player && this._player.status !== 'Playing')
            this._later('pause', 1000 * Math.ceil(PAUSE_HIDE - rest(this._player) + 1), () => this._update());
        else
            this._clear('pause');

        const music = this._pill.visible = Boolean(this._player);
        const text = this._player?.trackTitle ?? '';
        if (this._title.text !== text)
            this._title.text = text;
        this._row.set({opacity: music && this._player.status !== 'Playing' ? 170 : 255});
        if (music)
            this._loadCover(this._player.trackCoverUrl ?? '', this._player.trackTitle);
        this._spectrum();
        if (this._card?.visible) {
            if (this._pill.visible)
                this._fill();
            else
                this._close();
        }
    }

    // ---------------------------------------------------------------- Cover
    // Laedt, prueft und verkleinert das Bild. Klappt es nicht, wird es ein paar Mal neu versucht statt aufgegeben.
    _loadCover(url, title) {
        const key = `${url}\n${title}`;
        if (key === this._cover)
            return;
        // Manche Player melden erst den neuen Titel und kurz danach das neue Bild: ein leeres Bild noch nicht glauben
        if (!url && this._coverUrl && title === this._coverTitle)
            return;
        this._cover = key;
        this._coverTitle = title;
        this._cancel?.cancel();
        this._clear('cover');
        if (url === this._coverUrl && this.coverPath)
            return;
        this._coverUrl = url;
        const known = this._covers.get(url);
        if (known) {
            this._setCover(known);
            return;
        }
        // altes Bild noch kurz stehen lassen, damit nichts blinkt, dann neutrales Notenzeichen
        this._later('old', url ? 500 : 60, () => this._setCover(null));
        if (/^(file|https?|data):/.test(url))
            this._fetch(url, 0);
    }

    async _fetch(url, attempt) {
        const cancel = this._cancel = new Gio.Cancellable();
        const slow = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
            cancel.cancel();
            return GLib.SOURCE_CONTINUE;
        });
        try {
            const cover = this._store(await this._bytes(url, cancel));
            if (this._off)
                return;
            this._covers.set(url, cover);
            for (const [old, {path}] of this._covers) {
                if (this._covers.size <= KEEP)
                    break;
                if (old !== this._coverUrl) {
                    this._covers.delete(old);
                    GLib.unlink(path);
                }
            }
            if (url === this._coverUrl)
                this._setCover(cover);
        } catch (e) {
            if (this._off || url !== this._coverUrl)
                return;
            if (attempt < RETRY.length)
                this._later('cover', RETRY[attempt], () => this._fetch(url, attempt + 1));
            else
                console.warn(`Glas-Cover: ${url.slice(0, 120)}: ${e.message}`);
        } finally {
            GLib.source_remove(slow);
        }
    }

    _bytes(url, cancel) {
        if (url.startsWith('data:')) {
            const at = url.indexOf(','), body = url.slice(at + 1);
            return Promise.resolve(new GLib.Bytes(/;base64$/i.test(url.slice(0, at)) ? GLib.base64_decode(body) : GLib.uri_unescape_bytes(body, null).toArray()));
        }
        return new Promise((resolve, reject) => {
            if (url.startsWith('file:')) {
                Gio.File.new_for_uri(url).load_bytes_async(cancel, (f, r) => {
                    try {
                        resolve(f.load_bytes_finish(r)[0]);
                    } catch (e) {
                        reject(e);
                    }
                });
                return;
            }
            this._session ??= new Soup.Session({timeout: 8});
            const message = Soup.Message.new('GET', url);
            if (!message)
                throw new Error('ungueltige Adresse');
            this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancel, (session, r) => {
                try {
                    const bytes = session.send_and_read_finish(r);
                    if (message.status_code !== 200)
                        throw new Error(`HTTP ${message.status_code}`);
                    resolve(bytes);
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    // Bild pruefen, verkleinern und unter neuem Namen ablegen. Kaputte oder halbe Bilder fallen hier auf
    _store(bytes) {
        const size = bytes.get_size();
        if (!size || size > MAX_COVER)
            throw new Error('Bild leer oder zu gross');
        let pic = GdkPixbuf.Pixbuf.new_from_stream(Gio.MemoryInputStream.new_from_bytes(bytes), null);
        const k = SIZE / Math.min(pic.width, pic.height);
        if (k < 1)
            pic = pic.scale_simple(Math.round(pic.width * k), Math.round(pic.height * k), GdkPixbuf.InterpType.BILINEAR);
        const path = `${CACHE}/${GLib.get_monotonic_time()}.png`;
        pic.savev(path, 'png', ['compression'], ['1']);
        return {path, tint: this._tint(pic.scale_simple(24, 24, GdkPixbuf.InterpType.BILINEAR))};
    }

    // cover: {path, tint} oder null
    _setCover(cover) {
        this._clear('old');
        this.coverPath = cover?.path ?? null;   // auch fuer das Cover-Widget
        const image = cover ? `background-image: url("file://${cover.path}"); background-size: cover;` : '';
        for (const actor of [this._thumb, this._big]) {
            if (!actor)
                continue;
            actor.style = image;
            actor.child.visible = !cover;
        }
        this._bars.get_children().forEach(bar => (bar.style = `background-color: ${cover?.tint ?? '#ffffff'};`));
    }

    // kraeftigste Farbe des Covers, aufgehellt, damit sie auf dem dunklen Glas gut zu sehen ist
    _tint(pixbuf) {
        const data = pixbuf.get_pixels(), n = pixbuf.n_channels, row = pixbuf.rowstride;
        let sum = [0, 0, 0], weight = 0.001;
        for (let y = 0; y < pixbuf.height; y++) {
            for (let x = 0; x < pixbuf.width; x++) {
                const i = y * row + x * n, c = [data[i], data[i + 1], data[i + 2]];
                const max = Math.max(...c), w = ((max - Math.min(...c)) / 255) ** 2 * (max / 255);
                sum = sum.map((s, k) => s + c[k] * w);
                weight += w;
            }
        }
        if (weight < 3)
            return '#ffffff';   // graues Cover
        const c = sum.map(s => s / weight), max = Math.max(...c);
        const out = c.map(v => Math.round(Math.min(255, v / max * 255 * 0.78 + 255 * 0.22)));
        return `#${out.map(v => v.toString(16).padStart(2, '0')).join('')}`;
    }

    // ---------------------------------------------------------------- Balken
    _spectrum() {
        const wanted = !this._off && this._player?.status === 'Playing' && !Main.layoutManager.primaryMonitor?.inFullscreen;
        if (wanted === Boolean(this._cava))
            return;
        if (wanted)
            this._startSpectrum().catch(() => this._stopSpectrum());
        else
            this._stopSpectrum();
    }

    async _startSpectrum() {
        if (this._cavaBroken || !GLib.find_program_in_path('cava'))
            return;
        const config = `${CACHE}/cava.conf`;
        GLib.file_set_contents(config, `[general]\nbars=${BANDS}\nframerate=${FPS}\nautosens=1\n[input]\nmethod=pulse\nsource=auto\n` +
            '[output]\nmethod=raw\nchannels=mono\nraw_target=/dev/stdout\ndata_format=ascii\nascii_max_range=100\nbar_delimiter=59\n[smoothing]\nnoise_reduction=60\n');
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE});
        // cava hoert nur mit, was aus den Lautsprechern kommt. Mit dieser Kennung zeigt GNOME dafuer kein Mikrofon-Symbol an.
        launcher.setenv('PULSE_PROP', 'application.id=org.gnome.VolumeControl application.name=Glas', true);
        const cava = this._cava = launcher.spawnv(['cava', '-p', config]);
        const cancel = this._cavaCancel = new Gio.Cancellable();
        const stream = new Gio.DataInputStream({base_stream: cava.get_stdout_pipe()});
        this._drawn = 0;
        this._frame ??= global.stage.connect('before-update', () => this._draw());
        const next = () => new Promise((resolve, reject) => stream.read_line_async(GLib.PRIORITY_DEFAULT_IDLE, cancel, (s, r) => {
            try {
                resolve(s.read_line_finish_utf8(r)[0]);
            } catch (e) {
                reject(e);
            }
        }));
        let count = 0;
        for (let text; (text = await next()) !== null;) {
            if (this._cava !== cava)
                return;
            count++;
            this._levels = text;
            if (GLib.get_monotonic_time() - this._drawn > 100000)   // gerade zeichnet niemand sonst
                this._draw();
        }
        if (this._cava === cava) {
            this._cavaBroken = count < FPS;   // stirbt sofort: nicht endlos neu starten
            this._stopSpectrum();
        }
    }

    // Laeuft mit den Bildern mit, die fuer das Video ohnehin gezeichnet werden. Eigene Bilder dazwischen waeren teuer.
    _draw() {
        if (!this._levels)
            return;
        const values = this._levels.split(';').slice(0, BANDS).map(v => Number(v) || 0), group = BANDS / BARS;
        this.onLevels?.(values, this._player);
        this._levels = null;
        this._drawn = GLib.get_monotonic_time();
        this._bars.get_children().forEach((bar, i) => {
            const v = 0.18 + 0.82 * Math.max(...values.slice(i * group, (i + 1) * group)) / 100;
            if (Math.abs(bar.scale_y - v) > 0.03)
                bar.scale_y = v;
        });
    }

    _stopSpectrum() {
        if (this._frame)
            global.stage.disconnect(this._frame);
        this._frame = this._levels = null;
        const cava = this._cava;
        this._cava = null;
        this._cavaCancel?.cancel();
        cava?.force_exit();
        this.onLevels?.(null);
        if (!this._off)
            this._bars.get_children().forEach(bar => (bar.scale_y = 0.2));
    }

    // ---------------------------------------------------------------- Lautstaerke
    _volume() {
        const sink = this._mixer.get_default_sink();
        const v = sink && !sink.is_muted ? sink.volume / this._mixer.get_vol_max_norm() : 0;
        return Number.isFinite(v) ? v : 0;
    }

    _setVolume(value) {
        const sink = this._mixer.get_default_sink();
        if (!sink || !Number.isFinite(value))
            return;
        const v = Math.min(1, Math.max(0, value));
        sink.volume = v * this._mixer.get_vol_max_norm();
        sink.push_volume();
        if (sink.is_muted !== (v === 0))
            sink.change_is_muted(v === 0);
        if (this._slider && !this._sliding)
            this._show(this._slider, v);
    }

    // Wert setzen, ohne dass der Regler ihn als Eingabe versteht
    _show(slider, value) {
        this._quietly = true;
        slider.value = Number.isFinite(value) ? value : 0;
        this._quietly = false;
    }

    // ---------------------------------------------------------------- Karte
    _hover() {
        const over = this._pill.hover || this._card?.hover || this._sliding;
        if (over) {
            this._clear('close');
            if (!this._card?.visible || this._closing)
                this._timers.has('open') || this._later('open', OPEN_DELAY, () => this._open());
        } else {
            this._clear('open');
            this._later('close', CLOSE_DELAY, () => this._close());
        }
    }

    _build() {
        const card = this._card = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'glas-insel-karte', reactive: true, track_hover: true,
            visible: false, width: WIDTH});
        card.set_pivot_point(0.5, 0);
        card.connect('notify::hover', () => this._hover());

        const music = this._music = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'glas-insel-musik'});
        const head = new St.BoxLayout({style_class: 'glas-insel-kopf'});
        this._big = new St.Bin({style_class: 'glas-insel-cover', style: this._thumb.style, child: new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 36, visible: !this.coverPath})});
        const texts = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._name = new St.Label({style_class: 'glas-insel-name'});
        this._artist = new St.Label({style_class: 'glas-insel-leise'});
        this._app = new St.Label({style_class: 'glas-insel-leise'});
        for (const l of [this._name, this._artist, this._app]) {
            l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            texts.add_child(l);
        }
        head.add_child(this._big);
        head.add_child(texts);

        const slider = callback => {
            const s = new Slider(0);
            s.x_expand = true;
            s.y_align = Clutter.ActorAlign.CENTER;
            s.connect('drag-begin', () => (this._sliding = s));
            s.connect('drag-end', () => {
                this._sliding = null;
                callback(s.value, true);
                this._hover();
            });
            s.connect('notify::value', () => this._quietly || callback(s.value, !this._sliding));
            return s;
        };
        const line = this._line = new St.BoxLayout({style_class: 'glas-insel-zeile'});
        this._at = new St.Label({style_class: 'glas-insel-zeit', y_align: Clutter.ActorAlign.CENTER});
        this._end = new St.Label({style_class: 'glas-insel-zeit', y_align: Clutter.ActorAlign.CENTER});
        this._progress = slider((v, done) => done && this._seek(v));
        [this._at, this._progress, this._end].forEach(a => line.add_child(a));

        const keys = new St.BoxLayout({style_class: 'glas-insel-knoepfe', x_align: Clutter.ActorAlign.CENTER});
        this._prev = button('media-skip-backward-symbolic', 20, () => this._player?.previous());
        this._play = button('media-playback-start-symbolic', 28, () => this._player?.playPause());
        this._next = button('media-skip-forward-symbolic', 20, () => this._player?.next());
        [this._prev, this._play, this._next].forEach(a => keys.add_child(a));

        const volume = new St.BoxLayout({style_class: 'glas-insel-zeile'});
        this._slider = slider(v => this._setVolume(v));
        volume.add_child(new St.Icon({icon_name: 'audio-volume-low-symbolic', icon_size: 16, y_align: Clutter.ActorAlign.CENTER}));
        volume.add_child(this._slider);
        volume.add_child(new St.Icon({icon_name: 'audio-volume-high-symbolic', icon_size: 16, y_align: Clutter.ActorAlign.CENTER}));
        [head, line, keys, volume].forEach(a => music.add_child(a));

        card.add_child(music);
        Main.layoutManager.addTopChrome(card);
        card.hide();
        this._glass(card);
    }

    _open() {
        if (this._off || !this._pill.visible)
            return;
        if (!this._card)
            this._build();
        const card = this._card;
        this._closing = false;
        this._fill();
        const m = Main.layoutManager.primaryMonitor;
        const [x] = this._pill.get_transformed_position();
        const left = Math.round(x + this._pill.width / 2 - WIDTH / 2);
        card.set_position(Math.max(m.x + 8, Math.min(m.x + m.width - WIDTH - 8, left)), this._top());
        card.remove_all_transitions();
        if (!card.visible)
            card.set({scale_x: 0.5, scale_y: 0.25, opacity: 0});
        card.show();
        // ohne Ueberschwingen: Deckkraft ueber 255 springt auf 0 und die Karte verschwindet kurz
        card.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: 280, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
        this._tick();
    }

    // unter der Leiste, bei einer gerade eingeblendeten Benachrichtigung unter dieser
    _top() {
        const top = Main.panel.get_transformed_position()[1] + Main.panel.height + 6;
        const banner = Main.messageTray._banner;
        if (!banner?.mapped)
            return Math.round(top);
        return Math.round(Math.max(top, banner.get_transformed_position()[1] + banner.height + 8));
    }

    _close() {
        this._clear('open');
        this._clear('close');
        const card = this._card;
        if (!card?.visible || this._closing)
            return;
        this._closing = true;
        this._clear('tick');
        card.ease({scale_x: 0.5, scale_y: 0.25, opacity: 0, duration: 170, mode: Clutter.AnimationMode.EASE_IN_CUBIC, onComplete: () => {
            this._closing = false;
            card.hide();
        }});
    }

    _fill() {
        const p = this._player;
        this._music.visible = Boolean(p);
        if (p) {
            const set = (l, text) => l.text === text || (l.text = text);
            set(this._name, p.trackTitle);
            set(this._artist, (p.trackArtists ?? []).join(', '));
            set(this._app, p.source?.title ?? '');
            this._artist.visible = this._artist.text !== '';
            this._play.child.icon_name = p.status === 'Playing' ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            this._prev.reactive = Boolean(p.canGoPrevious);
            this._next.reactive = Boolean(p.canGoNext);
            this._prev.opacity = this._prev.reactive ? 255 : 90;
            this._next.opacity = this._next.reactive ? 255 : 90;
            if (!this._sliding)
                this._show(this._slider, this._volume());
        }
    }

    // Position wird nur abgefragt, solange die Karte offen ist
    _tick() {
        const p = this._player, card = this._card;
        if (this._off || !card?.visible || this._closing)
            return;
        this._later('tick', 1000, () => this._tick());
        const length = Number(p?._playerProxy?.Metadata?.['mpris:length']?.deepUnpack() ?? 0);
        this._line.visible = length > 0;
        this._length = length;
        if (!p || !length)
            return;
        Gio.DBus.session.call(p._busName, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']), null, Gio.DBusCallFlags.NONE, 800, null, (c, r) => {
                try {
                    const position = Number(c.call_finish(r).recursiveUnpack()[0]);
                    if (this._off || this._player !== p || this._sliding === this._progress)
                        return;
                    this._at.text = time(position);
                    this._end.text = time(length);
                    this._show(this._progress, Math.min(1, position / length));
                } catch {}
            });
    }

    _seek(value) {
        const p = this._player, id = p?._playerProxy?.Metadata?.['mpris:trackid']?.deepUnpack();
        if (!this._length || !id || !GLib.Variant.is_object_path(`${id}`))
            return;
        Gio.DBus.session.call(p._busName, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', 'SetPosition',
            new GLib.Variant('(ox)', [`${id}`, Math.round(value * this._length)]), null, Gio.DBusCallFlags.NONE, 800, null, (c, r) => {
                try {
                    c.call_finish(r);
                } catch {}
            });
    }
}
