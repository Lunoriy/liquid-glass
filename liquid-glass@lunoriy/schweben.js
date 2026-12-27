// Menues der oberen Leiste gehen auf, sobald die Maus kurz auf ihrem Knopf steht, und zu, wenn sie Knopf und Menue verlaesst.
// Auch angeklickte Menues schliessen beim Verlassen. Ausnahmen: gerade wird darin getippt, oder die Maus war noch nie darauf (Tastenkuerzel).
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OPEN_DELAY = 180, CLOSE_DELAY = 280;   // wie bei der Pille
const LOOK = 70;       // so oft wird die Maus geprueft, nur solange ein Menue offen ist
const EDGE = 12;       // Spielraum um das Menue
const NOT = ['glas-workspaces'];    // Klick und Rad wechseln dort die Arbeitsflaeche, ein Menue waere im Weg

const now = () => GLib.get_monotonic_time() / 1000;

function over(actor, x, y, edge = 0) {
    if (!actor?.mapped)
        return false;
    const {origin: o, size: s} = actor.get_transformed_extents();
    return x >= o.x - edge && x < o.x + s.width + edge && y >= o.y - edge && y < o.y + s.height + edge;
}

export class Schweben {
    enable() {
        this._buttons = new Map();
        this._ids = [];
        this._open = null;       // {menu, button, fresh}
        this._last = {at: 0};    // zuletzt geschlossen
        for (const box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox])
            this._ids.push([box, box.connect('child-added', () => this._sync())]);
        this._sync();
        // GNOME wechselt bei offenem Menue von selbst zum Knopf unter der Maus, bei den Arbeitsflaechen soll das nicht sein
        const manager = this._manager = Main.panel.menuManager, change = manager._changeMenu;
        manager._changeMenu = menu => {
            if (!NOT.some(name => Main.panel.statusArea[name]?.menu === menu))
                change.call(manager, menu);
            else
                this._open?.menu.close();
        };
    }

    disable() {
        delete this._manager._changeMenu;
        this._stop();
        this._loose();
        this._ids.forEach(([object, id]) => object.disconnect(id));
        this._buttons.forEach((ids, button) => ids.forEach(([object, id]) => object.disconnect(id)));
        this._buttons.clear();
        this._open = null;
    }

    _sync() {
        for (const [name, button] of Object.entries(Main.panel.statusArea)) {
            const menu = button?.menu;
            if (!menu?._boxPointer || this._buttons.has(button))
                continue;
            this._buttons.set(button, [
                [button, button.connect('notify::hover', () => NOT.includes(name) || this._hover(button))],
                [menu, menu.connect('open-state-changed', (_m, open) => this._changed(button, menu, open))],
                [button, button.connect('destroy', () => {
                    if (this._open?.button === button)
                        this._open = null;
                    if (this._waiting === button)
                        this._stop();
                    this._buttons.delete(button);
                })],
            ]);
        }
    }

    _stop() {
        if (this._wait)
            GLib.source_remove(this._wait);
        if (this._look)
            GLib.source_remove(this._look);
        this._wait = this._look = 0;
        this._waiting = null;
    }

    _hover(button) {
        if (this._open)
            return;
        if (this._wait)
            GLib.source_remove(this._wait);
        this._wait = 0;
        this._waiting = null;
        // Gerade zugeklickt: die Maus steht noch auf dem Knopf
        if (!button.hover || now() - this._last.at < 250 && this._last.button === button)
            return;
        this._waiting = button;
        this._wait = GLib.timeout_add(GLib.PRIORITY_DEFAULT, OPEN_DELAY, () => {
            this._wait = 0;
            this._waiting = null;
            const [,, mask] = global.get_pointer();
            const free = Main.actionMode === Shell.ActionMode.NORMAL || Main.actionMode === Shell.ActionMode.OVERVIEW;
            if (button.hover && button.mapped && free && !(mask & Clutter.ModifierType.BUTTON1_MASK) && !button.menu.isOpen) {
                this._opening = button.menu;
                button.menu.open();
                this._opening = null;
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _changed(button, menu, open) {
        if (!open) {
            if (this._open?.menu !== menu)
                return;
            this._last = {button, at: now()};
            this._loose();
            this._stop();
            this._open = null;
            return;
        }
        this._loose();
        this._stop();
        // von selbst aufgegangen: der erste Klick auf den Knopf soll es nicht gleich wieder schliessen
        this._open = {menu, button, fresh: this._opening === menu};
        this._follow(button, menu);
    }

    _follow(button, menu) {
        const close = menu.close;
        this._held = menu;
        menu.close = params => {
            const [x, y, mask] = global.get_pointer();
            if (mask & Clutter.ModifierType.BUTTON1_MASK && this._open?.fresh && over(button, x, y)) {
                this._open.fresh = false;
                return false;
            }
            return close.call(menu, params);
        };
        let left = 0, seen = false;
        this._look = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOOK, () => {
            const [x, y, mask] = global.get_pointer();
            const buttons = Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;
            if (mask & buttons || over(button, x, y) || over(menu._boxPointer, x, y, EDGE)) {
                left = 0;
                seen ||= over(button, x, y) || over(menu._boxPointer, x, y);
                return GLib.SOURCE_CONTINUE;
            }
            const focus = global.stage.get_key_focus();
            if (!seen || focus instanceof Clutter.Text && focus.editable && focus.text && menu.actor.contains(focus)) {
                left = 0;
                return GLib.SOURCE_CONTINUE;
            }
            left ||= now();
            if (now() - left < CLOSE_DELAY - LOOK)
                return GLib.SOURCE_CONTINUE;
            this._look = 0;
            menu.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _loose() {
        if (this._held)
            delete this._held.close;   // die Vorlage gilt wieder
        this._held = null;
    }
}
