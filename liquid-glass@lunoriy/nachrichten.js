// Gestapelte Nachrichten im Benachrichtigungs-Menue. GNOME legt die Karten uebereinander und verlaesst sich darauf, dass sie
// deckend sind. Unsere sind durchsichtig, deshalb zeigt jede hintere Karte nur den Rand, der unter der vorderen hervorschaut.
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {NotificationMessageGroup} from 'resource:///org/gnome/shell/ui/messageList.js';

const FADE = 160;

export class Nachrichten {
    enable() {
        this._items = new Map();
        const self = this, proto = NotificationMessageGroup.prototype;
        const original = this._original = proto._updateStackedMessagesFade;
        proto._updateStackedMessagesFade = function () {
            original.call(this);
            self._update(this);
        };
        const find = actor => {
            if (actor instanceof NotificationMessageGroup)
                this._update(actor);
            else
                actor.get_children().forEach(find);
        };
        find(Main.panel.statusArea.dateMenu.menu.actor);
    }

    disable() {
        NotificationMessageGroup.prototype._updateStackedMessagesFade = this._original;
        for (const [item, ids] of this._items) {
            ids.forEach(id => item.disconnect(id));
            item.remove_clip();
            const content = item.child?.get_first_child();
            content?.remove_all_transitions();
            content?.set({opacity: 255});
        }
        this._items.clear();
    }

    _messages(group) {
        return group.get_children().filter(item => item !== group._cover && item !== group._headerBox);
    }

    _update(group) {
        this._messages(group).forEach((item, i) => {
            if (!this._items.has(item)) {
                this._items.set(item, [
                    item.connect('notify::allocation', () => this._clip(group, item)),
                    item.connect('destroy', () => this._items.delete(item)),
                ]);
            }
            this._clip(group, item);
            const opacity = i === 0 || group.expanded ? 255 : 0;
            const content = item.child?.get_first_child();
            if (!content || content.opacity === opacity)
                return;
            if (group.mapped)
                content.ease({opacity, duration: FADE, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            else
                content.opacity = opacity;
        });
    }

    // Sichtbar ist nur, was unterhalb der Karte davor liegt. Aufgeklappt ist das die ganze Karte.
    _clip(group, item) {
        const messages = this._messages(group), before = messages[messages.indexOf(item) - 1];
        const covered = before?.child ? before.y + before.child.height - item.y : 0;
        if (covered > 0)
            item.set_clip(0, covered, item.width, Math.max(0, (item.child?.height ?? 0) - covered));
        else
            item.remove_clip();
    }
}
