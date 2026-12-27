// Laufendes Video und Widgets auch in der Uebersicht und beim Wechsel der Arbeitsflaeche.
// GNOME zeigt dort nur sein stehendes Hintergrundbild. Hier werden das vorhandene Videobild und die vorhandenen Widgets
// noch einmal gezeichnet: nichts wird doppelt berechnet, und es braucht keinen eigenen Bildspeicher.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WorkspaceBackground} from 'resource:///org/gnome/shell/ui/workspace.js';
import {WorkspaceBackground as SwitchBackground} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

const version = import.meta.url.split('?v=')[1] ?? '';
const {wallSource, wallWatchers} = await import(`./glass.js?v=${version}`);
const RADIUS = 30;   // wie BACKGROUND_CORNER_RADIUS_PIXELS in GNOME
const box = new Clutter.ActorBox();

// Zeichnet das laufende Videobild auf die ganze Flaeche, mit runden Ecken um den Arbeitsbereich
const VideoEffect = GObject.registerClass({GTypeName: `GlasVideo${version}`}, class VideoEffect extends Clutter.Effect {
    // shape() liefert {area: [x, y, Breite, Hoehe], radius} in Pixeln des Monitors
    _init(monitor, shape) {
        super._init();
        this._monitor = monitor;
        this._shape = shape;
    }

    _make(context) {
        const p = this._pipeline = Cogl.Pipeline.new(context);
        for (let i = 0; i < 3; i++) {
            p.set_layer_null_texture(i);
            p.set_layer_filters(i, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            p.set_layer_wrap_mode(i, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        }
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, 'uniform vec4 k_map; uniform vec4 k_area; uniform float k_radius;', null);
        s.set_replace(`
            vec2 t = cogl_tex_coord_in[0].st;
            float y = 1.16438 * (texture2D(cogl_sampler0, t).r - 0.0627451);
            float u = texture2D(cogl_sampler1, t).r - 0.501961, v = texture2D(cogl_sampler2, t).r - 0.501961;
            vec3 c = clamp(vec3(y + 1.79274 * v, y - 0.213249 * u - 0.532909 * v, y + 2.1124 * u), 0.0, 1.0);
            vec2 q = abs((t - k_map.xy) * k_map.zw - k_area.xy) - k_area.zw + k_radius;
            float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - k_radius;
            float a = k_radius > 0.5 ? clamp(0.5 - d, 0.0, 1.0) : 1.0;
            a *= cogl_color_in.a;
            cogl_color_out = vec4(c * a, a);`);
        p.add_snippet(s);
        this._context = context;
    }

    vfunc_paint_node(node, ctx) {
        const actor = this.get_actor(), m = this._monitor, source = wallSource(m.x + 1, m.y + 1);
        if (!source || this._failed || actor.width < 1)
            return;
        try {
            const context = ctx.get_framebuffer().get_context();
            if (this._context !== context)
                this._make(context);
            const {image} = source, w = image.get_width(), h = image.get_height(), k = Math.min(w / m.width, h / m.height);
            const cx = m.width * k / w, cy = m.height * k / h, x = 0.5 - cx / 2, y = 0.5 - cy / 2;
            const p = this._pipeline.copy(), {area: [ax, ay, aw, ah], radius} = this._shape();
            for (let i = 0; i < 3; i++)
                p.set_layer_texture(i, image.get_plane(i));
            p.set_uniform_float(p.get_uniform_location('k_map'), 4, 1, [x, y, m.width / cx, m.height / cy]);
            p.set_uniform_float(p.get_uniform_location('k_area'), 4, 1, [ax + aw / 2, ay + ah / 2, aw / 2, ah / 2]);
            p.set_uniform_float(p.get_uniform_location('k_radius'), 1, 1, [radius]);
            const paint = new Clutter.PipelineNode(p);
            box.init(0, 0, actor.width, actor.height);
            paint.add_texture_rectangle(box, x, y, x + cx, y + cy);
            node.add_child(paint);
        } catch (e) {
            this._failed = true;
            logError(e, 'Glas-Video');
        }
    }
});

// Fuellt die Vorschau einer Arbeitsflaeche: unten das Video, darueber die Widgets, beides mitskaliert
const Szene = GObject.registerClass({GTypeName: `GlasSzene${version}`}, class Szene extends Clutter.Actor {
    _init(monitor, shape, root) {
        super._init({x_expand: true, y_expand: true, reactive: false});
        this._m = monitor;
        this._video = new Clutter.Actor();
        this._video.add_effect(new VideoEffect(monitor, shape));
        this.add_child(this._video);
        if (root) {
            this._clone = new Clutter.Clone({source: root, reactive: false});
            this.add_child(this._clone);
        }
        const redraw = wall => {
            if (this.mapped && wall.x === monitor.x && wall.y === monitor.y)
                this._video.queue_redraw();
        };
        wallWatchers.add(redraw);
        this.connect('destroy', () => wallWatchers.delete(redraw));
    }

    // Keine eigene Wunschgroesse: aus ihr berechnet GNOME die Breite der Karten, sie wuerden sonst ineinander ragen
    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(area) {
        this.set_allocation(area);
        const w = area.get_width(), h = area.get_height(), m = this._m, kx = w / m.width, ky = h / m.height;
        const full = new Clutter.ActorBox();
        full.init(0, 0, w, h);
        this._video.allocate(full);
        const source = this._clone?.source;
        if (this._clone) {
            const x = -m.x * kx, y = -m.y * ky, all = new Clutter.ActorBox();
            all.init(x, y, x + (source?.width ?? 0) * kx, y + (source?.height ?? 0) * ky);
            this._clone.allocate(all);
        }
    }
});

export class Desktop {
    // root() liefert die Ebene mit den Widgets, sie liegt auf dem Hauptmonitor
    constructor(root) {
        this._root = root;
    }

    enable() {
        this._undo = [];
        const patch = (object, name, make) => {
            const original = object[name], own = Object.hasOwn(object, name);
            object[name] = make(original);
            this._undo.push(() => own ? object[name] = original : delete object[name]);
        };
        const widgets = index => index === Main.layoutManager.primaryIndex ? this._root() : null;
        patch(WorkspaceBackground.prototype, '_init', original => function (index, adjustment) {
            original.call(this, index, adjustment);
            try {
                const m = Main.layoutManager.monitors[index];
                const shape = () => ({
                    area: [this._workarea.x - m.x, this._workarea.y - m.y, this._workarea.width, this._workarea.height],
                    radius: RADIUS * St.ThemeContext.get_for_stage(global.stage).scale_factor * Math.max(0, Math.min(1, adjustment.value)),
                });
                this._backgroundGroup.add_child(new Szene(m, shape, widgets(index)));
            } catch (e) {
                logError(e, 'Glas-Uebersicht');
            }
        });
        // Beim Wechsel der Arbeitsflaeche ist das Video schon dabei, nur die Widgets fehlen
        patch(SwitchBackground.prototype, '_createWindows', original => function () {
            original.call(this);
            const root = widgets(this._monitor.index);
            if (root)
                this.add_child(new Clutter.Clone({source: root, x: -this._monitor.x, y: -this._monitor.y, reactive: false}));
        });
    }

    disable() {
        this._undo.reverse().forEach(undo => undo());
        this._undo = [];
    }
}
