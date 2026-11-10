// TfL Panel: London Underground line status in the GNOME top bar.
//
// The extension gets the status from the public TfL API (no key needed) every 10 minutes.
// The last answer is saved in ~/.cache/tfl-panel/status.json, so that the panel
// has data at once after login.

import GObject from 'gi://GObject';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Tfl from './tfl.js';

const REFRESH_SECONDS = 10 * 60;
const RETRY_SECONDS = 60;
const STALE_SECONDS = 60; // Opening the menu refreshes data older than this.
const CACHE_FILE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'tfl-panel', 'status.json']);
const SYMBOLS = {good: '✓', minor: '!', severe: '✕'};

const TflIndicator = GObject.registerClass(
class TflIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'TfL Panel');
        this._lines = null;
        this._fetchedAt = null; // GLib.DateTime
        this._error = null;
        this._timerId = 0;
        this._cancellable = null;
        this._session = Tfl.newSession();
        this._selected = Tfl.loadSelection(); // Line IDs, in the order shown.
        this._chips = new Map(); // Line ID → chip button in the line picker.

        this._box = new St.BoxLayout({style_class: 'tfl-panel-box', y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._box);

        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open && this._isStale())
                this._refresh();
        });

        // The menu: status (rebuilt on every update), actions, line picker (built once,
        // so that it stays open while lines are toggled).
        this._status = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._status);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addActions();
        this._addPicker();

        this._loadCache();
        this._render();
        this._refresh();
    }

    _loadCache() {
        try {
            const [ok, bytes] = GLib.file_get_contents(CACHE_FILE);
            if (!ok)
                return;
            const cache = JSON.parse(new TextDecoder().decode(bytes));
            this._lines = Tfl.parseLines(cache.lines, this._selected);
            this._fetchedAt = GLib.DateTime.new_from_iso8601(cache.fetched_at, null);
        } catch (e) {
            // No cache yet. The first fetch creates it.
        }
    }

    _saveCache(raw) {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(CACHE_FILE), 0o755);
            const cache = `{"fetched_at": ${JSON.stringify(this._fetchedAt.format_iso8601())}, "lines": ${raw}}`;
            GLib.file_set_contents(CACHE_FILE, cache);
        } catch (e) {
            console.warn(`TfL Panel: cannot save cache: ${e.message}`);
        }
    }

    _isStale() {
        if (!this._fetchedAt)
            return true;
        const ageSeconds = GLib.DateTime.new_now_utc().difference(this._fetchedAt) / 1e6;
        return ageSeconds > STALE_SECONDS;
    }

    _schedule(seconds) {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._timerId = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        if (this._cancellable)
            return; // A fetch is already running.
        this._cancellable = new Gio.Cancellable();
        Tfl.fetchLines(this._session, this._cancellable, result => {
            if (result.cancelled)
                return; // The extension was disabled.
            this._cancellable = null;
            if (result.error) {
                this._error = result.error;
                this._schedule(RETRY_SECONDS);
            } else {
                this._error = null;
                this._lines = Tfl.sortLines(result.lines, this._selected);
                this._fetchedAt = GLib.DateTime.new_now_utc();
                this._saveCache(result.raw);
                this._schedule(REFRESH_SECONDS);
            }
            this._render();
        });
    }

    // Top bar: one coloured pill per selected line with a problem, with its status symbol,
    // then "+N" when N other lines have problems. Lines with good service are not shown.
    // With no problems at all, only "TfL" shows.
    _renderPanel() {
        this._box.destroy_all_children();
        if (!this._lines) {
            this._box.add_child(new St.Label({
                text: this._error ? 'TfL ⚠' : 'TfL …',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            return;
        }
        const problems = this._lines.filter(l => l.level !== 'good');
        if (problems.length === 0) {
            this._box.add_child(new St.Label({
                text: 'TfL',
                style_class: 'tfl-quiet',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        for (const id of this._selected) {
            const line = problems.find(l => l.id === id);
            if (!line)
                continue;
            this._box.add_child(new St.Label({
                text: Tfl.SHORT_NAMES[id] ?? line.name,
                style_class: 'tfl-pill',
                style: `background-color: ${Tfl.LINE_COLOURS[id] ?? '#555555'}; ` +
                    `color: ${Tfl.DARK_TEXT.has(id) ? '#1a1a1a' : '#ffffff'};`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            this._box.add_child(new St.Label({
                text: SYMBOLS[line.level],
                style_class: `tfl-symbol tfl-${line.level}`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        const others = problems.filter(l => !this._selected.includes(l.id));
        if (others.length > 0) {
            const worst = others.some(l => l.level === 'severe') ? 'severe' : 'minor';
            this._box.add_child(new St.Label({
                text: `+${others.length}`,
                style_class: `tfl-others tfl-${worst}`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        if (this._error) {
            this._box.add_child(new St.Label({
                text: '⚠',
                style_class: 'tfl-symbol tfl-minor',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
    }

    _addText(text, styleClass) {
        const item = new PopupMenu.PopupMenuItem(text, {reactive: false, can_focus: false});
        if (styleClass)
            item.label.add_style_class_name(styleClass);
        this._status.addMenuItem(item);
        return item;
    }

    // One line: colour bar, name, status on the right, then the reasons (wrapped).
    _addLine(line, selected) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const column = new St.BoxLayout({vertical: true, x_expand: true});
        const row = new St.BoxLayout({x_expand: true});
        row.add_child(new St.Widget({
            style_class: 'tfl-bar',
            style: `background-color: ${Tfl.LINE_COLOURS[line.id] ?? '#555555'};`,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        row.add_child(new St.Label({
            text: line.name,
            style_class: selected ? 'tfl-name tfl-name-pinned' : 'tfl-name',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        row.add_child(new St.Label({
            text: line.status,
            style_class: `tfl-status tfl-${line.level}`,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        column.add_child(row);
        for (const reason of line.reasons) {
            const label = new St.Label({text: reason, style_class: 'tfl-reason'});
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            column.add_child(label);
        }
        item.add_child(column);
        this._status.addMenuItem(item);
    }

    _render() {
        this._renderPanel();
        this._status.removeAll();

        if (!this._lines) {
            this._addText(this._error ?? 'Loading…', this._error ? 'tfl-error' : null);
            return;
        }

        // Only lines with problems, selected lines first.
        const problems = this._lines.filter(l => l.level !== 'good');
        if (problems.length === 0)
            this._addText('No disruptions on the tube', 'tfl-heading');
        for (const line of problems)
            this._addLine(line, this._selected.includes(line.id));

        if (this._error)
            this._addText(`Last fetch failed: ${this._error}`, 'tfl-error');
        if (this._fetchedAt)
            this._addText(`Updated ${this._fetchedAt.to_local().format('%d %b %H:%M')}`, 'tfl-muted');
    }

    // The line picker: a collapsed "Lines" row at the bottom of the menu. Opening it shows
    // one chip per line, two columns, in the line colour when selected. A click toggles
    // the line at once and saves it. The menu stays open.
    _addPicker() {
        this._picker = new PopupMenu.PopupSubMenuMenuItem('', false);
        this._picker.label.add_style_class_name('tfl-picker-title');
        this.menu.addMenuItem(this._picker);

        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const column = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'tfl-picker'});
        const ids = Object.keys(Tfl.LINE_NAMES);
        for (let i = 0; i < ids.length; i += 2) {
            const row = new St.BoxLayout({x_expand: true});
            row.layout_manager.homogeneous = true; // Same width for all chips.
            for (const id of ids.slice(i, i + 2)) {
                const chip = new St.Button({
                    label: Tfl.LINE_NAMES[id],
                    style_class: 'tfl-chip',
                    x_expand: true,
                    can_focus: true,
                    accessible_name: Tfl.LINE_NAMES[id],
                });
                chip.connect('clicked', () => this._toggleLine(id));
                this._chips.set(id, chip);
                row.add_child(chip);
            }
            column.add_child(row);
        }

        item.add_child(column);
        this._picker.menu.addMenuItem(item);
        this._updatePicker();
    }

    _updatePicker() {
        for (const [id, chip] of this._chips) {
            const on = this._selected.includes(id);
            const colour = Tfl.LINE_COLOURS[id] ?? '#555555';
            const text = Tfl.DARK_TEXT.has(id) ? '#1a1a1a' : '#ffffff';
            chip.style = on ? `background-color: ${colour}; border-color: ${colour}; color: ${text};` : '';
            chip.checked = on;
        }
        const names = this._selected.map(id => Tfl.SHORT_NAMES[id] ?? id);
        this._picker.label.text = `Lines: ${names.length ? names.join(', ') : 'none'}`;
    }

    _toggleLine(id) {
        this._setSelection(this._selected.includes(id)
            ? this._selected.filter(x => x !== id)
            : [...this._selected, id]);
    }

    _setSelection(ids) {
        this._selected = ids;
        Tfl.saveSelection(ids);
        if (this._lines)
            Tfl.sortLines(this._lines, ids);
        this._updatePicker();
        this._render();
    }

    _addActions() {
        const refresh = new PopupMenu.PopupMenuItem('Refresh now');
        refresh.connect('activate', () => this._refresh());
        this.menu.addMenuItem(refresh);

        const open = new PopupMenu.PopupMenuItem('Open TfL status page');
        open.connect('activate', () => {
            try {
                Gio.AppInfo.launch_default_for_uri(Tfl.PAGE_URL, null);
            } catch (e) {
                console.warn(`TfL Panel: cannot open ${Tfl.PAGE_URL}: ${e.message}`);
            }
        });
        this.menu.addMenuItem(open);
    }

    destroy() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        this._session?.abort();
        this._session = null;
        super.destroy();
    }
});

export default class TflPanelExtension extends Extension {
    enable() {
        this._indicator = new TflIndicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
