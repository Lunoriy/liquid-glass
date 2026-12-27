// Glas-Effekt mit wenig VRAM: Der Hintergrund wird kachelweise ueber EINE geteilte
// 512x512-Textur in ein Bild mit 1/4 Aufloesung verkleinert. Unschaerfe, Lichtbrechung
// und Lichtkante entstehen in einem einzigen Zeichendurchgang aus diesem Bild.
//
// Laeuft der bewegte Hintergrund, nehmen alle Flaechen stattdessen ein gemeinsames kleines Bild davon (WALL).
// Im Glas ist dann nur der Hintergrund zu sehen, nie Fenster oder Spiele darunter.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Mtk from 'gi://Mtk';
import System from 'system';

const TILE = 512;

let scratch = null;       // {context, texture, fb, pipeline}
let glassTemplate = null;
let gcId = 0;
const live = new Set();
let paintedView = null;   // Bildschirm, der gerade gezeichnet wird
let stageIds = [];

export function startup() {
    stageIds = [
        global.stage.connect('before-paint', (_s, view) => {
            paintedView = view;
            updateWalls(view);
        }),
        global.stage.connect('after-paint', () => {
            paintedView = null;
        }),
    ];
}

// Solange das true liefert (Uebersicht offen), behalten unsichtbare Fenster ihr Bild
// changed: eine Glasflaeche ist erschienen oder verschwunden
export const hooks = {keep: () => false, changed: () => {}};

// Zeigt gerade irgendeine sichtbare Glasflaeche den Hintergrund?
export const inUse = () => [...live].some(e => e.visible);

export function releaseUnmapped() {
    for (const e of live) {
        if (!e.get_actor()?.mapped)
            e.release();
    }
}

export const stats = {
    bytes() {
        let sum = scratch ? TILE * TILE * 4 : 0;
        for (const {target} of walls)
            sum += target ? target.width * target.height * 4 : 0;
        for (const e of live)
            sum += e.textureBytes;
        return sum;
    },
    surfaces: () => [...live].filter(e => e.textureBytes > 0).length,
    captures: 0,
    walls: 0,
};

function makeTarget(context, width, height) {
    const texture = Cogl.Texture2D.new_with_size(context, width, height);
    texture.set_components(Cogl.TextureComponents.RGBA);
    texture.allocate();
    const fb = Cogl.Offscreen.new_with_texture(texture);
    fb.allocate();
    fb.orthographic(0, 0, width, height, -1, 1);
    fb.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 1);
    return {context, texture, fb, width, height};
}

function layer(pipeline, texture) {
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
}

function ensureScratch(context) {
    if (scratch?.context === context)
        return scratch;
    scratch = makeTarget(context, TILE, TILE);
    const p = Cogl.Pipeline.new(context);
    layer(p, scratch.texture);
    p.set_blend('RGBA = ADD(SRC_COLOR, 0)');
    // 4x4-Mittelwert aus vier bilinearen Abfragen
    const s = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, null, null);
    const o = (1 / TILE).toFixed(8);
    s.set_replace(`
        vec2 g_o = vec2(${o});
        cogl_texel = 0.25 * (
            texture2D(cogl_sampler, cogl_tex_coord.st + g_o * vec2(-1.0, -1.0)) +
            texture2D(cogl_sampler, cogl_tex_coord.st + g_o * vec2( 1.0, -1.0)) +
            texture2D(cogl_sampler, cogl_tex_coord.st + g_o * vec2(-1.0,  1.0)) +
            texture2D(cogl_sampler, cogl_tex_coord.st + g_o * vec2( 1.0,  1.0)));
        cogl_texel.a = 1.0;`);
    p.add_layer_snippet(0, s);
    scratch.pipeline = p;
    return scratch;
}

// ------------------------------------------------------------ gemeinsames Bild des Hintergrunds
const WALL = 4;            // Verkleinerung
const walls = [];          // je Monitor {x, y, width, height, actor, id, dirty, target, small}
let wallPipeline = null;
let smallPipeline = null;

export const wallWatchers = new Set();   // werden bei jedem neuen Videobild mit dem Monitor gerufen, fuer desktop.js

// list: [{actor, x, y, width, height}]
export function setWallpaper(list) {
    for (const {actor, id, gone} of walls) {
        if (actor && id) {
            actor.disconnect(id);
            actor.disconnect(gone);
        }
    }
    const old = walls.splice(0);
    if (!list.length) {   // Player weg: letztes Bild behalten
        walls.push(...old.map(wall => ({...wall, actor: null, id: 0})));
        return;
    }
    for (const {actor, ...m} of list) {
        const wall = {...m, actor, dirty: true, target: null};
        wall.target = old.find(o => o.x === m.x && o.y === m.y && o.width === m.width && o.height === m.height)?.target ?? null;
        const damaged = actor.connect('damaged', () => {
            wall.dirty = true;
            for (const e of live)
                e.wallChanged(wall);
            wallWatchers.forEach(watch => watch(wall));
        });
        const gone = actor.connect('destroy', () => {
            wall.actor = null;
            wall.id = 0;
        });
        wall.id = damaged;
        wall.gone = gone;
        walls.push(wall);
    }
}

function wallAt(x, y) {
    return walls.find(m => m.target && x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) ?? walls.find(m => m.target);
}

// Das laufende Videobild (drei Ebenen) an dieser Stelle, fuer szene.js
export function wallSource(x, y) {
    const wall = wallAt(x, y), image = wall?.actor?.get_texture()?.get_texture();
    return image?.get_n_planes() === 3 ? {image, wall} : null;
}

// Das kleine Hintergrundbild an dieser Stelle, fuer glasform.js
export function wallImage(x, y) {
    const wall = wallAt(x, y);
    return wall?.target ? {wall, texture: wall.target.texture} : null;
}

function updateWalls(view) {
    for (const wall of walls) {
        if (!wall.dirty || !wall.actor)
            continue;
        const {layout} = view;
        if (wall.x < layout.x || wall.y < layout.y || wall.x >= layout.x + layout.width || wall.y >= layout.y + layout.height)
            continue;
        try {
            drawWall(wall, view.get_framebuffer().get_context());
        } catch (e) {
            logError(e, 'Glas-Hintergrundbild');
            wall.actor.disconnect(wall.id);
            wall.actor.disconnect(wall.gone);
            wall.actor = null;
        }
        wall.dirty = false;
    }
}

// Rechnet das aktuelle Videobild (drei Ebenen Y, U, V) klein und in RGB um
function drawWall(wall, context) {
    const image = wall.actor.get_texture()?.get_texture();
    if (!image || image.get_n_planes() !== 3)
        return;
    const w = image.get_width(), h = image.get_height();
    if (wallPipeline?.context !== context) {
        const p = Cogl.Pipeline.new(context);
        for (let i = 0; i < 3; i++) {
            p.set_layer_null_texture(i);
            p.set_layer_filters(i, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
            p.set_layer_wrap_mode(i, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        }
        p.set_blend('RGBA = ADD(SRC_COLOR, 0)');
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, 'uniform vec2 g_px;', null);
        snippet.set_replace(`
            vec2 t = cogl_tex_coord_in[0].st;
            float y = 0.25 * (
                texture2D(cogl_sampler0, t + g_px * vec2(-1.0, -1.0)).r + texture2D(cogl_sampler0, t + g_px * vec2(1.0, -1.0)).r +
                texture2D(cogl_sampler0, t + g_px * vec2(-1.0,  1.0)).r + texture2D(cogl_sampler0, t + g_px * vec2(1.0,  1.0)).r);
            y = 1.16438 * (y - 0.0627451);
            float u = texture2D(cogl_sampler1, t).r - 0.501961;
            float v = texture2D(cogl_sampler2, t).r - 0.501961;
            cogl_color_out = vec4(clamp(vec3(y + 1.79274 * v, y - 0.213249 * u - 0.532909 * v, y + 2.1124 * u), 0.0, 1.0), 1.0);`);
        p.add_snippet(snippet);
        wallPipeline = {context, pipeline: p};
    }
    const p = wallPipeline.pipeline.copy();
    for (let i = 0; i < 3; i++)
        p.set_layer_texture(i, image.get_plane(i));
    p.set_uniform_float(p.get_uniform_location('g_px'), 2, 1, [1 / w, 1 / h]);
    if (wall.target?.context !== context)
        wall.target = makeTarget(context, Math.ceil(wall.width / WALL), Math.ceil(wall.height / WALL));
    // gleicher Ausschnitt wie im Player: Monitor fuellen, Seitenverhaeltnis behalten
    const k = Math.min(w / wall.width, h / wall.height);
    const cx = wall.width * k / w / 2, cy = wall.height * k / h / 2;
    wall.target.fb.draw_textured_rectangle(p, 0, 0, wall.target.width, wall.target.height, 0.5 - cx, 0.5 - cy, 0.5 + cx, 0.5 + cy);
    wall.target.fb.flush();
    // Fuer sehr weiche Flaechen (Uebersicht) noch einmal auf ein Viertel, sonst wird die Unschaerfe koernig
    if ([...live].some(e => e.o.coarse)) {
        if (wall.small?.context !== context)
            wall.small = makeTarget(context, Math.ceil(wall.target.width / 4), Math.ceil(wall.target.height / 4));
        if (smallPipeline?.context !== context) {
            const q = Cogl.Pipeline.new(context);
            layer(q, wall.target.texture);
            q.set_blend('RGBA = ADD(SRC_COLOR, 0)');
            const s = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, null, null);
            const ox = (1 / wall.target.width).toFixed(8), oy = (1 / wall.target.height).toFixed(8);
            s.set_replace(`
                cogl_texel = 0.25 * (
                    texture2D(cogl_sampler, cogl_tex_coord.st + vec2(-${ox}, -${oy})) + texture2D(cogl_sampler, cogl_tex_coord.st + vec2(${ox}, -${oy})) +
                    texture2D(cogl_sampler, cogl_tex_coord.st + vec2(-${ox},  ${oy})) + texture2D(cogl_sampler, cogl_tex_coord.st + vec2(${ox},  ${oy})));
                cogl_texel.a = 1.0;`);
            q.add_layer_snippet(0, s);
            smallPipeline = {context, pipeline: q};
        }
        const q = smallPipeline.pipeline.copy();
        q.set_layer_texture(0, wall.target.texture);
        wall.small.fb.draw_textured_rectangle(q, 0, 0, wall.small.width, wall.small.height, 0, 0, 1, 1);
        wall.small.fb.flush();
    } else {
        wall.small = null;
    }
    stats.walls++;
}

const DECL = `
uniform vec2 g_size;      // Flaeche in Pixeln
uniform vec2 g_origin;    // Lage der Flaeche im Quellbild in Pixeln
uniform vec2 g_source;    // Groesse des Quellbilds in Pixeln
uniform vec4 g_limit;     // benutzbarer Bereich des Quellbilds
uniform float g_radius;
uniform float g_blur;     // Radius in Pixeln
uniform float g_edge;     // Breite der Linse
uniform float g_bend;     // Staerke der Lichtbrechung in Pixeln
uniform float g_tint;
uniform float g_rim;
uniform vec3 g_base;

float g_sdf(vec2 p) {
    vec2 h = g_size * 0.5;
    float r = min(g_radius, min(h.x, h.y));
    vec2 q = abs(p - h) - h + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
vec3 g_tap(vec2 p) {
    return texture2D(cogl_sampler0, clamp(g_origin + p, g_limit.xy, g_limit.zw) / g_source).rgb;
}
`;

const BODY = `
    vec2 p = cogl_tex_coord_in[0].st * g_size;
    float d = g_sdf(p);
    float mask = g_radius > 0.0 ? clamp(0.5 - d, 0.0, 1.0) : 1.0;
    vec2 n = vec2(g_sdf(p + vec2(1.0, 0.0)) - g_sdf(p - vec2(1.0, 0.0)),
                  g_sdf(p + vec2(0.0, 1.0)) - g_sdf(p - vec2(0.0, 1.0)));
    n = n / max(length(n), 0.001);

    float e = clamp(1.0 + d / g_edge, 0.0, 1.0);
    float lens = e * e * e;
    vec2 c = p - n * lens * g_bend;

    // Zum Rand hin wird das Glas klarer, damit die Brechung sichtbar ist
    float blur = g_blur * (1.0 - 0.55 * lens);
    vec3 sum = vec3(0.0);
    float weight = 0.0;
    for (int i = 0; i < 24; i++) {
        float f = (float(i) + 0.5) / 24.0;
        float a = float(i) * 2.39996323;
        float w = exp(-2.0 * f);
        sum += g_tap(c + vec2(cos(a), sin(a)) * sqrt(f) * blur) * w;
        weight += w;
    }
    vec3 col = sum / weight;
    // leichter Farbsaum an der Kante
    col.r = mix(col.r, g_tap(c - n * lens * 7.0).r, lens * 0.35);
    col.b = mix(col.b, g_tap(c + n * lens * 7.0).b, lens * 0.35);

    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(l), col, 1.3);
    // Helle Hintergruende abdunkeln, damit weisse Schrift immer lesbar bleibt
    col *= mix(1.0, 0.5, smoothstep(0.25, 0.9, l));
    col = mix(col, g_base, g_tint);

    float light = 0.35 + 0.65 * abs(dot(n, normalize(vec2(-0.55, -0.83))));
    float line = smoothstep(-2.2, -0.9, d) ;
    col += g_rim * light * (0.42 * line + 0.10 * lens);
    col += (fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;

    float alpha = mask * cogl_color_in.a;
    cogl_color_out = vec4(clamp(col, 0.0, 1.0) * alpha, alpha);
`;

// Glas nur dort, wo das Fensterbild selbst eine Flaeche hat (Menues von GTK: ohne Schatten und Platz fuer den Pfeil)
function newMaskedPipeline(context) {
    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_layer_null_texture(0);
    pipeline.set_layer_null_texture(1);
    pipeline.set_layer_filters(1, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(1, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `${DECL} uniform vec4 g_mask;`, null);
    s.set_replace(`${BODY}
        cogl_color_out *= smoothstep(0.17, 0.27, texture2D(cogl_sampler1, g_mask.xy + cogl_tex_coord_in[0].st * g_mask.zw).a);`);
    pipeline.add_snippet(s);
    return pipeline;
}

function newGlassPipeline(context) {
    if (glassTemplate?.context !== context) {
        const pipeline = Cogl.Pipeline.new(context);
        pipeline.set_layer_null_texture(0);
        const s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECL, null);
        s.set_replace(BODY);
        pipeline.add_snippet(s);
        glassTemplate = {context, pipeline};
    }
    return glassTemplate.pipeline.copy();
}

// Texturen haengen an JS-Objekten; ohne Anstoss gibt GJS sie erst spaet frei.
function collectSoon() {
    if (gcId)
        return;
    gcId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 3, () => {
        gcId = 0;
        System.gc();
        return GLib.SOURCE_REMOVE;
    });
}

export function shutdown() {
    stageIds.forEach(id => global.stage.disconnect(id));
    stageIds = [];
    paintedView = null;
    if (gcId)
        GLib.source_remove(gcId);
    gcId = 0;
    setWallpaper([]);
    walls.length = 0;
    wallPipeline = null;
    smallPipeline = null;
    scratch = null;
    glassTemplate = null;
    System.gc();
}

const box = new Clutter.ActorBox();
const color = new Cogl.Color();

export const GlassEffect = GObject.registerClass({
    GTypeName: `LiquidGlassEffect${import.meta.url.split('?v=')[1] ?? ''}`,
}, class GlassEffect extends Clutter.Effect {
    _init(options) {
        super._init();
        this.o = {radius: null, blur: 18, edge: 22, bend: 26, tint: 0.4, rim: 1,
            base: [0.055, 0.07, 0.11], rect: null, down: 4, coarse: false, mask: null, covered: () => false, live: () => false, ...options};
        this.shown = null;     // Textur, die gerade in der Pipeline steckt
        this.target = null;
        this.pipeline = null;
        this.key = '';
        this.mapId = 0;
        this.textureBytes = 0;
    }

    vfunc_set_actor(actor) {
        const old = this.get_actor();
        if (old && this.mapId)
            old.disconnect(this.mapId);
        this.mapId = 0;
        this.release();
        live.delete(this);
        super.vfunc_set_actor(actor);
        if (actor) {
            live.add(this);
            this.mapId = actor.connect('notify::mapped', () => {
                if (!actor.mapped && !hooks.keep())
                    this.release();
                hooks.changed();
            });
        }
    }

    release() {
        if (this.target)
            collectSoon();
        this.target = null;
        this.pipeline = null;
        this.shown = null;
        this.key = '';
        this.textureBytes = 0;
    }

    wallChanged(wall) {
        const actor = this.get_actor();
        if (this.wall === wall && actor && (this.visible || (hooks.keep() && actor.visible)))
            actor.queue_redraw();
    }

    // covered(): Fenster liegt unter einem Vollbild und muss nicht neu gezeichnet werden
    get visible() {
        return Boolean(this.get_actor()?.mapped) && !this.o.covered();
    }

    use(context, texture) {
        this.pipeline ??= this.o.mask ? newMaskedPipeline(context) : newGlassPipeline(context);
        if (this.shown === texture)
            return;
        layer(this.pipeline, texture);
        this.shown = texture;
        this.key = '';
    }

    ensure(context, w, h) {
        const DOWN = this.o.down;
        const tw = Math.ceil(w / DOWN);
        const th = Math.ceil(h / DOWN);
        if (this.target?.context === context && this.target.width === tw && this.target.height === th)
            return;
        if (this.target)
            collectSoon();
        this.target = makeTarget(context, tw, th);
        this.textureBytes = tw * th * 4;
        this.use(context, this.target.texture);
    }

    // Kopiert die sauberen Bereiche. Rueckgabe: ob alles Sichtbare abgedeckt war.
    capture(view, clip, x, y, w, h) {
        const DOWN = this.o.down;
        const source = view.get_framebuffer();
        const s = ensureScratch(source.get_context());
        const layout = view.layout;
        const scale = view.get_scale();
        const vx = Math.max(0, x);
        const vy = Math.max(0, y);
        const vr = Math.min(source.get_width(), x + w);
        const vb = Math.min(source.get_height(), y + h);
        if (vr <= vx || vb <= vy)
            return true;

        const rects = [];
        if (!clip) {
            rects.push([vx, vy, vr, vb]);
        } else {
            const it = new Mtk.RegionIterator();
            for (it.init(clip); !it.at_end(); it.next()) {
                const r = it.rectangle;
                const l = Math.max(vx, Math.ceil((r.x - layout.x) * scale));
                const t = Math.max(vy, Math.ceil((r.y - layout.y) * scale));
                const rr = Math.min(vr, Math.floor((r.x + r.width - layout.x) * scale));
                const b = Math.min(vb, Math.floor((r.y + r.height - layout.y) * scale));
                if (rr > l && b > t)
                    rects.push([l, t, rr, b]);
            }
        }

        let area = 0;
        for (const [l, t, r, b] of rects) {
            area += (r - l) * (b - t);
            // auf das 4er-Raster der kleinen Textur nach innen runden, ausser am Rand
            const x0 = l === vx ? l - x : Math.ceil((l - x) / DOWN) * DOWN;
            const y0 = t === vy ? t - y : Math.ceil((t - y) / DOWN) * DOWN;
            const x1 = r === vr ? r - x : Math.floor((r - x) / DOWN) * DOWN;
            const y1 = b === vb ? b - y : Math.floor((b - y) / DOWN) * DOWN;
            for (let ty = y0; ty < y1; ty += TILE) {
                for (let tx = x0; tx < x1; tx += TILE) {
                    const cw = Math.min(TILE, x1 - tx);
                    const ch = Math.min(TILE, y1 - ty);
                    source.blit(s.fb, x + tx, y + ty, 0, 0, cw, ch);
                    this.target.fb.draw_textured_rectangle(s.pipeline,
                        tx / DOWN, ty / DOWN, (tx + cw) / DOWN, (ty + ch) / DOWN,
                        0, 0, cw / TILE, ch / TILE);
                    // Die geteilte Textur wird gleich ueberschrieben
                    this.target.fb.flush();
                }
            }
        }
        stats.captures++;
        return area >= (vr - vx) * (vb - vy);
    }

    // origin/source/limit in Bildschirmpixeln
    setUniforms(w, h, radius, origin, source, limit) {
        const o = this.o;
        const key = [w, h, radius, o.blur, o.tint, origin, source].join();
        if (key === this.key)
            return;
        this.key = key;
        const p = this.pipeline;
        const vec = (name, v) => p.set_uniform_float(p.get_uniform_location(name), v.length, 1, v);
        vec('g_size', [w, h]);
        vec('g_origin', origin);
        vec('g_source', source);
        vec('g_limit', limit);
        vec('g_base', o.base);
        for (const [name, v] of [['g_radius', radius], ['g_blur', o.blur], ['g_edge', o.edge],
            ['g_bend', o.bend], ['g_tint', o.tint], ['g_rim', o.rim]])
            p.set_uniform_1f(p.get_uniform_location(name), v);
    }

    vfunc_paint_node(node, ctx) {
        const actor = this.get_actor();
        const r = this.o.rect ? this.o.rect() : {x: 0, y: 0, width: actor.width, height: actor.height};
        if (r && r.width >= 2 && r.height >= 2) {
            try {
                this.paintGlass(node, ctx, actor, r);
            } catch (e) {
                logError(e, 'Glas');
            }
        }
        node.add_child(new Clutter.ActorNode(actor, -1));
    }

    paintGlass(node, ctx, actor, r) {
        const view = paintedView;
        const clone = actor.is_in_clone_paint();
        const radius = this.o.radius ? this.o.radius() : 0;

        // Lage auf dem Bildschirm; in Vorschauen zaehlt die echte Lage des Fensters
        const [ax, ay] = clone ? [actor.x, actor.y] : actor.get_transformed_position();
        const [aw, ah] = clone ? [actor.width, actor.height] : actor.get_transformed_size();
        const sx = aw / actor.width, sy = ah / actor.height;
        const left = ax + r.x * sx, top = ay + r.y * sy, width = r.width * sx, height = r.height * sy;
        if (!Number.isFinite(left + top + width + height))
            return;

        const l = view && !clone ? view.layout : null;
        // live(): das echte Bild dahinter samt Fenstern, sonst nur der Bildschirmhintergrund (viel billiger)
        const wall = l && this.o.live() ? null : l ? wallAt(Math.clamp(left + width / 2, l.x, l.x + l.width - 1), Math.clamp(top + height / 2, l.y, l.y + l.height - 1))
            : wallAt(left + width / 2, top + height / 2);
        this.wall = wall;
        if (wall) {
            if (this.target) {
                this.target = null;
                this.textureBytes = 0;
                collectSoon();
            }
            const image = (this.o.coarse && wall.small) || wall.target;
            this.use(image.context, image.texture);
            this.setUniforms(width, height, radius * sx, [left - wall.x, top - wall.y], [wall.width, wall.height],
                [2, 2, wall.width - 2, wall.height - 2]);
        } else {
            // Ohne Bildschirm (Screenshots) und in Vorschauen das letzte Bild weiterverwenden
            if (view && actor.mapped && !clone) {
                const scale = view.get_scale();
                const x = Math.round((left - view.layout.x) * scale);
                const y = Math.round((top - view.layout.y) * scale);
                const w = Math.round(width * scale);
                const h = Math.round(height * scale);
                if (w > 1 && h > 1) {
                    // volle Groesse, auch solange ein Menue noch aufklappt, sonst entstuende je Bild eine neue Textur
                    this.ensure(view.get_framebuffer().get_context(), Math.max(w, Math.round(r.width * scale)), Math.max(h, Math.round(r.height * scale)));
                    this.w = w;
                    this.h = h;
                    if (!this.capture(view, ctx.get_redraw_clip(), x, y, w, h))
                        actor.queue_redraw();
                }
            }
            if (!this.target)
                return;
            this.use(this.target.context, this.target.texture);
            const {w, h} = this, down = this.o.down;
            this.setUniforms(w, h, radius * w / r.width, [0, 0], [this.target.width * down, this.target.height * down],
                [2, 2, Math.max(2, w - 2), Math.max(2, h - 2)]);
        }

        if (this.o.mask) {
            const mask = this.o.mask();   // {texture, area: [x, y, Breite, Hoehe] als Anteile}
            if (!mask)
                return;
            this.pipeline.set_layer_texture(1, mask.texture);
            this.pipeline.set_uniform_float(this.pipeline.get_uniform_location('g_mask'), 4, 1, mask.area);
        }
        const a = actor.get_paint_opacity() / 255;
        color.init_from_4f(a, a, a, a);
        this.pipeline.set_color(color);
        const glass = new Clutter.PipelineNode(this.pipeline);
        box.init(r.x, r.y, r.x + r.width, r.y + r.height);
        glass.add_texture_rectangle(box, 0, 0, 1, 1);
        node.add_child(glass);
    }
});
