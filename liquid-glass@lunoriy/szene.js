// Legt die Figur aus dem laufenden Video noch einmal ueber Uhr, Mond und Musik. Die liegen dadurch hinter ihr, mitten im Bild.
// Gezeichnet wird nur in den Rechtecken dieser Widgets, direkt aus dem Videobild. Umriss: figur.png (tiefe/ausschneiden.sh).
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import GObject from 'gi://GObject';

const version = import.meta.url.split('?v=')[1] ?? '';
const {wallSource} = await import(`./glass.js?v=${version}`);
const box = new Clutter.ActorBox();

export const FigurEffect = GObject.registerClass({GTypeName: `GlasFigur${version}`}, class FigurEffect extends Clutter.Effect {
    // rects() liefert die Rechtecke relativ zum Monitor: {x, y, width, height, fade: [von, bis] | null}
    _init(path, rects) {
        super._init();
        this._path = path;
        this._rects = rects;
    }

    // Lage der Widgets hat sich geaendert
    moved() {
        this._list = null;
        this.get_actor()?.queue_redraw();
    }

    reload() {
        this._list = this._fade = null;
        this._mask = this._pipeline = null;
        this._failed = false;
    }

    _load(context) {
        const pic = GdkPixbuf.Pixbuf.new_from_file(this._path), {width, height, rowstride} = pic, n = pic.n_channels, from = pic.get_pixels();
        const data = new Uint8Array(width * height);
        for (let y = 0, o = 0; y < height; y++) {
            for (let x = 0, i = y * rowstride; x < width; x++, i += n)
                data[o++] = from[i];
        }
        this._mask = Cogl.Texture2D.new_from_data(context, width, height, Cogl.PixelFormat.R_8, width, data);
        const p = this._pipeline = Cogl.Pipeline.new(context);
        for (let i = 0; i < 4; i++) {
            p.set_layer_null_texture(i);
            p.set_layer_filters(i, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            p.set_layer_wrap_mode(i, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        }
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, 'uniform vec3 k_fade;', null);
        s.set_replace(`
            vec2 t = cogl_tex_coord_in[0].st;
            float y = 1.16438 * (texture2D(cogl_sampler0, t).r - 0.0627451);
            float u = texture2D(cogl_sampler1, t).r - 0.501961, v = texture2D(cogl_sampler2, t).r - 0.501961;
            vec3 c = clamp(vec3(y + 1.79274 * v, y - 0.213249 * u - 0.532909 * v, y + 2.1124 * u), 0.0, 1.0);
            float a = texture2D(cogl_sampler3, t).r;
            // nach unten im Dunst verlaufen, helle Lichter und Schnee strahlen davor
            a = max(a, k_fade.z * smoothstep(k_fade.x, k_fade.y, t.y));
            a = max(a, 0.8 * smoothstep(0.55, 0.9, dot(c, vec3(0.2126, 0.7152, 0.0722))));
            a *= cogl_color_in.a;
            cogl_color_out = vec4(c * a, a);`);
        p.add_snippet(s);
        this._context = context;
    }

    vfunc_paint_node(node, ctx) {
        const actor = this.get_actor(), source = wallSource(actor.x + 1, actor.y + 1);
        if (!source || this._failed)
            return;
        try {
            const context = ctx.get_framebuffer().get_context();
            if (this._context !== context || !this._pipeline)
                this._load(context);
            const {image, wall} = source, w = image.get_width(), h = image.get_height(), k = Math.min(w / wall.width, h / wall.height);
            const cx = wall.width * k / w, cy = wall.height * k / h, tx = x => 0.5 - cx / 2 + cx * x / wall.width, ty = y => 0.5 - cy / 2 + cy * y / wall.height;
            // Hoechstens zwei Zeichenvorgaenge je Bild: alle Rechtecke ohne Verlauf zusammen, die Uhr extra
            const nodes = new Map();
            for (const r of this._list ??= this._rects()) {
                const x1 = Math.max(0, r.x), y1 = Math.max(0, r.y), x2 = Math.min(actor.width, r.x + r.width), y2 = Math.min(actor.height, r.y + r.height);
                if (x2 <= x1 || y2 <= y1)
                    continue;
                const kind = r.fade ? 'uhr' : 'rest';
                let paint = nodes.get(kind);
                if (!paint) {
                    const p = this._pipeline.copy();
                    for (let i = 0; i < 3; i++)
                        p.set_layer_texture(i, image.get_plane(i));
                    p.set_layer_texture(3, this._mask);
                    p.set_uniform_float(this._fade ??= p.get_uniform_location('k_fade'), 3, 1, r.fade ? [ty(r.fade[0]), ty(r.fade[1]), 0.2] : [0, 1, 0]);
                    paint = new Clutter.PipelineNode(p);
                    nodes.set(kind, paint);
                    node.add_child(paint);
                }
                box.init(x1, y1, x2, y2);
                paint.add_texture_rectangle(box, tx(x1), ty(y1), tx(x2), ty(y2));
            }
        } catch (e) {
            this._failed = true;
            logError(e, 'Glas-Figur');
        }
    }
});

// Fasst alle ruhigen Widgets einer Ebene zu einem fertigen Bild zusammen. Es entsteht nur bei Aenderungen neu, nicht mit jedem Videobild.
// Eigene Loesung statt offscreen_redirect, weil Clutter dafuer je Ebene rund 70 MB VRAM belegt. Hier sind es 4 Byte je Pixel der benutzten Flaeche.
export const StillEffect = GObject.registerClass({GTypeName: `GlasRuhe${version}`}, class StillEffect extends Clutter.Effect {
    _region(actor) {
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const c of actor.get_children()) {
            if (!c.visible || !c.width)
                continue;
            x1 = Math.min(x1, c.x - 14);
            y1 = Math.min(y1, c.y - 14);
            x2 = Math.max(x2, c.x + c.width + 14);
            y2 = Math.max(y2, c.y + c.height + 14);
        }
        // grobes Raster, damit beim Verschieben nicht staendig neue Bilder entstehen
        return x2 > x1 ? [Math.floor(x1 / 128) * 128, Math.floor(y1 / 128) * 128, Math.ceil(x2 / 128) * 128, Math.ceil(y2 / 128) * 128] : null;
    }

    vfunc_paint(node, ctx, flags) {
        const actor = this.get_actor();
        if (this._failed) {
            node.add_child(new Clutter.ActorNode(actor, -1));
            return;
        }
        try {
            const context = ctx.get_framebuffer().get_context();
            let dirty = Boolean(flags & Clutter.EffectPaintFlags.ACTOR_DIRTY);
            if (dirty || !this._r)
                this._r = this._region(actor);
            const r = this._r;
            if (!r)
                return;
            const key = r.join();
            if (this._key !== key || this._context !== context) {
                const texture = Cogl.Texture2D.new_with_size(context, r[2] - r[0], r[3] - r[1]);
                texture.set_components(Cogl.TextureComponents.RGBA);
                texture.allocate();
                this._fb = Cogl.Offscreen.new_with_texture(texture);
                this._fb.allocate();
                this._fb.orthographic(...r, -1, 1);
                this._pipeline = Cogl.Pipeline.new(context);
                this._pipeline.set_layer_texture(0, texture);
                this._pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
                this._key = key;
                this._context = context;
                dirty = true;
            }
            box.init(...r);
            if (dirty) {
                const layer = Clutter.LayerNode.new_to_framebuffer(this._fb, this._pipeline);
                layer.add_rectangle(box);
                layer.add_child(new Clutter.ActorNode(actor, -1));
                node.add_child(layer);
                this.renders = (this.renders ?? 0) + 1;
            } else {
                const paint = new Clutter.PipelineNode(this._pipeline);
                paint.add_rectangle(box);
                node.add_child(paint);
            }
        } catch (e) {
            this._failed = true;
            logError(e, 'Glas-Ruhe');
        }
    }
});
