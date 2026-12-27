// Polish for the overview (replaces GNOME 4x UI Improvements) and tray icons of old programs (replaces Status Icons)
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {BackgroundManager} from 'resource:///org/gnome/shell/ui/background.js';
import {SecondaryMonitorDisplay} from 'resource:///org/gnome/shell/ui/workspacesView.js';
import {ThumbnailsBox, WorkspaceThumbnail} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {Workspace} from 'resource:///org/gnome/shell/ui/workspace.js';

const THUMBNAILS = 0.1;   // largest height of the previews as a share of the screen (GNOME: 0.05)
const PIP = /^(picture-in-picture|bild-im-bild)$/i;

export class OverviewTweaks {
    enable() {
        this._undo = [];
        this._icons = new Map();
        const patch = (object, name, make) => {
            const original = object[name];
            const own = Object.hasOwn(object, name);
            object[name] = make(original);
            this._undo.push(() => own ? object[name] = original : delete object[name]);
        };
        const controls = Main.overview._overview._controls;

        // Workspace preview: large, always visible, with wallpaper
        const box = controls._thumbnailsBox, before = box._maxThumbnailScale;
        box._maxThumbnailScale = THUMBNAILS;
        this._undo.push(() => (box._maxThumbnailScale = before));
        patch(SecondaryMonitorDisplay.prototype, '_init', original => function (...args) {
            original.call(this, ...args);
            this._thumbnails._maxThumbnailScale = THUMBNAILS;
        });
        patch(ThumbnailsBox.prototype, '_updateShouldShow', () => function () {
            if (!this._shouldShow) {
                this._shouldShow = true;
                this.notify('should-show');
            }
        });
        patch(WorkspaceThumbnail.prototype, '_init', original => function (workspace, monitorIndex) {
            original.call(this, workspace, monitorIndex);
            const manager = this._glassVideoWallpaper = new BackgroundManager({monitorIndex, container: this._contents, vignette: false});
            for (const signal of ['loaded', 'changed'])
                manager.connect(signal, () => manager.backgroundActor?.queue_relayout());
        });
        patch(WorkspaceThumbnail.prototype, '_onDestroy', original => function () {
            original.call(this);
            this._glassVideoWallpaper?.destroy();
            this._glassVideoWallpaper = null;
        });
        box._updateShouldShow();

        // Show Firefox's picture-in-picture in the overview too
        patch(Workspace.prototype, '_isOverviewWindow', original => function (w) {
            return (PIP.test(w.title ?? '') && /firefox/i.test(w.get_wm_class() ?? '')) || original.call(this, w);
        });

        // Only show the search field when typing
        const search = controls._searchController, entry = Main.overview.searchEntry, bin = entry.get_parent();
        const sync = () => bin.ease({height: search.searchActive ? entry.height : 0, duration: search.searchActive ? 10 : 100, mode: Clutter.AnimationMode.EASE});
        const id = search.connect('notify::search-active', sync);
        bin.height = 0;
        this._undo.push(() => {
            search.disconnect(id);
            bin.remove_all_transitions();
            bin.height = -1;
        });

        this._tray = new Shell.TrayManager();
        this._tray.connect('tray-icon-added', (_t, icon) => this._add(icon));
        this._tray.connect('tray-icon-removed', (_t, icon) => {
            this._icons.get(icon)?.destroy();
            this._icons.delete(icon);
        });
        this._tray.manage_screen(Main.panel);
    }

    disable() {
        this._icons.forEach(button => button.destroy());
        this._icons.clear();
        this._tray.unmanage_screen();
        this._tray = null;
        this._undo.reverse().forEach(undo => undo());
        this._undo = [];
        Main.overview._overview._controls._thumbnailsBox._updateShouldShow();
    }

    _add(icon) {
        if (/^(bluetooth-applet|gnome-sound-applet|nm-applet|gnome-power-manager|keyboard|a11y-keyboard|kbd-\w+lock|ibus-ui-gtk)$/i.test(icon.wm_class ?? ''))
            return;
        const size = 16 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        icon.set({width: size, height: size, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const bin = new St.Widget({layout_manager: new Clutter.BinLayout(), style_class: 'system-status-icon'});
        bin.add_child(icon);
        const button = new PanelMenu.Button(0.5, null, true);
        button.add_child(bin);
        button.connect('button-release-event', (_a, event) => icon.click(event));
        button.connect('key-press-event', (_a, event) => icon.click(event));
        this._icons.set(icon, button);
        Main.panel.addToStatusArea(`${icon}`, button);
    }
}
