// Duenner Lader: holt main.js bei jedem Einschalten frisch, so greifen Aenderungen ohne Neuanmelden.
import Gio from 'gi://Gio';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class GlasLoader extends Extension {
    enable() {
        const run = this._run = {};
        const version = ['main.js', 'glass.js'].map(name => this.dir.get_child(name)
            .query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_uint64('time::modified')).join('0');
        import(`./main.js?v=${version}`).then(({Glas}) => {
            if (this._run !== run)
                return;
            this._glas = new Glas();
            this._glas.enable();
        }).catch(e => logError(e, 'Glas'));
    }

    disable() {
        this._run = null;
        this._glas?.disable();
        this._glas = null;
    }
}
