// Glas in freien Formen: die Ziffern der Uhr brechen das laufende Video dahinter,
// in einem Zeichendurchgang aus dem gemeinsamen kleinen Hintergrundbild (glass.js).
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

const version = import.meta.url.split('?v=')[1] ?? '';
const {wallImage} = await import(`./glass.js?v=${version}`);
const box = new Clutter.ActorBox(), color = new Cogl.Color();

const DECL = `
uniform vec2 k_size;     // Flaeche in Pixeln
uniform vec2 k_origin;   // Lage auf dem Monitor
uniform vec2 k_wall;     // Groesse des Monitors
uniform float k_plain;   // kein Video da: nur weiss
vec3 k_bg(vec2 p) { return texture2D(cogl_sampler0, clamp((k_origin + p) / k_wall, 0.002, 0.998)).rgb; }
vec3 k_soft(vec2 p, float r) {
    vec3 c = k_bg(p) * 2.0;
    for (int i = 0; i < 8; i++) {
        float a = float(i) * 0.785398;
        c += k_bg(p + vec2(cos(a), sin(a)) * r);
    }
    return c / 10.0;
}
`;

const Form = GObject.registerClass({GTypeName: `GlasForm${version}`}, class Form extends Clutter.Effect {
    make(context, decl, body) {
        const p = Cogl.Pipeline.new(context);
        for (let i = 0; i < 2; i++) {
            p.set_layer_null_texture(i);
            p.set_layer_filters(i, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            p.set_layer_wrap_mode(i, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        }
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECL + decl, null);
        s.set_replace(body);
        p.add_snippet(s);
        return p;
    }

    // nur setzen, was sich geaendert hat: laeuft mit jedem Bild
    vec(name, v) {
        const key = v.join();
        if (this.sent[name] === key)
            return;
        this.sent[name] = key;
        this.pipeline.set_uniform_float(this.pipeline.get_uniform_location(name), v.length, 1, v);
    }

    vfunc_paint_node(node, ctx) {
        const actor = this.get_actor();
        if (this.failed || actor.width < 2)
            return;
        try {
            const context = ctx.get_framebuffer().get_context();
            if (this.context !== context) {
                this.pipeline = this.build(context);
                this.sent = {};
                this.context = context;
            }
            const [x, y] = actor.get_transformed_position(), source = wallImage(x + actor.width / 2, y + actor.height / 2);
            if (source)
                this.pipeline.set_layer_texture(0, source.texture);
            this.vec('k_plain', [source ? 0 : 1]);
            this.vec('k_size', [actor.width, actor.height]);
            this.vec('k_origin', source ? [x - source.wall.x, y - source.wall.y] : [0, 0]);
            this.vec('k_wall', source ? [source.wall.width, source.wall.height] : [1, 1]);
            if (!this.prepare(context))
                return;
            const a = actor.get_paint_opacity() / 255;
            color.init_from_4f(a, a, a, a);
            this.pipeline.set_color(color);
            const paint = new Clutter.PipelineNode(this.pipeline);
            box.init(0, 0, actor.width, actor.height);
            paint.add_texture_rectangle(box, 0, 0, 1, 1);
            node.add_child(paint);
        } catch (e) {
            this.failed = true;
            logError(e, 'Glas-Form');
        }
    }
});

// Schrift aus Glas. Die Form wird nur gemalt, wenn sich der Text aendert
export const GlasText = GObject.registerClass({GTypeName: `GlasText${version}`}, class GlasText extends Form {
    _init(size, weight, spacing) {
        super._init();
        Object.assign(this, {size, weight, spacing, text: ''});
    }

    setText(text, family) {
        const actor = this.get_actor();
        if (!actor || text === this.text)
            return;
        this.text = text;
        const lay = cr => {
            const layout = PangoCairo.create_layout(cr), font = new Pango.FontDescription(), attrs = new Pango.AttrList();
            font.set_family(family);
            font.set_weight(this.weight);
            font.set_absolute_size(this.size * Pango.SCALE);
            attrs.insert(Pango.attr_letter_spacing_new(this.spacing * Pango.SCALE));
            attrs.insert(Pango.attr_font_features_new('tnum'));
            layout.set_font_description(font);
            layout.set_attributes(attrs);
            layout.set_text(text, -1);
            return layout;
        };
        const probe = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 8, 8)), [ink, logical] = lay(probe).get_pixel_extents();
        const pad = 22, w = logical.width + 2 * pad, h = ink.height + 2 * pad, surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, h), cr = new Cairo.Context(surface);
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.moveTo(pad, pad - ink.y);
        PangoCairo.show_layout(cr, lay(cr));
        surface.flush();
        const path = `${GLib.get_user_runtime_dir()}/glas-uhr.png`;
        surface.writeToPNG(path);
        cr.$dispose();
        probe.$dispose();
        this.image = GdkPixbuf.Pixbuf.new_from_file(path);
        GLib.unlink(path);
        actor.set_size(w, h);
        actor.queue_redraw();
    }

    build(context) {
        this.mask = null;
        return this.make(context, 'float k_m(vec2 p) { return texture2D(cogl_sampler1, p / k_size).a; }', `
            vec2 p = cogl_tex_coord_in[0].st * k_size;
            float a = k_m(p), sum = 0.0, near = 0.0, drop = 0.0;
            vec2 n = vec2(0.0);
            for (int i = 0; i < 28; i++) {
                float f = sqrt((float(i) + 0.5) / 28.0), t = float(i) * 2.39996323;
                vec2 o = vec2(cos(t), sin(t));
                float m = k_m(p + o * f * 17.0);
                n -= o * m;
                sum += m;
                drop += k_m(p + o * f * 13.0 - vec2(0.0, 8.0));
            }
            for (int i = 0; i < 8; i++) {
                float t = float(i) * 0.785398;
                near += k_m(p + vec2(cos(t), sin(t)) * 2.2) / 8.0;
            }
            sum /= 28.0;
            n /= max(length(n), 0.001);
            float edge = 1.0 - smoothstep(0.30, 0.96, sum), lens = edge * edge;
            vec2 q = p - n * lens * 46.0;
            vec3 col = k_soft(q, 5.0);
            col.r = mix(col.r, k_bg(q - n * 9.0).r, lens * 0.6);
            col.b = mix(col.b, k_bg(q + n * 9.0).b, lens * 0.6);
            float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
            col = mix(vec3(l), col, 1.35) * 1.12;
            // Milchiger Kern, damit die Zeit immer lesbar bleibt, klarer Rand
            col = mix(col, vec3(0.90, 0.95, 1.0), mix(0.56, 0.26, lens));
            float light = dot(n, normalize(vec2(-0.5, -0.86)));
            float line = a * (1.0 - smoothstep(0.62, 0.99, near));
            col += edge * (0.24 * max(light, 0.0) + 0.10 * max(-light, 0.0));
            col -= edge * 0.03 * (1.0 - abs(light));
            col += line * (0.22 + 0.62 * abs(light));
            col = mix(clamp(col, 0.0, 1.0), vec3(0.9, 0.95, 1.0), k_plain);
            float shade = 0.30 * (drop / 28.0) * (1.0 - a), alpha = a + shade;
            cogl_color_out = vec4(col * a, alpha) * cogl_color_in.a;`);
    }

    prepare(context) {
        if (this.image) {
            const {width, height, rowstride} = this.image;
            this.mask = Cogl.Texture2D.new_from_data(context, width, height, Cogl.PixelFormat.RGBA_8888, rowstride, this.image.get_pixels());
            this.pipeline.set_layer_texture(1, this.mask);
            this.image = null;
        }
        return Boolean(this.mask);
    }
});
