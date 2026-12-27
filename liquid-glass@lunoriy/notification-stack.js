// Stacked messages in the notification menu. GNOME puts the cards on top of each other and relies on them
// being solid. Ours are see-through, so every card further back only shows the edge that sticks out below the front one.
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {NotificationMessageGroup} from 'resource:///org/gnome/shell/ui/messageList.js';

const FADE = 160;

export class NotificationStack {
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

    // Only what lies below the card in front is visible. When expanded, that is the whole card.
    _clip(group, item) {
        const messages = this._messages(group), before = messages[messages.indexOf(item) - 1];
        const covered = before?.child ? before.y + before.child.height - item.y : 0;
        if (covered > 0)
            item.set_clip(0, covered, item.width, Math.max(0, (item.child?.height ?? 0) - covered));
        else
            item.remove_clip();
    }
}
