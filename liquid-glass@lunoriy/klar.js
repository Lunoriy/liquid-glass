// Glas fuer Apps, die sich selbst deckend zeichnen (Discord, Spotify, Claude, ChatGPT): Nur ihre eigenen Flaechenfarben werden durchsichtig.
// Ein Bildpunkt zaehlt als Flaeche, wenn er genau eine dieser Farben hat und seine Umgebung auch. Bilder bleiben dadurch unveraendert.
// Gezeichnet wird direkt aus dem Fensterbild, ohne Zwischenbild und damit ohne zusaetzlichen Grafikspeicher.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

const FLOOR = 0.34, FLOOR_LIGHT = 0.15;   // Rest-Deckkraft dunkler und hellerer Flaechen (hellere wirken sonst grau)
// Reines Schwarz gilt bei allen, aber nur in grossen Flaechen (weite Nachbarn), weil es auch in Bildern vorkommt.
const PALETTES = [
    [/discord|vesktop/i, ['0a0a0c', '0d0d0f', '121213', '1e1e20', '242426', '272729', '121214', '1a1a1e', '202024', '222327', '242429', '2c2d32', '323339', '313338', '2b2d31', '1e1f22', '383a40',
        '2e2f34', '36373e', '38393e', '393a41', '3d3e45', '414248', '414249', '413c34', '4b4640', '353747', '141414', '2e2a35', '2f2a35',
        '46464d', '474850', '524e49', '544f48', '34353b', '44444c', '45454d', '4e4a45']],
    [/^spotify/i, ['121212', '181818', '1f1f1f', '242424', '272727', '282828', '2a2a2a']],
    [/^chatgpt|openai/i, ['0d0d0d', '101010', '131313', '161616', '181818', '1c1c1c', '1f1f1f', '212121', '282828', '2a2a2a', '303030', '393939']],
    [/anthropic|^claude/i, ['1f1f1f', '242424', '2a2a2a', '333333', '262624', '1f1e1d', '30302e', '141413', '1a1918', '2c2c2a']],
];
export const palette = ids => PALETTES.find(([pattern]) => ids.some(id => pattern.test(id)))?.[1] ?? null;

const templates = new Map();
let known = null;
const color = new Cogl.Color();
const box = new Clutter.ActorBox();

function newPipeline(context, colors) {
    if (known !== context)
        templates.clear();
    known = context;
    const key = colors.round ? 'rund' : colors.join();
    if (colors.round && !templates.has(key)) {   // nur die Ecken abrunden, Farben bleiben
        const p = Cogl.Pipeline.new(context);
        p.set_layer_null_texture(0);
        p.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        p.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        p.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, 'uniform vec2 k_px; uniform float k_r;', `
            vec2 k_h = 0.5 / k_px;
            vec2 k_q = abs(cogl_tex_coord_in[0].st / k_px - k_h) - k_h + vec2(k_r);
            if (k_r > 0.0)
                cogl_color_out *= clamp(0.5 - (length(max(k_q, 0.0)) + min(max(k_q.x, k_q.y), 0.0) - k_r), 0.0, 1.0);`));
        templates.set(key, p);
    }
    if (!templates.has(key)) {
        const p = Cogl.Pipeline.new(context);
        p.set_layer_null_texture(0);
        p.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        p.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        const vec = c => `vec3(${[0, 2, 4].map(i => (parseInt(c.slice(i, i + 2), 16) / 255).toFixed(5)).join()})`;
        // Discords Grau hat immer denselben leichten Blauton. Das deckt seine weichen Schatten und Hover-Farben ab, aber nur auf glatten Flaechen.
        const family = PALETTES[0][1] === colors;
        // 12 Nachbarn auf zwei Ringen
        const ring = [...Array(12).keys()].map(i => {
            const r = i % 2 ? 7 : 4, w = i * Math.PI / 6;
            return `texture2D(cogl_sampler0, k_t + k_px * vec2(${(r * Math.cos(w)).toFixed(3)}, ${(r * Math.sin(w)).toFixed(3)})).rgb`;
        });
        const far = [[24, 0], [-24, 0], [0, 24], [0, -24], [40, 40], [-40, 40], [40, -40], [-40, -40]]
            .map(([x, y]) => `k_plain(texture2D(cogl_sampler0, k_t + k_px * vec2(${x}.0, ${y}.0)).rgb)`).join(' + ');
        p.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
            uniform vec2 k_px;
            float k_black(vec3 c) { return step(max(c.r, max(c.g, c.b)), 0.0025); }
            // Grau mit leichtem Blauton: g - r 0 bis 2, b - g 2 bis 8 Stufen
            float k_gray(vec3 c) { vec2 d = (c.gb - c.rg) * 255.0; return step(-0.5, d.x) * step(d.x, 2.5) * step(1.5, d.y) * step(d.y, 8.5) * step(0.035, c.r) * step(c.r, 0.3); }
            // voellig neutrales Grau, fuer Menues und Hover-Farben der anderen Apps
            float k_even(vec3 c) { return step(max(abs(c.r - c.g), abs(c.g - c.b)), 0.0025) * step(0.05, c.r) * step(c.r, 0.27); }
            // Nachbarn: nur diese billige Pruefung, die ganze Farbliste gilt allein fuer den Bildpunkt selbst
            float k_plain(vec3 c) { return max(k_black(c), ${family ? 'k_gray(c)' : 'k_even(c)'}); }
            float k_like(vec3 c, vec3 f) { vec3 d = abs(c - f); return k_gray(c) * step(max(d.r, max(d.g, d.b)), 0.0137); }
            float k_near(vec3 c, vec3 f) { vec3 d = abs(c - f); return step(max(d.r, max(d.g, d.b)), 0.0025); }
            float k_is(vec3 c) { return min(1.0, k_black(c) + ${colors.map(c => `k_near(c, ${vec(c)})`).join(' + ')}); }`, `
            vec2 k_t = cogl_tex_coord_in[0].st;
            vec3 k_c = texture2D(cogl_sampler0, k_t).rgb;
            if (max(k_c.r, max(k_c.g, k_c.b)) < 0.42) {   // Helles ist immer Inhalt
            float k_n = 0.0, k_same = 0.0, k_soft = 0.0;
            vec3 k_s;
${ring.map(r => `k_s = ${r}; k_n += k_plain(k_s); k_same += k_near(k_s, k_c);${family ? ' k_soft += k_like(k_s, k_c);' : ''}`).join('\n            ')}
            float k_big = 1.0;
            if (k_black(k_c) > 0.5)
                k_big = smoothstep(0.5, 1.5, ${far}) * smoothstep(4.0, 6.5, k_n);
            // Flaeche: genau die Farbe und nicht allein. Schriftkanten: mitten in Flaeche, je heller desto deckender.
            float k_text = smoothstep(7.5, 9.5, k_n) * (1.0 - smoothstep(0.13, 0.42, max(k_c.r, max(k_c.g, k_c.b))));
            float k_flat = max(k_is(k_c) * smoothstep(1.0, 3.0, max(k_n, k_same)) * k_big, k_text);
            k_flat = max(k_flat, ${family ? 'k_gray(k_c) * max(smoothstep(6.5, 9.5, k_soft), smoothstep(3.0, 5.0, k_same))' : 'k_even(k_c) * smoothstep(4.5, 7.0, k_same)'});
            cogl_color_out *= mix(1.0, mix(${FLOOR.toFixed(3)}, ${FLOOR_LIGHT.toFixed(3)}, smoothstep(0.08, 0.24, max(k_c.r, max(k_c.g, k_c.b)))), k_flat);
            }`));
        templates.set(key, p);
    }
    return templates.get(key).copy();
}

export function shutdown() {
    templates.clear();
    known = null;
}

export const KlarEffect = GObject.registerClass({
    GTypeName: `GlasKlar${import.meta.url.split('?v=')[1] ?? ''}`,
}, class KlarEffect extends Clutter.Effect {
    // image() liefert das Bild der Ebene; colors: Liste der Flaechenfarben oder {round: () => Eckenradius}
    _init(image, colors) {
        super._init();
        this._colors = colors;
        this._image = image;
    }

    vfunc_set_actor(actor) {
        const old = this.get_actor();
        if (old && this._id)
            old.disconnect(this._id);
        this._id = 0;
        this._pipeline = null;
        super.vfunc_set_actor(actor);
        if (actor) {
            this._id = actor.connect('notify::mapped', () => {
                if (!actor.mapped)
                    this._pipeline = null;   // haelt sonst das letzte Fensterbild fest
            });
        }
    }

    vfunc_paint_node(node, ctx) {
        const actor = this.get_actor();
        let done = false;
        try {
            done = this._paint(node, ctx, actor);
        } catch (e) {
            if (!this._failed)
                logError(e, 'Glas klar');
            this._failed = true;
        }
        if (!done)
            node.add_child(new Clutter.ActorNode(actor, actor.get_paint_opacity()));
    }

    // Nur fuer die Datei "debug": haeufigste Farben des Fensters, damit die Listen oben stimmen. Bleibt im Arbeitsspeicher.
    colors(done) {
        const t = this._image()?.get_plane(0), out = Gio.MemoryOutputStream.new_resizable();
        Shell.Screenshot.composite_to_stream(t, 0, 0, t.get_width(), t.get_height(), 1, null, 0, 0, 1, out, (_o, r) => {
            try {
                Shell.Screenshot.composite_to_stream_finish(r);
                out.close(null);
                const pic = GdkPixbuf.Pixbuf.new_from_stream(Gio.MemoryInputStream.new_from_bytes(out.steal_as_bytes()), null);
                const data = pic.get_pixels(), row = pic.rowstride, n = pic.n_channels, count = new Map();
                let all = 0;
                for (let y = 0; y < pic.height; y += 3) {
                    for (let x = 0; x < pic.width; x += 3) {
                        const i = y * row + x * n, c = (data[i] << 16 | data[i + 1] << 8 | data[i + 2]).toString(16).padStart(6, '0');
                        count.set(c, (count.get(c) ?? 0) + 1);
                        all++;
                    }
                }
                done([...count].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([c, k]) => `${c} ${Math.round(k * 100 / all)}%`).join(', '));
            } catch (e) {
                done(e.message);
            }
        });
    }

    _paint(node, ctx, actor) {
        const image = this._image();
        this.info = image ? `${image.get_n_planes()} Ebenen` : 'kein Bild';
        if (this._failed || !image || image.get_n_planes() !== 1)
            return false;
        const w = image.get_width(), h = image.get_height(), {width, height} = actor;
        this.info = `Bild ${w}x${h} Flaeche ${Math.round(width)}x${Math.round(height)}`;
        // Ausschnitt oder Drehung: nicht selbst zeichnen
        if (width < 1 || height < 1 || Math.abs(w / width - h / height) > 0.02 * w / width)
            return false;
        const context = ctx.get_framebuffer().get_context();
        if (this._context !== context)
            this._pipeline = null;
        this._context = context;
        const p = this._pipeline ??= newPipeline(context, this._colors);
        p.set_layer_texture(0, image.get_plane(0));
        p.set_uniform_float(p.get_uniform_location('k_px'), 2, 1, [1 / w, 1 / h]);
        if (this._colors.round)
            p.set_uniform_1f(p.get_uniform_location('k_r'), this._colors.round() * w / width);
        const a = actor.get_paint_opacity() / 255;
        color.init_from_4f(a, a, a, a);
        p.set_color(color);
        const paint = new Clutter.PipelineNode(p);
        box.init(0, 0, width, height);
        paint.add_texture_rectangle(box, 0, 0, 1, 1);
        node.add_child(paint);
        this.drawn = true;
        return true;
    }
});
