// Thin loader: loads main.js fresh every time it is enabled, so changes work without logging in again.
import Gio from 'gi://Gio';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class GlassLoader extends Extension {
    enable() {
        const run = this._run = {};
        const version = ['main.js', 'glass.js'].map(name => this.dir.get_child(name)
            .query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_uint64('time::modified')).join('0');
        import(`./main.js?v=${version}`).then(({Glass}) => {
            if (this._run !== run)
                return;
            this._glass = new Glass();
            this._glass.enable();
        }).catch(e => logError(e, 'Glass'));
    }

    disable() {
        this._run = null;
        this._glass?.disable();
        this._glass = null;
    }
}
