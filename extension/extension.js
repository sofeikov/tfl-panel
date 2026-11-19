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
const STRETCH_COLOUR = '#3b7bff';
const LEVEL_COLOURS = {minor: '#f6d32d', severe: '#ff7a7a'};
const MAX_SUGGESTIONS = 6;

function wrapLabel(text, styleClass) {
    const label = new St.Label({text, style_class: styleClass});
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}

const TflIndicator = GObject.registerClass(
class TflIndicator extends PanelMenu.Button {
    _init(settings) {
        super._init(0.0, 'TfL Panel');
        this._settings = settings; // Gio.Settings, see Tfl.loadConfig
        this._json = null; // The last API answer, to filter again when the config changes.
        this._lines = null;
        this._fetchedAt = null; // GLib.DateTime
        this._error = null;
        this._timerId = 0;
        this._focusId = 0;
        this._refreshAgain = false;
        this._cancellable = null;
        this._routeCancellable = null;
        this._ioCancellable = new Gio.Cancellable(); // Cache reads and writes.
        this._session = Tfl.newSession();
        this._config = Tfl.loadConfig(settings); // {lines, stretches, wholeLine, alerts}
        this._chips = new Map(); // Line ID → chip button in the line picker.
        this._routes = new Map(); // Line ID → route (stations), loaded when adding a stretch.
        this._adding = null; // The stretch being added, see _startAdding.

        this._box = new St.BoxLayout({style_class: 'tfl-panel-box', y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._box);

        this.menu.connectObject('open-state-changed', (_menu, open) => {
            if (open && this._isStale())
                this._refresh();
            if (!open && this._adding) {
                this._adding = null;
                this._buildEditor();
            }
        }, this);

        // The menu: status (rebuilt on every update), actions, line picker and stretch editor
        // (built once, so that they stay open while you change them).
        this._status = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._status);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addActions();
        this._addPicker();
        this._addEditor();
        this._addAlerts();

        this._loadCache();
        this._render();
        this._refresh();
    }

    get _selected() {
        return this._config.lines;
    }

    // The cache is read and written without blocking the shell.
    _loadCache() {
        Gio.File.new_for_path(CACHE_FILE).load_contents_async(this._ioCancellable, (file, res) => {
            try {
                const [, bytes] = file.load_contents_finish(res);
                const cache = JSON.parse(new TextDecoder().decode(bytes));
                if (this._json)
                    return; // A fetch finished first: its data is newer.
                this._json = cache.lines;
                this._parse();
                this._fetchedAt = GLib.DateTime.new_from_iso8601(cache.fetched_at, null);
                this._render();
            } catch (e) {
                // No cache yet, or cancelled. The first fetch creates it.
            }
        });
    }

    _saveCache(raw) {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(CACHE_FILE), 0o755);
        } catch (e) {
            console.warn(`TfL Panel: cannot save cache: ${e.message}`);
            return;
        }
        const cache = `{"fetched_at": ${JSON.stringify(this._fetchedAt.format_iso8601())}, "lines": ${raw}}`;
        Gio.File.new_for_path(CACHE_FILE).replace_contents_bytes_async(
            new TextEncoder().encode(cache), null, false, Gio.FileCreateFlags.NONE, this._ioCancellable,
            (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`TfL Panel: cannot save cache: ${e.message}`);
                }
            });
    }

    _parse() {
        if (this._json)
            this._lines = Tfl.parseLines(this._json, this._selected, Tfl.activeStretches(this._config));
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
        if (this._cancellable) {
            this._refreshAgain = true; // A fetch is running, maybe with an older config.
            return;
        }
        this._refreshAgain = false;
        this._cancellable = new Gio.Cancellable();
        Tfl.fetchLines(this._session, this._cancellable, this._config, result => {
            if (result.cancelled)
                return; // The extension was disabled.
            this._cancellable = null;
            if (result.error) {
                this._error = result.error;
                this._schedule(RETRY_SECONDS);
            } else {
                this._error = null;
                this._json = result.json;
                this._parse(); // The config may have changed during the fetch.
                this._fetchedAt = GLib.DateTime.new_now_utc();
                this._saveCache(result.raw);
                this._schedule(REFRESH_SECONDS);
            }
            this._render();
            if (this._refreshAgain)
                this._refresh();
        });
    }

    // Top bar: one coloured pill per selected line with a problem, with its status symbol,
    // then "+N" when N other lines have problems. Lines with good service, problems
    // off your stretches, and (with the "severe" alert filter) minor problems on your lines
    // are not shown. With nothing to show, only "TfL" shows. The menu shows everything.
    _renderPanel() {
        this._box.destroy_all_children();
        if (!this._lines) {
            this._box.add_child(new St.Label({
                text: this._error ? 'TfL ⚠' : 'TfL …',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            return;
        }
        // Your lines: only the problems the alert filter lets through. Other lines: all problems.
        const alerts = this._config.alerts;
        const mine = this._lines.filter(l =>
            this._selected.includes(l.id) && Tfl.showsInPanel(l.level, alerts));
        const others = this._lines.filter(l => !this._selected.includes(l.id) && l.level !== 'good');
        if (mine.length === 0 && others.length === 0) {
            this._box.add_child(new St.Label({
                text: 'TfL',
                style_class: 'tfl-quiet',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        for (const id of this._selected) {
            const line = mine.find(l => l.id === id);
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

    // "✓ Your stretches are clear" when the chosen lines have no problem that counts.
    _addClear(text) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        item.add_child(new St.Label({text: '✓', style_class: 'tfl-ok', y_align: Clutter.ActorAlign.CENTER}));
        const column = new St.BoxLayout({vertical: true, x_expand: true});
        column.add_child(new St.Label({text, style_class: 'tfl-clear'}));
        column.add_child(new St.Label({
            text: this._selected.map(id => Tfl.LINE_NAMES[id]).join(' · '),
            style_class: 'tfl-muted',
        }));
        item.add_child(column);
        this._status.addMenuItem(item);
    }

    // One line: colour bar, name, status on the right, then the reasons (wrapped).
    // view: the status to show ({level, status, reasons}), the line's own by default.
    // A line with stretches gets a tag: which stretch the problem hits, or that it misses them.
    _addLine(line, selected, view = line) {
        const skipped = view !== line;
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        if (skipped)
            item.add_style_class_name('tfl-dim');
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
            text: view.status,
            style_class: `tfl-status tfl-${view.level}`,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        column.add_child(row);
        for (const reason of view.reasons)
            column.add_child(wrapLabel(reason, 'tfl-reason'));

        if (skipped) {
            column.add_child(this._tag(`Outside ${line.stretches.join(', ')}`, 'tfl-tag-miss'));
        } else {
            for (const hit of line.hits) {
                const n = hit.hit.length;
                column.add_child(this._tag(
                    `● Hits ${hit.name} · ${n} of ${hit.stops.length} stations`, `tfl-tag-${hit.level}`));
                column.add_child(this._strip(hit));
            }
        }
        item.add_child(column);
        this._status.addMenuItem(item);
    }

    _tag(text, styleClass) {
        const tag = wrapLabel(text, `tfl-tag ${styleClass}`);
        tag.x_align = Clutter.ActorAlign.START;
        return tag;
    }

    // The stretch as a bar: one piece per pair of neighbouring stations, blue, or in the
    // problem colour where the problem is. The end stations under it.
    _strip(hit) {
        const column = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'tfl-strip'});
        const bar = new St.BoxLayout({x_expand: true});
        const on = new Set(hit.hit);
        for (let k = 0; k + 1 < hit.stops.length; k++) {
            const bad = (on.has(k) && on.has(k + 1)) ||
                (on.size === 1 && (on.has(k) || on.has(k + 1)));
            bar.add_child(new St.Widget({
                style_class: 'tfl-seg',
                style: `background-color: ${bad ? LEVEL_COLOURS[hit.level] : STRETCH_COLOUR};`,
                x_expand: true,
            }));
        }
        column.add_child(bar);
        const [from, to] = hit.name.split(' → ');
        const ends = new St.BoxLayout({x_expand: true});
        ends.add_child(new St.Label({text: from ?? '', style_class: 'tfl-strip-end', x_expand: true}));
        ends.add_child(new St.Label({text: to ?? '', style_class: 'tfl-strip-end'}));
        column.add_child(ends);
        return column;
    }

    _render() {
        this._renderPanel();
        this._status.removeAll();

        if (!this._lines) {
            this._addText(this._error ?? 'Loading…', this._error ? 'tfl-error' : null);
            return;
        }

        // Your lines with problems, then problems that miss your stretches (dimmed),
        // then other lines with problems.
        const mine = this._lines.filter(l => this._selected.includes(l.id));
        const problems = mine.filter(l => l.level !== 'good');
        const skipped = mine.filter(l => l.level === 'good' && l.skipped);
        const others = this._lines.filter(l => !this._selected.includes(l.id) && l.level !== 'good');
        const filtering = Object.keys(Tfl.activeStretches(this._config)).length > 0;

        if (problems.length === 0 && skipped.length === 0 && others.length === 0)
            this._addText('No disruptions on the tube', 'tfl-heading');
        else if (problems.length === 0 && this._selected.length > 0)
            this._addClear(filtering ? 'Your stretches are clear' : 'Your lines are clear');

        for (const line of problems)
            this._addLine(line, true);
        if (skipped.length > 0) {
            this._addText('Not on your stretches', 'tfl-heading');
            for (const line of skipped)
                this._addLine(line, true, line.skipped);
            if (others.length > 0)
                this._addText('Other lines', 'tfl-heading');
        }
        for (const line of others)
            this._addLine(line, false);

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
                chip.connectObject('clicked', () => this._toggleLine(id), this);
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
        const lines = this._selected.includes(id)
            ? this._selected.filter(x => x !== id)
            : [...this._selected, id];
        if (this._adding?.line === id)
            this._adding = null;
        this._setConfig({...this._config, lines});
        this._updatePicker();
    }

    // Save the config, filter the last answer again and redraw. When a line starts to use
    // stretches, its status with station data is needed, so get new data.
    _setConfig(config) {
        const before = Tfl.activeStretches(this._config);
        this._config = Tfl.cleanConfig(config);
        Tfl.saveConfig(this._config, this._settings);
        this._parse();
        this._render();
        this._buildEditor();
        const after = Tfl.activeStretches(this._config);
        if (Object.keys(after).some(id => !before[id]))
            this._refresh();
    }

    // --- The alert filter -------------------------------------------------------------------
    // A collapsed "Top bar: …" row at the bottom of the menu. Opening it shows one chip per
    // option: all alerts, or severe delays, suspensions and closures only. It changes the top
    // bar only. The menu always shows the full picture.

    _addAlerts() {
        this._alerts = new PopupMenu.PopupSubMenuMenuItem('', false);
        this._alerts.label.add_style_class_name('tfl-picker-title');
        this.menu.addMenuItem(this._alerts);

        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const row = new St.BoxLayout({x_expand: true, style_class: 'tfl-picker'});
        row.layout_manager.homogeneous = true;
        this._alertChips = new Map();
        for (const [id, label] of Object.entries(Tfl.ALERT_FILTERS)) {
            const chip = new St.Button({
                label,
                style_class: 'tfl-chip',
                x_expand: true,
                can_focus: true,
                accessible_name: `Top bar: ${label}`,
            });
            chip.connectObject('clicked', () => this._setAlerts(id), this);
            this._alertChips.set(id, chip);
            row.add_child(chip);
        }
        item.add_child(row);
        this._alerts.menu.addMenuItem(item);
        this._updateAlerts();
    }

    _updateAlerts() {
        for (const [id, chip] of this._alertChips) {
            const on = this._config.alerts === id;
            chip.style = on
                ? `background-color: ${STRETCH_COLOUR}; border-color: ${STRETCH_COLOUR}; color: #ffffff;`
                : '';
            chip.checked = on;
        }
        this._alerts.label.text = `Top bar: ${Tfl.ALERT_FILTERS[this._config.alerts]}`;
    }

    _setAlerts(alerts) {
        if (alerts === this._config.alerts)
            return;
        this._setConfig({...this._config, alerts});
        this._updateAlerts();
    }

    // --- The stretch editor ---------------------------------------------------------------
    // A collapsed "Stretches" row at the bottom of the menu. Opening it shows each chosen
    // line with its stretches, a ✕ to remove one, "+ Add stretch", and a "Whole line" switch.
    // A line without stretches shows every problem.

    _addEditor() {
        this._editor = new PopupMenu.PopupSubMenuMenuItem('', false);
        this._editor.label.add_style_class_name('tfl-picker-title');
        this.menu.addMenuItem(this._editor);
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._editorBox = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'tfl-editor'});
        item.add_child(this._editorBox);
        this._editor.menu.addMenuItem(item);
        this._buildEditor();
    }

    _buildEditor() {
        const active = Tfl.activeStretches(this._config);
        const parts = Object.entries(active).map(([id, list]) => `${Tfl.SHORT_NAMES[id]} ${list.length}`);
        this._editor.label.text = `Stretches: ${parts.length ? parts.join(', ') : 'whole lines'}`;

        this._editorBox.destroy_all_children();
        if (this._selected.length === 0) {
            this._editorBox.add_child(new St.Label({text: 'Choose a line first', style_class: 'tfl-muted'}));
            return;
        }
        for (const id of this._selected) {
            const stretches = this._config.stretches[id] ?? [];
            const whole = stretches.length === 0 || this._config.wholeLine.includes(id);

            const row = new St.BoxLayout({x_expand: true, style_class: 'tfl-editor-line'});
            row.add_child(new St.Widget({
                style_class: 'tfl-bar',
                style: `background-color: ${Tfl.LINE_COLOURS[id] ?? '#555555'};`,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            row.add_child(new St.Label({
                text: Tfl.LINE_NAMES[id],
                style_class: 'tfl-name tfl-name-pinned',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            row.add_child(new St.Label({text: 'Whole line', style_class: 'tfl-muted', y_align: Clutter.ActorAlign.CENTER}));
            const toggle = new PopupMenu.Switch(whole);
            toggle.reactive = false; // The button around it takes the click.
            const button = new St.Button({
                child: toggle,
                style_class: 'tfl-switch-button',
                can_focus: stretches.length > 0,
                reactive: stretches.length > 0,
                accessible_name: `${Tfl.LINE_NAMES[id]}: whole line`,
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (stretches.length === 0)
                button.opacity = 110;
            button.connectObject('clicked', () => this._setWholeLine(id, !whole), this);
            row.add_child(button);
            this._editorBox.add_child(row);

            for (const stretch of stretches)
                this._editorBox.add_child(this._stretchChip(id, stretch, whole));

            if (this._adding?.line === id) {
                this._editorBox.add_child(this._buildAdder());
            } else {
                const add = new St.Button({
                    label: '＋ Add stretch',
                    style_class: 'tfl-chip tfl-add',
                    can_focus: true,
                    x_align: Clutter.ActorAlign.START,
                });
                add.connectObject('clicked', () => this._startAdding(id), this);
                this._editorBox.add_child(add);
            }
        }
    }

    _stretchChip(lineId, stretch, off) {
        const chip = new St.BoxLayout({style_class: 'tfl-stretch', x_align: Clutter.ActorAlign.START});
        if (off)
            chip.add_style_class_name('tfl-stretch-off');
        else
            chip.style = `border-color: ${STRETCH_COLOUR}; background-color: rgba(59, 123, 255, 0.16);`;
        chip.add_child(new St.Label({
            text: `${stretch.name}  ·  ${stretch.stops.length}`,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const remove = new St.Button({
            label: '✕',
            style_class: 'tfl-x',
            can_focus: true,
            accessible_name: `Remove ${stretch.name}`,
            y_align: Clutter.ActorAlign.CENTER,
        });
        remove.connectObject('clicked', () => this._removeStretch(lineId, stretch), this);
        chip.add_child(remove);
        return chip;
    }

    _setWholeLine(id, whole) {
        const wholeLine = this._config.wholeLine.filter(x => x !== id);
        if (whole)
            wholeLine.push(id);
        this._setConfig({...this._config, wholeLine});
    }

    _removeStretch(id, stretch) {
        const stretches = {...this._config.stretches};
        stretches[id] = (stretches[id] ?? []).filter(s => s !== stretch);
        this._setConfig({...this._config, stretches});
    }

    // --- Adding a stretch: From and To fields with suggestions -----------------------------
    // The suggestions are the stations of the line whose name has the typed text. For "To",
    // only stations on the same route as "From", with the number of stations.

    _startAdding(id) {
        this._adding = {line: id, from: null, to: null, field: 'from', error: null};
        this._buildEditor();
        if (this._routes.has(id))
            return;
        this._routeCancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._routeCancellable = cancellable;
        Tfl.fetchRoute(this._session, id, cancellable, result => {
            if (result.cancelled)
                return;
            this._routeCancellable = null;
            if (result.route)
                this._routes.set(id, result.route);
            if (this._adding?.line !== id)
                return;
            this._adding.error = result.error ?? null;
            this._updateAdder();
        });
    }

    _buildAdder() {
        const a = this._adding;
        const box = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'tfl-adder'});

        const fields = new St.BoxLayout({x_expand: true});
        a.fromEntry = this._entry('From', 'from');
        a.toEntry = this._entry('To', 'to');
        fields.add_child(a.fromEntry);
        fields.add_child(new St.Label({text: '→', style_class: 'tfl-arrow', y_align: Clutter.ActorAlign.CENTER}));
        fields.add_child(a.toEntry);
        box.add_child(fields);

        a.suggestions = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'tfl-suggestions'});
        box.add_child(a.suggestions);

        const buttons = new St.BoxLayout({x_expand: true, style_class: 'tfl-adder-buttons'});
        a.hint = new St.Label({style_class: 'tfl-muted', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        buttons.add_child(a.hint);
        const cancel = new St.Button({label: 'Cancel', style_class: 'tfl-btn', can_focus: true});
        cancel.connectObject('clicked', () => {
            this._adding = null;
            this._buildEditor();
        }, this);
        buttons.add_child(cancel);
        a.addButton = new St.Button({label: 'Add stretch', style_class: 'tfl-btn tfl-btn-primary', can_focus: true});
        a.addButton.connectObject('clicked', () => this._finishAdding(), this);
        buttons.add_child(a.addButton);
        box.add_child(buttons);

        // Focus "From" once the box is on the stage.
        if (this._focusId)
            GLib.source_remove(this._focusId);
        this._focusId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._focusId = 0;
            if (this._adding === a && a.fromEntry.get_stage())
                a.fromEntry.grab_key_focus();
            return GLib.SOURCE_REMOVE;
        });
        this._updateAdder();
        return box;
    }

    _entry(hint, field) {
        const entry = new St.Entry({
            hint_text: hint,
            style_class: 'tfl-entry',
            can_focus: true,
            x_expand: true,
        });
        entry.clutter_text.connectObject('key-focus-in', () => {
            if (!this._adding)
                return;
            this._adding.field = field;
            this._updateAdder();
        }, this);
        entry.clutter_text.connectObject('text-changed', () => {
            const a = this._adding;
            if (!a || a.settingText)
                return;
            a[field] = null; // Typing again clears the chosen station.
            if (field === 'from')
                a.to = null;
            a.field = field;
            this._updateAdder();
        }, this);
        // Enter takes the first suggestion.
        entry.clutter_text.connectObject('activate', () => {
            const first = this._adding?.options?.[0];
            if (first)
                this._choose(field, first);
            else if (this._adding?.from && this._adding?.to)
                this._finishAdding();
        }, this);
        return entry;
    }

    _matches(field) {
        const a = this._adding;
        const route = this._routes.get(a.line);
        if (!route)
            return [];
        const entry = field === 'from' ? a.fromEntry : a.toEntry;
        const text = entry.get_text().trim().toLowerCase();
        if (!text || a[field])
            return [];
        let ids = route.stations;
        let counts = null;
        if (field === 'to') {
            if (!a.from)
                return [];
            counts = Tfl.reachable(route, a.from);
            ids = [...counts.keys()];
        }
        // Names that start with the text first, then names with a word that starts with it.
        const name = id => route.names[id].toLowerCase();
        const rank = id => (name(id).startsWith(text) ? 2 : 0) +
            (name(id).split(/[\s.'-]+/).some(w => w.startsWith(text)) ? 1 : 0);
        return ids
            .filter(id => name(id).includes(text))
            .sort((x, y) => (rank(y) - rank(x)) || name(x).localeCompare(name(y)))
            .slice(0, MAX_SUGGESTIONS)
            .map(id => ({id, name: route.names[id], count: counts?.get(id)}));
    }

    _updateAdder() {
        const a = this._adding;
        if (!a?.suggestions)
            return;
        const route = this._routes.get(a.line);
        a.options = this._matches(a.field);
        a.suggestions.destroy_all_children();
        for (const option of a.options) {
            const button = new St.Button({style_class: 'tfl-suggestion', can_focus: true, x_expand: true});
            const row = new St.BoxLayout({x_expand: true});
            row.add_child(new St.Label({text: option.name, x_expand: true}));
            if (option.count)
                row.add_child(new St.Label({text: `${option.count} stations`, style_class: 'tfl-muted'}));
            button.set_child(row);
            button.connectObject('clicked', () => this._choose(a.field, option), this);
            a.suggestions.add_child(button);
        }

        let hint = '';
        if (a.error)
            hint = a.error;
        else if (!route)
            hint = 'Loading stations…';
        else if (a.from && a.to)
            hint = `${Tfl.stretchStops(route, a.from, a.to).length} stations`;
        else if (a.field === 'to' && !a.from)
            hint = 'Choose "From" first';
        else if (a.options.length === 0 && !a[a.field])
            hint = (a.field === 'from' ? a.fromEntry : a.toEntry).get_text().trim()
                ? 'No station with this name on this route' : 'Type a station name';
        a.hint.text = hint;
        const ready = Boolean(route && a.from && a.to);
        a.addButton.reactive = ready;
        a.addButton.opacity = ready ? 255 : 110;
    }

    _choose(field, option) {
        const a = this._adding;
        a[field] = option.id;
        if (field === 'from' && a.to && !Tfl.stretchStops(this._routes.get(a.line), a.from, a.to)) {
            a.to = null;
            this._setText(a.toEntry, '');
        }
        this._setText(field === 'from' ? a.fromEntry : a.toEntry, option.name);
        if (field === 'from') {
            a.field = 'to';
            a.toEntry.grab_key_focus();
        }
        this._updateAdder();
    }

    _setText(entry, text) {
        this._adding.settingText = true;
        entry.set_text(text);
        this._adding.settingText = false;
    }

    _finishAdding() {
        const a = this._adding;
        const route = this._routes.get(a?.line);
        const stretch = route && a.from && a.to ? Tfl.makeStretch(route, a.from, a.to) : null;
        if (!stretch)
            return;
        this._adding = null;
        const stretches = {...this._config.stretches};
        stretches[a.line] = [...(stretches[a.line] ?? []), stretch];
        const wholeLine = this._config.wholeLine.filter(x => x !== a.line);
        this._setConfig({...this._config, stretches, wholeLine});
    }

    _addActions() {
        const refresh = new PopupMenu.PopupMenuItem('Refresh now');
        refresh.connectObject('activate', () => this._refresh(), this);
        this.menu.addMenuItem(refresh);

        const open = new PopupMenu.PopupMenuItem('Open TfL status page');
        open.connectObject('activate', () => {
            try {
                Gio.AppInfo.launch_default_for_uri(Tfl.PAGE_URL, null);
            } catch (e) {
                console.warn(`TfL Panel: cannot open ${Tfl.PAGE_URL}: ${e.message}`);
            }
        }, this);
        this.menu.addMenuItem(open);

        // TfL's open data terms ask for this credit.
        const credit = new PopupMenu.PopupMenuItem('Powered by TfL Open Data', {reactive: false, can_focus: false});
        credit.label.add_style_class_name('tfl-credit');
        this.menu.addMenuItem(credit);
    }

    destroy() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._focusId) {
            GLib.source_remove(this._focusId);
            this._focusId = 0;
        }
        for (const c of [this._cancellable, this._routeCancellable, this._ioCancellable])
            c?.cancel();
        this._cancellable = null;
        this._routeCancellable = null;
        this._ioCancellable = null;
        this._session?.abort();
        this._session = null;
        this._settings = null;
        super.destroy();
    }
});

export default class TflPanelExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._cancellable = new Gio.Cancellable();
        // Import the config file of earlier versions first, then show the indicator.
        Tfl.migrateLegacyConfig(this._settings, this._cancellable, () => {
            if (!this._cancellable || this._cancellable.is_cancelled())
                return; // Disabled in the meantime.
            this._indicator = new TflIndicator(this._settings);
            Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
        });
    }

    disable() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
    }
}
