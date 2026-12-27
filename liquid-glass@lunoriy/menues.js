// Alle Menues der Oberflaeche klappen auf wie die Musik-Pille: aus dem Knopf heraus wachsen, weich ausrollen, schnell zurueck.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {BoxPointer} from 'resource:///org/gnome/shell/ui/boxpointer.js';

const OPEN = 280, CLOSE = 170;
const NARROW = 0.5, FLAT = 0.25;   // Anfangsgroesse quer zum Knopf und vom Knopf weg
const READY = 150;                 // so frueh nimmt das Menue Klicks an, wie bei GNOME

const calm = () => St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE;
const upright = side => side === St.Side.TOP || side === St.Side.BOTTOM;
const small = side => upright(side) ? {scale_x: NARROW, scale_y: FLAT} : {scale_x: FLAT, scale_y: NARROW};

// Drehpunkt: dort, wo das Menue an seinem Knopf haengt. Steht erst nach dem Anordnen fest.
function aim(box) {
    const side = box._arrowSide, size = upright(side) ? box.width : box.height;
    const at = size > 0 && box._arrowOrigin > 0 ? Math.clamp(box._arrowOrigin / size, 0, 1) : 0.5;
    if (upright(side))
        box.set_pivot_point(at, side === St.Side.TOP ? 0 : 1);
    else
        box.set_pivot_point(side === St.Side.LEFT ? 0 : 1, at);
}

function done(box) {
    if (box._glasAim)
        box.disconnect(box._glasAim);
    if (box._glasReady)
        GLib.source_remove(box._glasReady);
    box._glasAim = box._glasReady = 0;
}

export class Menues {
    enable() {
        // Super wirkt auch bei offenem Menue: Uebersicht umschalten und das Menue schliessen
        const {NORMAL, OVERVIEW, POPUP} = Shell.ActionMode;
        Main.wm.allowKeybinding('overlay-key', NORMAL | OVERVIEW | POPUP);
        this._super = global.display.connect('overlay-key', () => this._closeAll());

        const proto = BoxPointer.prototype;
        const {open, close} = proto;
        this._old = {open, close};
        const boxes = this._boxes = new Set();

        // Beim Wechsel von Menue zu Menue will GNOME nur ueberblenden (PopupAnimation.FADE), hier klappt auch das auf
        proto.open = function (animate, onComplete) {
            done(this);
            if (!animate || calm()) {
                this._glasClosing = false;
                this.set({scale_x: 1, scale_y: 1});
                return open.call(this, animate, onComplete);
            }
            if (!boxes.has(this)) {
                boxes.add(this);
                this.connect('destroy', () => {
                    done(this);
                    boxes.delete(this);
                });
            }
            this.remove_all_transitions();
            const back = this._glasClosing;   // noch beim Zuklappen: von dort aus weiter. visible taugt nicht, der Kalender ist schon vorher sichtbar
            this._glasClosing = false;
            if (!back)
                this.set({...small(this._arrowSide), opacity: 0, translation_x: 0, translation_y: 0});
            this._muteKeys.enabled = false;
            aim(this);
            this._glasAim = this.connect('notify::allocation', () => aim(this));
            this.show();
            this._glasReady = GLib.timeout_add(GLib.PRIORITY_DEFAULT, READY, () => {
                this._glasReady = 0;
                this._muteInput.enabled = false;
                return GLib.SOURCE_REMOVE;
            });
            // wie bei der Pille ohne Ueberschwingen, sonst springt die Deckkraft
            this.ease({opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0, duration: OPEN, mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                onComplete: () => {
                    done(this);
                    this._muteInput.enabled = false;
                    onComplete?.();
                }});
        };

        proto.close = function (animate, onComplete) {
            done(this);
            if (!this.visible || !animate || calm())
                return close.call(this, animate, onComplete);
            this._muteInput.enabled = true;
            this._muteKeys.enabled = true;
            this.remove_all_transitions();
            this._glasClosing = true;
            aim(this);
            this.ease({opacity: 0, ...small(this._arrowSide), duration: CLOSE, mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                onComplete: () => {
                    this._glasClosing = false;
                    this.hide();
                    this.set({opacity: 0, scale_x: 1, scale_y: 1});
                    onComplete?.();
                }});
        };
    }

    _closeAll() {
        Main.panel.menuManager.activeMenu?.close();
        for (const box of [...this._boxes]) {
            if (box._delegate?.isOpen)
                box._delegate.close();
        }
    }

    disable() {
        global.display.disconnect(this._super);
        Main.wm.allowKeybinding('overlay-key', Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);
        Object.assign(BoxPointer.prototype, this._old);
        this._boxes.forEach(done);
        this._boxes.clear();
    }
}

// Menues in Firefox: Flaeche (Hintergrund) und Inhalt sind zwei Ebenen an derselben Stelle, beide wachsen zusammen.
export function grow(layers, from = 0) {
    if (calm())
        return;
    for (const a of layers) {
        a.set_pivot_point(0.5, from);
        a.set({scale_x: 0.7, scale_y: 0.4, opacity: 0});
        a.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: OPEN, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
    }
}
