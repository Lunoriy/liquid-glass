// Weitere Widgets fuer das Hintergrundbild. Jeder Eintrag in MORE beschreibt eins:
// build(card, w) baut es auf und liefert die Funktion, die es auffrischt. every: Abstand in Sekunden, src: frischt zusaetzlich bei neuen Messwerten auf,
// size: Platzbedarf fuer die Platzsuche, always: laeuft auch weiter, wenn ein Fenster den Bildschirm fuellt. Nur eingeschaltete Widgets kosten etwas.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

export const HISTORY = 48;
const V = Clutter.Orientation.VERTICAL, MID = {y_align: Clutter.ActorAlign.CENTER}, HOME = GLib.get_home_dir();
const ICE = [0.62, 0.85, 1], ROSE = [1, 0.72, 0.85], GOLD = [1, 0.84, 0.5], MINT = [0.6, 0.95, 0.75], WHITE = [0.93, 0.96, 1];

export const label = (text, style, more = {}) => new St.Label({text, style_class: style, ...more});
export const day = (date, options) => date.toLocaleDateString('en-GB', options);
export const size = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)} MB` : `${Math.round(n / 1e3)} KB`;
export const read = path => {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
    } catch {
        return '';
    }
};
const two = n => `${Math.floor(n)}`.padStart(2, '0');
const clock = s => `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(s / 60 % 60)}:${two(s % 60)}`;
const span = s => s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor(s / 3600) % 24} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min` : `${Math.floor(s / 60)} min`;
const set = (l, text) => l.text === text || (l.text = text);

// Fuellstand als Linie
export function tube(width, percent, state = '') {
    const track = new St.Widget({style_class: 'glas-szene-spur', width});
    track.add_child(new St.Widget({style_class: `glas-szene-strich${state}`, width: Math.round(width * Math.max(0, Math.min(100, percent)) / 100)}));
    return track;
}
const level = p => p >= 90 ? ' voll' : p >= 75 ? ' mittel' : '';

export function draw(width, height, paint) {
    const area = new St.DrawingArea({width, height});
    area.connect('repaint', () => {
        const cr = area.get_context();
        try {
            paint(cr, ...area.get_surface_size());
        } catch (e) {
            logError(e, 'Glas-Widget');
        }
        cr.$dispose();
    });
    return area;
}

// Verlaufslinie mit Lichtschein, lists() liefert [Werte, Farbe, Mindesthoehe, Untergrenze, alles auf volle Breite]
export function graph(width, height, lists) {
    return draw(width, height, (cr, w, h) => {
        for (const [values, rgb, top, low = 0, full] of lists()) {
            if (values.length < 2)
                continue;
            const max = Math.max(top, ...values), n = full ? values.length : HISTORY;
            const at = i => [w - (values.length - 1 - i) * w / (n - 1), h - 3 - (h - 8) * (values[i] - low) / (max - low || 1)];
            const line = () => values.forEach((_v, i) => {
                const [x, y] = at(i), [px, py] = at(Math.max(0, i - 1)), mid = (px + x) / 2;
                i ? cr.curveTo(mid, py, mid, y, x, y) : cr.moveTo(x, y);
            });
            line();
            cr.lineTo(w, h);
            cr.lineTo(at(0)[0], h);
            cr.closePath();
            const fill = new Cairo.LinearGradient(0, 0, 0, h);
            fill.addColorStopRGBA(0, ...rgb, 0.42);
            fill.addColorStopRGBA(1, ...rgb, 0);
            cr.setSource(fill);
            cr.fill();
            for (const [thick, alpha] of [[5, 0.18], [1.8, 0.95]]) {
                line();
                cr.setLineWidth(thick);
                cr.setSourceRGBA(...rgb, alpha);
                cr.stroke();
            }
        }
    });
}

function ring(cr, c, r, p, rgb, thick = 7) {
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineWidth(thick);
    cr.setSourceRGBA(1, 1, 1, 0.16);
    cr.arc(c, c, r, 0, 2 * Math.PI);
    cr.stroke();
    if (p <= 0)
        return;
    for (const [t, a] of [[thick + 5, 0.16], [thick, 0.95]]) {
        cr.setLineWidth(t);
        cr.setSourceRGBA(...rgb, a);
        cr.arc(c, c, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(p, 100) / 100);
        cr.stroke();
    }
}

// ---- Bausteine
const title = (card, text) => {
    const l = label(text, 'glas-szene-titel');
    card.add_child(l);
    return l;
};
// Ring mit Wert in der Mitte und Zeile daneben. value() liefert [Prozent, Haupttext, Nebentext]
const gauge = (name, value, rgb) => card => {
    card.orientation = Clutter.Orientation.HORIZONTAL;
    let now = [0, '–', ''];
    const area = draw(76, 76, (cr, w) => ring(cr, w / 2, w / 2 - 8, now[0], now[0] >= 90 ? [1, 0.6, 0.55] : rgb));
    const box = new St.BoxLayout({orientation: V, ...MID}), big = label('', 'glas-szene-wertgross'), sub = label('', 'glas-szene-klein');
    box.add_child(label(name, 'glas-szene-titel'));
    box.add_child(big);
    box.add_child(sub);
    card.add_child(area);
    card.add_child(box);
    return () => {
        now = value() ?? now;
        set(big, now[1]);
        set(sub, now[2]);
        area.queue_repaint();
    };
};
// Ueberschrift, grosser Wert, Verlauf. value() liefert [Haupttext, Nebentext]
const trend = (name, value, lists) => (card, w) => {
    const head = new St.BoxLayout({width: 250}), big = label('', 'glas-szene-klein hell');
    const t = label(name, 'glas-szene-titel', {x_expand: true});
    head.add_child(t);
    head.add_child(big);
    const area = graph(250, 60, () => lists(w));
    card.add_child(head);
    card.add_child(area);
    return () => {
        set(big, value(w) ?? '–');
        area.queue_repaint();
    };
};
// Liste: rows(w) liefert (auch spaeter) [[links, rechts, Prozent?, beim Klick]]
const list = (name, rows, empty, width = 240) => (card, w) => {
    title(card, name);
    const body = new St.BoxLayout({orientation: V, style_class: 'glas-szene-liste'});
    card.add_child(body);
    let dead = false, busy = false;
    card.connect('destroy', () => (dead = true));
    let shown;
    return async () => {
        if (busy)
            return;
        busy = true;
        let got = [];
        try {
            got = await rows(w);
        } catch {}
        busy = false;
        if (dead)
            return;
        const key = JSON.stringify(got);   // unveraendert: nicht neu aufbauen
        if (key === shown)
            return;
        shown = key;
        body.destroy_all_children();
        card._rows = [];
        for (const [left, right, percent, act] of got) {
            const row = new St.BoxLayout({orientation: V, style_class: 'glas-szene-eintrag'}), head = new St.BoxLayout({width}), l = label(left, 'glas-szene-klein hell', {x_expand: true});
            l.clutter_text.ellipsize = 3;
            head.add_child(l);
            head.add_child(label(right ?? '', 'glas-szene-klein'));
            row.add_child(head);
            if (percent !== undefined && percent !== null)
                row.add_child(tube(width, percent));
            body.add_child(row);
            card._rows.push([row, act]);
        }
        if (!got.length)
            body.add_child(label(empty, 'glas-szene-klein'));
    };
};
const clickRow = (_w, hit, card) => card._rows?.find(([row]) => hit(row))?.[1]?.();
const open = uri => Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
const stateFile = `${GLib.get_user_data_dir()}/glas-widgets-tag.json`;   // Bildschirmzeit und Wasser von heute, bleibt auf diesem Rechner
const today = w => {
    const key = new Date().toDateString();
    if (!w._today) {
        try {
            w._today = JSON.parse(read(stateFile));
        } catch {}
    }
    if (w._today?.key !== key)
        w._today = {key, wasser: 0, apps: {}};
    return w._today;
};
const keep = w => Gio.File.new_for_path(stateFile).replace_contents_async(new TextEncoder().encode(JSON.stringify(today(w))), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION | Gio.FileCreateFlags.PRIVATE, null, (f, r) => {
    try {
        f.replace_contents_finish(r);
    } catch {}
});
const hist = (w, id) => w._hist[id] ?? [];
const weather = w => w._forecast;
// Stuendliche Werte ab jetzt
const hours = (w, key, n) => {
    const f = weather(w);
    if (!f?.hourly)
        return [];
    const i = Math.max(0, f.hourly.time.findIndex(t => t.slice(0, 13) === f.current.time.slice(0, 13)));
    return f.hourly[key].slice(i, i + n).map((v, k) => [f.hourly.time[i + k].slice(11, 13), v ?? 0]);
};
const QUOTES = ['Small steps still move you forward.', 'Done is better than perfect.', 'Make it work, then make it beautiful.', 'Rest is part of the work.', 'One thing at a time.', 'Curiosity beats talent on most days.', 'Slow is smooth, smooth is fast.',
    'Ship it, learn, repeat.', 'Quiet nights build loud dreams.', 'The city never sleeps, but you should.', 'Every expert was once confused.', 'Start before you feel ready.', 'Snow falls one flake at a time.', 'Leave it better than you found it.'];

const G = {S: 'System', T: 'Time', W: 'Weather', D: 'Desktop'};
export const GROUPS = Object.values(G);
export const MORE = {
    // ------------------------------------------------ System
    cpu: {name: 'CPU history', group: G.S, src: 'live', size: [250, 86], build: trend('CPU', w => `${w._now.cpu ?? '–'} %`, w => [[hist(w, 'cpu'), ICE, 40]])},
    kerne: {name: 'CPU cores', group: G.S, every: 2, size: [250, 86], build(card) {
        title(card, 'Cores');
        let last = null, load = [];
        const area = draw(250, 60, (cr, w, h) => load.forEach((p, i) => {
            const step = w / load.length, tall = 4 + (h - 4) * p;
            cr.setSourceRGBA(1, 1, 1, 0.13);
            cr.rectangle(i * step + 1, 0, step - 2.5, h);
            cr.fill();
            cr.setSourceRGBA(...(p > 0.85 ? ROSE : ICE), 0.92);
            cr.rectangle(i * step + 1, h - tall, step - 2.5, tall);
            cr.fill();
        }));
        card.add_child(area);
        return () => {
            const now = read('/proc/stat').split('\n').filter(l => /^cpu\d/.test(l)).map(l => {
                const v = l.split(' ').slice(1, 9).map(Number);
                return [v[3] + v[4], v.reduce((a, b) => a + b, 0)];
            });
            load = now.map(([idle, all], i) => last?.[i] && all > last[i][1] ? 1 - (idle - last[i][0]) / (all - last[i][1]) : 0);
            last = now;
            area.queue_repaint();
        };
    }},
    ram: {name: 'Memory', group: G.S, src: 'live', size: [190, 76], build: (card, w) => gauge('Memory', () => w._now.ramTotal && [100 * w._now.ram / w._now.ramTotal, `${Math.round(100 * w._now.ram / w._now.ramTotal)} %`, `${(w._now.ram / 2 ** 30).toFixed(1)} of ${Math.round(w._now.ramTotal / 2 ** 30)} GB`], ICE)(card)},
    gpu: {name: 'Graphics card', group: G.S, src: 'live', size: [190, 76], build: (card, w) => gauge('GPU', () => w._now.gpu !== undefined && [w._now.gpu, `${w._now.gpu} %`, `${w._now.gpuTemp} °C`] || undefined, MINT)(card)},
    vram: {name: 'Video memory', group: G.S, src: 'live', size: [190, 76], build: (card, w) => gauge('VRAM', () => w._now.vramTotal && [100 * w._now.vramUsed / w._now.vramTotal, `${Math.round(100 * w._now.vramUsed / w._now.vramTotal)} %`, `${(w._now.vramUsed / 1024).toFixed(1)} of ${Math.round(w._now.vramTotal / 1024)} GB`], ROSE)(card)},
    temperatur: {name: 'Temperatures', group: G.S, every: 6, size: [180, 130], build: list('Temperatures', w => {
        const rows = [['CPU', w._now.temp], ['GPU', w._now.gpuTemp]];
        for (let i = 0, ssd = 1; i < 20; i++) {
            if (read(`/sys/class/hwmon/hwmon${i}/name`).trim() === 'nvme')
                rows.push([`SSD ${ssd++}`, Math.round(Number(read(`/sys/class/hwmon/hwmon${i}/temp1_input`)) / 1000)]);
        }
        return rows.filter(([, t]) => t > 0).map(([n, t]) => [n, `${t} °C`, t]);
    }, 'No sensors found', 180)},
    laufzeit: {name: 'Uptime', group: G.S, every: 60, size: [160, 60], build(card) {
        title(card, 'Up for');
        const big = label('', 'glas-szene-wertgross');
        card.add_child(big);
        return () => set(big, span(Number(read('/proc/uptime').split(' ')[0])));
    }},
    prozesse: {at: [1832, 500], name: 'Top apps by CPU', group: G.S, every: 10, size: [240, 150], build: list('Busiest apps', async w => {
        const out = (await w._run(['top', '-b', '-n', '2', '-d', '1.5', '-w', '200'])).split(/^top - /m).at(-1), sum = new Map();
        for (const l of out.split('\n')) {
            const f = l.trim().split(/\s+/);
            if (/^\d+$/.test(f[0]) && f.length >= 12 && f[11] !== 'top')
                sum.set(f[11], (sum.get(f[11]) ?? 0) + Number(f[8].replace(',', '.')));
        }
        return [...sum].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, p]) => [n, `${p.toFixed(p < 10 ? 1 : 0)} %`]);
    }, 'Measuring…')},
    speicherfresser: {name: 'Top apps by memory', group: G.S, every: 20, size: [240, 150], build: list('Memory hogs', async w => {
        const sum = new Map();
        for (const l of (await w._run(['ps', '-eo', 'rss=,comm='])).split('\n')) {
            const [, kb, name] = /^\s*(\d+)\s+(.+)$/.exec(l) ?? [];
            if (name)
                sum.set(name, (sum.get(name) ?? 0) + Number(kb) * 1024);
        }
        const top = [...sum].sort((a, b) => b[1] - a[1]).slice(0, 5);
        return top.map(([n, b]) => [n, size(b)]);
    }, 'Measuring…')},
    platte: {name: 'Disk activity', group: G.S, every: 2, size: [250, 86], build(card, w) {
        let last = null, text = '–';
        const show = trend('Disk', () => text, () => [[hist(w, 'lesen'), ICE, 2e6], [hist(w, 'schreiben'), GOLD, 2e6]])(card, w);
        return () => {
            const now = [0, 0, GLib.get_monotonic_time() / 1e6];
            for (const l of read('/proc/diskstats').split('\n')) {
                const f = l.trim().split(/\s+/);
                if (/^(nvme\d+n\d+|sd[a-z]+)$/.test(f[2])) {
                    now[0] += f[5] * 512;
                    now[1] += f[9] * 512;
                }
            }
            if (last) {
                const [r, s] = [0, 1].map(i => Math.max(0, (now[i] - last[i]) / (now[2] - last[2])));
                w._push('lesen', r);
                w._push('schreiben', s);
                text = `R ${size(r)}/s   W ${size(s)}/s`;
            }
            last = now;
            show();
        };
    }},
    rechner: {name: 'This computer', group: G.S, every: 3600, size: [270, 130], build: list('This computer', () => {
        const os = /^PRETTY_NAME="?([^"\n]+)/m.exec(read('/etc/os-release'))?.[1] ?? 'Linux';
        return [['System', os], ['Kernel', read('/proc/sys/kernel/osrelease').trim()], ['Desktop', `GNOME ${Config.PACKAGE_VERSION}`],
            ['Processor', (/^model name\s*:\s*(.+)$/m.exec(read('/proc/cpuinfo'))?.[1] ?? '').replace(/\(R\)|\(TM\)|CPU|\d+th Gen|Intel|AMD|@.*/g, '').trim()]];
    }, '', 270)},
    updates: {name: 'Updates', group: G.S, every: 3600, size: [170, 76], build(card, w) {
        title(card, 'Updates');
        const big = label('–', 'glas-szene-wertgross'), sub = label('since the last sync', 'glas-szene-klein');
        card.add_child(big);
        card.add_child(sub);
        return async () => {
            const n = (await w._run(['pacman', '-Qu'])).split('\n').filter(Boolean).length;
            if (!w._off && big.get_stage())
                set(big, n ? `${n} waiting` : 'Up to date');
        };
    }},
    ping: {name: 'Internet latency', group: G.S, every: 15, size: [250, 86], build(card, w) {
        let text = '–', busy = false;
        const show = trend('Ping', () => text, () => [[hist(w, 'ping'), MINT, 40]])(card, w);
        return async () => {
            if (busy)
                return;
            busy = true;
            const ms = Number(/time[=<]([\d.]+)/.exec(await w._run(['ping', '-n', '-c', '1', '-W', '2', '1.1.1.1']))?.[1] ?? NaN);
            busy = false;
            if (w._off || !card.get_stage())
                return;
            text = Number.isFinite(ms) ? `${Math.round(ms)} ms` : 'offline';
            w._push('ping', Number.isFinite(ms) ? ms : 0);
            show();
        };
    }},
    // ------------------------------------------------ Zeit
    zeiger: {name: 'Analog clock', group: G.T, every: 1, size: [170, 170], build(card) {
        const area = draw(170, 170, (cr, w) => {
            const c = w / 2, r = c - 6, now = new Date(), s = now.getSeconds(), m = now.getMinutes() + s / 60, h = now.getHours() % 12 + m / 60;
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (let i = 0; i < 60; i++) {
                const a = i * Math.PI / 30, big = i % 5 === 0;
                cr.setSourceRGBA(...WHITE, big ? 0.9 : 0.3);
                cr.setLineWidth(big ? 3 : 1.5);
                cr.moveTo(c + Math.sin(a) * r, c - Math.cos(a) * r);
                cr.lineTo(c + Math.sin(a) * (r - (big ? 11 : 5)), c - Math.cos(a) * (r - (big ? 11 : 5)));
                cr.stroke();
            }
            for (const [a, long, thick, rgb] of [[h * Math.PI / 6, 0.5, 6, WHITE], [m * Math.PI / 30, 0.76, 4, WHITE], [s * Math.PI / 30, 0.84, 1.8, GOLD]]) {
                cr.setSourceRGBA(...rgb, 0.96);
                cr.setLineWidth(thick);
                cr.moveTo(c, c);
                cr.lineTo(c + Math.sin(a) * r * long, c - Math.cos(a) * r * long);
                cr.stroke();
            }
        });
        card.add_child(area);
        return () => area.queue_repaint();
    }},
    binaer: {name: 'Binary clock', group: G.T, every: 1, size: [150, 100], build(card) {
        const area = draw(150, 100, (cr, w, h) => {
            const digits = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
            [...digits].forEach((d, x) => {
                for (let b = 0; b < 4; b++) {
                    const on = Number(d) >> b & 1, cx = 12 + x * (w - 24) / 5, cy = h - 12 - b * (h - 24) / 3;
                    cr.setSourceRGBA(...(on ? ICE : WHITE), on ? 0.95 : 0.14);
                    cr.arc(cx, cy, 7, 0, 2 * Math.PI);
                    cr.fill();
                }
            });
        });
        card.add_child(area);
        return () => area.queue_repaint();
    }},
    weltzeit: {name: 'World clock', group: G.T, every: 20, size: [200, 110], build: list('World', () => [['New York', 'America/New_York'], ['London', 'Europe/London'], ['Tokyo', 'Asia/Tokyo'], ['Shanghai', 'Asia/Shanghai']].map(([n, timeZone]) =>
        [n, new Date().toLocaleTimeString('en-GB', {timeZone, hour: '2-digit', minute: '2-digit'})]), '', 180)},
    jahr: {name: 'Year progress', group: G.T, every: 600, size: [250, 50], build: list('Year', () => {
        const now = new Date(), y = now.getFullYear(), a = new Date(y, 0, 1), b = new Date(y + 1, 0, 1), p = 100 * (now - a) / (b - a);
        return [[`${y}`, `${p.toFixed(1)} %`, p]];
    }, '', 250)},
    tag: {name: 'Day progress', group: G.T, every: 60, size: [190, 76], build: gauge('Today', () => {
        const now = new Date(), min = now.getHours() * 60 + now.getMinutes();
        return [min / 14.4, `${Math.round(min / 14.4)} %`, `${span((1440 - min) * 60)} left`];
    }, GOLD)},
    stoppuhr: {name: 'Stopwatch', group: G.T, every: 1, size: [190, 76], build(card, w) {
        w._watch ??= {sum: 0, from: 0};
        const big = label('', 'glas-szene-wertgross tnum'), sub = label('', 'glas-szene-klein');
        title(card, 'Stopwatch');
        card.add_child(big);
        card.add_child(sub);
        return () => {
            const s = w._watch;
            set(big, clock(s.sum + (s.from ? (Date.now() - s.from) / 1000 : 0)));
            set(sub, s.from ? 'Click to stop' : s.sum ? 'Click to go on, scroll to reset' : 'Click to start');
        };
    }, click(w) {
        const s = w._watch;
        if (s.from)
            s.sum += (Date.now() - s.from) / 1000;
        s.from = s.from ? 0 : Date.now();
    }, scroll(w) {
        w._watch = {sum: 0, from: 0};
    }},
    pomodoro: {name: 'Focus timer', group: G.T, every: 1, always: true, size: [200, 76], build(card, w) {
        w._focus ??= {end: 0, rest: false};
        const show = gauge('Focus', () => {
            const f = w._focus, all = f.rest ? 300 : 1500, left = f.end ? (f.end - Date.now()) / 1000 : all;
            return [100 * (1 - left / all), clock(Math.max(0, left)), !f.end ? 'Click to start' : f.rest ? 'Break' : 'Click to cancel'];
        }, ROSE)(card);
        return () => {
            const f = w._focus;
            if (f.end && Date.now() >= f.end) {
                f.rest = !f.rest;
                f.end = f.rest ? Date.now() + 300000 : 0;
                Main.notify('Focus timer', f.rest ? '25 minutes done. Take a 5 minute break.' : 'Break is over. Click to focus again.');
            }
            show();
        };
    }, click(w) {
        w._focus = {end: w._focus.end ? 0 : Date.now() + 1500000, rest: false};
    }},
    termine: {name: 'Upcoming events', group: G.T, every: 300, size: [240, 110], build: list('Coming up', w => {
        const now = new Date();
        return (w._events?.getEvents(now, new Date(+now + 14 * 86400000)) ?? []).slice(0, 4).map(e => [e.summary, `${day(e.date, {weekday: 'short'})} ${e.date.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})}`]);
    }, 'Nothing planned')},
    sonne: {at: [2190, 648], name: 'Sun path', group: G.T, every: 300, src: 'wetter', size: [230, 110], build(card, w) {
        title(card, 'Sun');
        const area = draw(230, 78, (cr, wide, h) => {
            const d = weather(w)?.daily;
            if (!d?.sunrise)
                return;
            const min = t => Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16)), a = min(d.sunrise[0]), b = min(d.sunset[0]), t = min(weather(w).current.time), low = h - 16;
            const x = m => 8 + (wide - 16) * m / 1440, y = m => low - (low - 10) * Math.sin(Math.PI * (m - a) / (b - a)) * (m < a || m > b ? 0.35 : 1);
            cr.setLineWidth(2);
            for (const [from, to, alpha] of [[0, a, 0.22], [a, b, 0.85], [b, 1440, 0.22]]) {
                cr.setSourceRGBA(...GOLD, alpha);
                for (let m = from; m <= to; m += 10)
                    cr.lineTo(x(m), Math.min(h - 2, y(m)));
                cr.stroke();
            }
            cr.setSourceRGBA(1, 1, 1, 0.25);
            cr.setLineWidth(1);
            cr.moveTo(0, low);
            cr.lineTo(wide, low);
            cr.stroke();
            const up = t >= a && t <= b;
            for (const [r, alpha] of [[13, 0.25], [6, 1]]) {
                cr.setSourceRGBA(...(up ? GOLD : ICE), alpha);
                cr.arc(x(t), Math.min(h - 6, y(t)), r, 0, 2 * Math.PI);
                cr.fill();
            }
        });
        const foot = label('', 'glas-szene-klein');
        card.add_child(area);
        card.add_child(foot);
        return () => {
            const d = weather(w)?.daily;
            if (d?.sunrise)
                set(foot, `Up ${d.sunrise[0].slice(11)}   Down ${d.sunset[0].slice(11)}`);
            area.queue_repaint();
        };
    }},
    // ------------------------------------------------ Wetter
    stunden: {at: [1832, 372], name: 'Next 24 hours', group: G.W, src: 'wetter', size: [250, 100], build(card, w) {
        const show = trend('Next 24 hours', () => {
            const t = hours(w, 'temperature_2m', 24).map(([, v]) => v);
            return t.length ? `${Math.round(Math.min(...t))}° to ${Math.round(Math.max(...t))}°` : '–';
        }, () => {
            const t = hours(w, 'temperature_2m', 24).map(([, v]) => v), low = Math.min(...t) - 1;
            return [[t, GOLD, low + 4, low, true]];
        })(card, w), foot = label('', 'glas-szene-klein');
        card.add_child(foot);
        return () => {
            show();
            set(foot, hours(w, 'temperature_2m', 24).filter((_h, i) => i % 6 === 0).map(([h]) => `${h}:00`).join('            '));
        };
    }},
    regen: {name: 'Chance of rain', group: G.W, src: 'wetter', size: [250, 96], build(card, w) {
        const head = title(card, 'Rain'), area = draw(250, 66, (cr, wide, h) => hours(w, 'precipitation_probability', 12).forEach(([hour, p], i) => {
            const step = wide / 12, tall = Math.max(3, (h - 16) * p / 100);
            cr.setSourceRGBA(...ICE, 0.3 + 0.65 * p / 100);
            cr.rectangle(i * step + 3, h - 16 - tall, step - 7, tall);
            cr.fill();
            if (i % 3 === 0) {
                cr.setSourceRGBA(...WHITE, 0.7);
                cr.setFontSize(11);
                cr.moveTo(i * step + 3, h - 2);
                cr.showText(hour);
            }
        }));
        card.add_child(area);
        return () => {
            const top = Math.max(0, ...hours(w, 'precipitation_probability', 12).map(([, p]) => p));
            set(head, weather(w) ? `Rain   up to ${top} %` : 'Rain');
            area.queue_repaint();
        };
    }},
    wind: {name: 'Wind', group: G.W, src: 'wetter', size: [190, 86], build(card, w) {
        card.orientation = Clutter.Orientation.HORIZONTAL;
        const area = draw(84, 84, (cr, wide) => {
            const c = wide / 2, a = ((weather(w)?.current.wind_direction_10m ?? 0) + 180) * Math.PI / 180, r = c - 6;
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (let i = 0; i < 16; i++) {
                cr.setSourceRGBA(...WHITE, i % 4 ? 0.3 : 0.9);
                cr.setLineWidth(2);
                cr.moveTo(c + Math.sin(i * Math.PI / 8) * r, c - Math.cos(i * Math.PI / 8) * r);
                cr.lineTo(c + Math.sin(i * Math.PI / 8) * (r - 6), c - Math.cos(i * Math.PI / 8) * (r - 6));
                cr.stroke();
            }
            cr.translate(c, c);
            cr.rotate(a);
            cr.setSourceRGBA(...ICE, 0.95);
            cr.moveTo(0, -24);
            cr.lineTo(11, 18);
            cr.lineTo(0, 10);
            cr.lineTo(-11, 18);
            cr.closePath();
            cr.fill();
        });
        const box = new St.BoxLayout({orientation: V, ...MID}), big = label('–', 'glas-szene-wertgross'), sub = label('', 'glas-szene-klein');
        [label('Wind', 'glas-szene-titel'), big, sub].forEach(a => box.add_child(a));
        card.add_child(area);
        card.add_child(box);
        return () => {
            const c = weather(w)?.current;
            if (c) {
                set(big, `${Math.round(c.wind_speed_10m)} km/h`);
                set(sub, `from ${['North', 'NE', 'East', 'SE', 'South', 'SW', 'West', 'NW'][Math.round(c.wind_direction_10m / 45) % 8]}`);
            }
            area.queue_repaint();
        };
    }},
    luft: {name: 'Air', group: G.W, every: 3600, src: 'wetter', size: [220, 130], build: list('Air', async w => {
        const c = weather(w)?.current, {ort} = w._config;
        if (!c || !ort)
            return [];
        if (!w._air || Date.now() - w._air.at > 3000000) {
            w._air = {at: Date.now()};
            try {
                w._air.v = (await w._get(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${ort.lat}&longitude=${ort.lon}&current=european_aqi,pm2_5`)).current;
            } catch {}
        }
        const q = w._air.v?.european_aqi;
        return [...Number.isFinite(q) ? [['Quality', `${['Good', 'Fair', 'Moderate', 'Poor', 'Very poor'][Math.min(4, Math.floor(q / 20))]} (${Math.round(q)})`]] : [],
            ['Humidity', `${c.relative_humidity_2m} %`], ['Pressure', `${Math.round(c.surface_pressure)} hPa`], ['UV today', `${Math.round(weather(w).daily.uv_index_max?.[0] ?? 0)}`]];
    }, 'Set your city first', 200)},
    // ------------------------------------------------ Desktop
    cover: {name: 'Album cover', group: G.D, every: 3, size: [190, 190], build(card, w) {
        const art = new St.Widget({style_class: 'glas-szene-cover', width: 190, height: 190}), none = label('Nothing playing', 'glas-szene-klein');
        card.add_child(art);
        card.add_child(none);
        let shown;
        return () => {
            const insel = w._insel(), path = insel?._player ? insel.coverPath : null;
            if (path === shown)
                return;
            shown = path;
            art.visible = Boolean(path);
            none.visible = !path;
            art.style = path ? `background-image: url("file://${path}"); background-size: cover;` : '';
        };
    }, click: w => w._insel()?._player?.playPause()},
    lautstaerke: {name: 'Volume', group: G.D, every: 1, size: [190, 76], build: gauge('Volume', () => {
        const m = getMixerControl(), s = m.get_default_sink();
        if (!s)
            return [0, '–', ''];
        const p = Math.round(100 * s.volume / m.get_vol_max_norm());
        return [s.is_muted ? 0 : p, s.is_muted ? 'Muted' : `${p} %`, 'Scroll or click'];
    }, ICE), click() {
        const s = getMixerControl().get_default_sink();
        s?.change_is_muted(!s.is_muted);
    }, scroll(_w, step) {
        const m = getMixerControl(), s = m.get_default_sink(), max = m.get_vol_max_norm();
        if (s) {
            s.volume = Math.max(0, Math.min(max, s.volume + step * 0.04 * max));
            s.push_volume();
        }
    }},
    flaechen: {name: 'Workspaces', group: G.D, every: 1, size: [250, 60], build(card) {
        title(card, 'Workspaces');
        const row = new St.BoxLayout({style_class: 'glas-szene-flaechen'});
        card.add_child(row);
        let key;
        return () => {
            const ws = global.workspace_manager, n = ws.get_n_workspaces(), now = ws.get_active_workspace_index();
            const counts = [...Array(n).keys()].map(i => ws.get_workspace_by_index(i).list_windows().filter(x => !x.skip_taskbar).length), k = [now, ...counts].join();
            if (k === key)
                return;
            key = k;
            row.destroy_all_children();
            card._rows = counts.map((c, i) => {
                const box = new St.Bin({style_class: `glas-szene-flaeche${i === now ? ' aktiv' : ''}`, child: label(c ? `${c}` : '', 'glas-szene-klein hell', {x_align: Clutter.ActorAlign.CENTER, ...MID})});
                row.add_child(box);
                return [box, () => ws.get_workspace_by_index(i)?.activate(global.get_current_time())];
            });
        };
    }, click: clickRow},
    dateien: {name: 'Recent files', group: G.D, every: 120, size: [240, 150], build: list('Recent files', async w => {
        const text = await w._run(['tail', '-c', '60000', `${GLib.get_user_data_dir()}/recently-used.xbel`]), found = [];
        for (const [, uri, at] of text.matchAll(/<bookmark href="([^"]+)"[^>]*? modified="([^"]+)"/g))
            found.push([uri.replace(/&amp;/g, '&').replace(/&apos;/g, "'"), at]);
        return found.filter(([u]) => u.startsWith('file://')).sort((a, b) => a[1] < b[1] ? 1 : -1).slice(0, 5).map(([uri, at]) => {
            const s = (Date.now() - new Date(at)) / 1000;
            return [Gio.File.new_for_uri(uri).get_basename(), s < 60 ? 'now' : span(s).split(' ').slice(0, 2).join(' '), null, () => open(uri)];
        });
    }, 'No recent files'), click: clickRow},
    notiz: {name: 'Note', group: G.D, every: 3600, size: [260, 90], build(card, w) {
        title(card, 'Note');
        const text = label('', 'glas-szene-notiz');
        text.clutter_text.set({line_wrap: true, ellipsize: 0});
        card.add_child(text);
        return () => set(text, w._config.notiz || 'Click to write something');
    }, click(w) {
        const entry = w._ask('Note', 'Write something', t => {
            w._config.notiz = t;
            w._save();
            w._refresh('notiz');
        });
        entry.text = w._config.notiz ?? '';
    }},
    spruch: {at: [196, 1130], name: 'Thought of the day', group: G.D, every: 600, size: [300, 70], build(card, w) {
        w._quote ??= Math.floor(Date.now() / 86400000);
        const text = label('', 'glas-szene-spruch');
        text.clutter_text.set({line_wrap: true, ellipsize: 0});
        card.add_child(text);
        return () => set(text, QUOTES[w._quote % QUOTES.length]);
    }, click: w => w._quote++},
    wasser: {name: 'Water', group: G.D, every: 60, size: [220, 80], build(card, w) {
        const head = title(card, 'Water'), area = draw(208, 34, (cr, wide, h) => {
            for (let i = 0; i < 8; i++) {
                const x = 13 + i * (wide - 26) / 7, on = i < today(w).wasser;
                cr.moveTo(x, 3);
                cr.curveTo(x + 3, 12, x + 10, 15, x + 10, h - 12);
                cr.curveTo(x + 10, h - 1, x - 10, h - 1, x - 10, h - 12);
                cr.curveTo(x - 10, 15, x - 3, 12, x, 3);
                cr.setSourceRGBA(...ICE, on ? 0.95 : 0.2);
                cr.fill();
            }
        });
        card.add_child(area);
        return () => {
            set(head, `Water   ${today(w).wasser} of 8 glasses`);
            area.queue_repaint();
        };
    }, click(w) {
        today(w).wasser = (today(w).wasser + 1) % 9;
        keep(w);
        if (today(w).wasser === 8)
            w._fireworks(2);
    }},
    commits: {at: [740, 1150], name: 'Commits', group: G.D, every: 600, size: [250, 110], build(card, w) {
        const head = title(card, 'Commits'), counts = new Map(), weeks = 17;
        const area = draw(weeks * 15, 7 * 12, cr => {
            const now = new Date(), start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7 - (weeks - 1) * 7);
            for (let i = 0; i < weeks * 7; i++) {
                const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
                if (d > now)
                    break;
                const n = counts.get(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`) ?? 0;
                cr.setSourceRGBA(...(n ? MINT : WHITE), n ? Math.min(1, 0.35 + n / 12) : 0.13);
                cr.rectangle(Math.floor(i / 7) * 15, i % 7 * 12, 12, 9);
                cr.fill();
            }
        });
        card.add_child(area);
        return async () => {
            // eigene Projekte: Ordner mit .git unter claude-workspace-neu, oder "repos" in glas-widgets.json
            const repos = w._config.repos ?? (await w._run(['find', `${HOME}/claude-workspace-neu`, '-maxdepth', '2', '-name', '.git', '-type', 'd'])).split('\n').filter(Boolean).map(p => GLib.path_get_dirname(p));
            const out = await Promise.all(repos.slice(0, 8).map(r => w._run(['git', '-C', r, 'log', '--all', '--since=18.weeks', '--format=%cd', '--date=short'])));
            if (w._off || !area.get_stage())
                return;
            counts.clear();
            out.join('\n').split('\n').filter(Boolean).forEach(d => counts.set(d, (counts.get(d) ?? 0) + 1));
            set(head, `Commits   ${[...counts.values()].reduce((a, b) => a + b, 0)} in ${weeks} weeks`);
            area.queue_repaint();
        };
    }},
    spiele: {at: [1045, 1160], name: 'Recently played', group: G.D, every: 900, size: [260, 130], build: list('Recently played', async w => {
        const base = `${GLib.get_user_data_dir()}/Steam/steamapps`, dirs = [...read(`${base}/libraryfolders.vdf`).matchAll(/"path"\s+"([^"]+)"/g)].map(m => `${m[1]}/steamapps`);
        const text = await w._run(['grep', '-rhsE', '--include=appmanifest_*.acf', '--exclude-dir=common', '--exclude-dir=workshop', '--exclude-dir=compatdata', '--exclude-dir=shadercache', '"(appid|name|LastPlayed)"', ...new Set([base, ...dirs])]), games = new Map();
        for (const part of text.split('"appid"').slice(1)) {
            const [, id] = /"(\d+)"/.exec(part) ?? [], [, name] = /"name"\s+"([^"]+)"/.exec(part) ?? [], [, at] = /"LastPlayed"\s+"(\d+)"/.exec(part) ?? [];
            if (id && Number(at) && !/^(Proton|Steam Linux Runtime|Steamworks)/.test(name))
                games.set(id, [name, Number(at)]);
        }
        return [...games].sort((a, b) => b[1][1] - a[1][1]).slice(0, 4).map(([id, [name, at]]) => {
            const s = Date.now() / 1000 - at;
            return [name, s < 86400 ? 'today' : `${Math.floor(s / 86400)} d ago`, null, () => open(`steam://rungameid/${id}`)];
        });
    }, 'No games found', 260), click: clickRow},
    bildschirmzeit: {at: [1045, 1290], name: 'Screen time', group: G.D, every: 15, always: true, size: [240, 160], build(card, w) {
        const show = list('Screen time today', () => {
            const apps = Object.entries(today(w).apps).sort((a, b) => b[1] - a[1]), top = apps[0]?.[1] ?? 1, all = apps.reduce((s, [, n]) => s + n, 0);
            return all ? [['Total', span(all)], ...apps.slice(0, 4).map(([n, s]) => [n, span(s), 100 * s / top])] : [];
        }, 'Counting from now on')(card, w);
        let last = Date.now(), saves = 0;
        return () => {
            const s = (Date.now() - last) / 1000, app = Shell.WindowTracker.get_default().focus_app;
            last = Date.now();
            // nur zaehlen, wenn wirklich jemand davor sitzt
            if (app && s < 60 && s > 1 && global.backend.get_core_idle_monitor().get_idletime() < 180000) {
                const {apps} = today(w), n = app.get_name();
                apps[n] = (apps[n] ?? 0) + s;
                if (++saves % 8 === 0)
                    keep(w);
            }
            w._root.visible && show();
        };
    }},
    foto: {name: 'Photo', group: G.D, every: 1800, size: [240, 160], build(card, w) {
        const icon = new St.Icon({icon_size: 240, style_class: 'glas-szene-foto'}), none = label('Put pictures into your Pictures folder', 'glas-szene-klein');
        card.add_child(icon);
        card.add_child(none);
        return () => {
            const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES), files = [];
            try {
                const d = GLib.Dir.open(dir, 0);
                for (let n; (n = d.read_name());)
                    /\.(jpe?g|png|webp)$/i.test(n) && files.push(`${dir}/${n}`);
                d.close();
            } catch {}
            const pick = files[Math.floor(Math.random() * files.length)];
            icon.visible = Boolean(pick);
            none.visible = !pick;
            if (pick)
                icon.gicon = new Gio.FileIcon({file: Gio.File.new_for_path(pick)});
        };
    }, click: () => {}},
    akkus: {at: [1350, 1180], name: 'Device batteries', group: G.D, every: 300, size: [240, 130], build: list('Batteries', async w => {
        const rows = new Map();   // dasselbe Geraet kann ueber Kabel und Bluetooth da sein: der frischere Wert zaehlt
        const fresh = (name, age, row) => (rows.get(name)?.age ?? Infinity) > age && rows.set(name, {age, row});
        for (const part of (await w._run(['upower', '-d'])).split(/^Device: /m).slice(1)) {
            const name = /^\s*model:\s*(.+)$/m.exec(part)?.[1]?.trim(), p = /^\s*percentage:\s*(\d+)%(.*)$/m.exec(part);
            if (name && p && !part.startsWith('/org/freedesktop/UPower/devices/DisplayDevice'))
                fresh(name.replace(/^Sony Interactive Entertainment |Wireless Controller$/g, '').trim(), Number(/\((\d+) seconds ago\)/.exec(part)?.[1] ?? 1e9), [/ignored/.test(p[2]) ? 'unknown' : `${p[1]} %`, /ignored/.test(p[2]) ? null : Number(p[1])]);
        }
        return [...rows].map(([n, v]) => [n, ...v.row]);
    }, 'No devices with a battery')},
};
// Diese sind von Anfang an zu sehen, der Rest wartet in der Galerie
export const MORE_ON = ['stunden', 'sonne', 'prozesse', 'spiele', 'bildschirmzeit', 'akkus', 'spruch', 'commits'];
export {level};
