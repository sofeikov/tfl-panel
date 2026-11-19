// TfL data: fetch and parse the tube line status. No GNOME Shell imports here,
// so that test.js can run this file with plain gjs.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

export const STATUS_URL = 'https://api.tfl.gov.uk/Line/Mode/tube/Status';
export const PAGE_URL = 'https://tfl.gov.uk/tube-dlr-overground/status/';

// The lines shown by default: all of them (see LINE_NAMES). The user can change them in the
// menu (see config below). Selected lines come first in the menu and show in the top bar.
export const DEFAULT_LINES = ['bakerloo', 'central', 'circle', 'district', 'hammersmith-city', 'jubilee',
    'metropolitan', 'northern', 'piccadilly', 'victoria', 'waterloo-city'];

// TfL line colours.
export const LINE_COLOURS = {
    'bakerloo': '#B36305',
    'central': '#E32017',
    'circle': '#FFD300',
    'district': '#00782A',
    'hammersmith-city': '#F3A9BB',
    'jubilee': '#A0A5A9',
    'metropolitan': '#9B0056',
    'northern': '#000000',
    'piccadilly': '#003688',
    'victoria': '#0098D4',
    'waterloo-city': '#95CDBA',
};

// All tube lines, in the order of the line picker.
export const LINE_NAMES = {
    'bakerloo': 'Bakerloo',
    'central': 'Central',
    'circle': 'Circle',
    'district': 'District',
    'hammersmith-city': 'Hammersmith & City',
    'jubilee': 'Jubilee',
    'metropolitan': 'Metropolitan',
    'northern': 'Northern',
    'piccadilly': 'Piccadilly',
    'victoria': 'Victoria',
    'waterloo-city': 'Waterloo & City',
};

// Short names for the top bar.
export const SHORT_NAMES = {
    'bakerloo': 'Bak',
    'central': 'Cen',
    'circle': 'Cir',
    'district': 'Dist',
    'hammersmith-city': 'H&C',
    'jubilee': 'Jub',
    'metropolitan': 'Met',
    'northern': 'Nor',
    'piccadilly': 'Picc',
    'victoria': 'Vic',
    'waterloo-city': 'W&C',
};

// Lines whose colour is too light for white text.
export const DARK_TEXT = new Set(['circle', 'hammersmith-city', 'waterloo-city', 'jubilee']);

// The config is kept in GSettings (schema org.gnome.shell.extensions.tfl-panel), as a plain
// object:
//   {lines: ["piccadilly", "district", ...],
//    stretches: {"piccadilly": [{"name": "Earl's Court → Hounslow Central", "stops": ["940GZZLUECT", ...]}]},
//    wholeLine: [],
//    alerts: "all"}
// lines: the chosen lines, in the order of the top bar.
// stretches: per line, the parts of the line you ride. With stretches, a problem on that line
//   shows only when it touches one of them. Stops are station IDs, in order, ends included.
//   Stored as JSON text in the `stretches` key.
// wholeLine: lines whose stretches are kept but switched off (key `whole-line`).
// alerts: which problems on your lines show in the top bar. "all" (default) or "severe"
//   (severe delays, suspensions and closures only). The menu always shows everything.
// A missing or broken value means the default lines, no stretches and all alerts.
export const SETTINGS_SCHEMA = 'org.gnome.shell.extensions.tfl-panel';

// Versions up to now saved the config in this file. See migrateLegacyConfig.
export const LEGACY_CONFIG_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'tfl-panel', 'config.json']);

// The alert filters for the top bar: ID → label. See `alerts` in the config above.
export const ALERT_FILTERS = {
    all: 'All alerts',
    severe: 'Severe & closures',
};
export const DEFAULT_ALERTS = 'all';

// Keep known line IDs only, once each. Anything else gives the default lines.
export function cleanSelection(ids) {
    if (!Array.isArray(ids))
        return [...DEFAULT_LINES];
    return [...new Set(ids.filter(id => id in LINE_NAMES))];
}

function isStretch(s) {
    return typeof s?.name === 'string' && Array.isArray(s.stops) && s.stops.length >= 2 &&
        s.stops.every(id => typeof id === 'string');
}

export function cleanConfig(json) {
    const stretches = {};
    for (const [id, list] of Object.entries(json?.stretches ?? {})) {
        const kept = Array.isArray(list) && id in LINE_NAMES ? list.filter(isStretch) : [];
        if (kept.length)
            stretches[id] = kept.map(s => ({name: s.name, stops: [...s.stops]}));
    }
    const wholeLine = Array.isArray(json?.wholeLine) ? [...new Set(json.wholeLine.filter(id => id in LINE_NAMES))] : [];
    const alerts = json?.alerts in ALERT_FILTERS ? json.alerts : DEFAULT_ALERTS;
    return {lines: cleanSelection(json?.lines), stretches, wholeLine, alerts};
}

function parseJson(text) {
    try {
        return JSON.parse(text);
    } catch (e) {
        return null;
    }
}

// Read the config from a Gio.Settings.
export function loadConfig(settings) {
    return cleanConfig({
        lines: settings.get_strv('lines'),
        stretches: parseJson(settings.get_string('stretches')),
        wholeLine: settings.get_strv('whole-line'),
        alerts: settings.get_string('alerts'),
    });
}

export function saveConfig(config, settings) {
    const clean = cleanConfig(config);
    settings.set_strv('lines', clean.lines);
    settings.set_string('stretches', JSON.stringify(clean.stretches));
    settings.set_strv('whole-line', clean.wholeLine);
    settings.set_string('alerts', clean.alerts);
}

// Earlier versions saved the config in ~/.config/tfl-panel/config.json. Copy a config file's text
// into the settings. Returns true when it was valid JSON and was imported.
export function applyLegacyConfig(settings, text) {
    const json = parseJson(text);
    if (json)
        saveConfig(cleanConfig(json), settings);
    return !!json;
}

// Import the file once without blocking the shell, then rename it to config.json.migrated so
// that it is not read again. done(imported) is always called, also when there is no file.
export function migrateLegacyConfig(settings, cancellable, done, path = LEGACY_CONFIG_FILE) {
    Gio.File.new_for_path(path).load_contents_async(cancellable, (file, res) => {
        let imported;
        try {
            const [, bytes] = file.load_contents_finish(res);
            imported = applyLegacyConfig(settings, new TextDecoder().decode(bytes));
        } catch (e) {
            done(false); // No legacy file, or cancelled.
            return;
        }
        file.move_async(Gio.File.new_for_path(`${path}.migrated`), Gio.FileCopyFlags.OVERWRITE,
            GLib.PRIORITY_DEFAULT, null, null, (f, moveRes) => {
                try {
                    f.move_finish(moveRes);
                } catch (e) {
                    console.warn(`TfL Panel: cannot rename ${path}: ${e.message}`);
                }
                done(imported);
            });
    });
}

// The stretches that filter problems: chosen lines with stretches, not switched to whole line.
// Line ID → [stretch]. Lines you do not follow always show every problem.
export function activeStretches(config) {
    const active = {};
    for (const id of config.lines) {
        if (config.stretches[id]?.length && !config.wholeLine.includes(id))
            active[id] = config.stretches[id];
    }
    return active;
}

// --- Line routes, for picking a stretch -------------------------------------------------

export function routeUrl(lineId) {
    return `https://api.tfl.gov.uk/Line/${lineId}/Route/Sequence/outbound`;
}

// "Edgware Road (Circle Line) Underground Station" → "Edgware Road".
export function stationName(name) {
    return name.replace(/\s*\([^)]*\)/g, '').replace(/\s+Underground Station$/i, '').trim();
}

// The route answer → {names: {id: name}, routes: [[id, ...]], stations: [id, ...]}.
// routes: every end-to-end route of the line, for example Uxbridge → Cockfosters.
export function parseRoute(json) {
    const names = {};
    for (const sequence of json.stopPointSequences ?? []) {
        for (const stop of sequence.stopPoint ?? [])
            names[stop.id] = stationName(stop.name ?? stop.id);
    }
    const routes = (json.orderedLineRoutes ?? [])
        .map(r => (r.naptanIds ?? []).filter(id => id in names))
        .filter(r => r.length >= 2);
    const stations = [...new Set(routes.flat())];
    return {names, routes, stations};
}

// The stations from `from` to `to`, ends included, along one route of the line.
// The shortest one when routes differ. null when no route has both stations.
export function stretchStops(route, from, to) {
    let best = null;
    for (const r of route.routes) {
        const i = r.indexOf(from);
        const j = r.indexOf(to);
        if (i < 0 || j < 0 || i === j)
            continue;
        const stops = i < j ? r.slice(i, j + 1) : r.slice(j, i + 1).reverse();
        if (!best || stops.length < best.length)
            best = stops;
    }
    return best;
}

// The stations you can end a stretch at, from `from`: station ID → number of stations.
export function reachable(route, from) {
    const result = new Map();
    for (const id of route.stations) {
        const stops = id === from ? null : stretchStops(route, from, id);
        if (stops)
            result.set(id, stops.length);
    }
    return result;
}

export function makeStretch(route, from, to) {
    const stops = stretchStops(route, from, to);
    if (!stops)
        return null;
    return {name: `${route.names[from]} → ${route.names[to]}`, stops};
}

// --- Status -----------------------------------------------------------------------------

// TfL status severity → level.
// good: 10 Good Service, 18 No Issues, 19 Information.
// severe: 1 Closed, 2 Suspended, 3 Part Suspended, 4 Planned Closure, 5 Part Closure,
//         6 Severe Delays, 8 Bus Service, 11 Part Closed, 16 Not Running, 20 Service Closed.
// minor: everything else (9 Minor Delays, 7 Reduced Service, 14 Change of frequency, ...).
const GOOD = new Set([10, 18, 19]);
const SEVERE = new Set([1, 2, 3, 4, 5, 6, 8, 11, 16, 20]);
const LEVEL_RANK = {good: 0, minor: 1, severe: 2};
const GOOD_SERVICE = {statusSeverity: 10, statusSeverityDescription: 'Good Service'};

export function level(severity) {
    if (GOOD.has(severity))
        return 'good';
    if (SEVERE.has(severity))
        return 'severe';
    return 'minor';
}

// Whether a line with this level shows in the top bar with this alert filter.
// A line with "Minor Delays" and "Part Closure" has level severe, so it shows with both filters.
export function showsInPanel(lineLevel, alerts = DEFAULT_ALERTS) {
    if (lineLevel === 'good')
        return false;
    return alerts === 'severe' ? lineLevel === 'severe' : true;
}

function worst(levels) {
    return levels.reduce((a, b) => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a), 'good');
}

// "District Line: Minor delays due to ..." → "Minor delays due to ...".
function cleanReason(reason, lineName) {
    let text = reason.trim().replace(/\s+/g, ' ');
    const prefix = new RegExp(`^${lineName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( line)?:\\s*`, 'i');
    return text.replace(prefix, '');
}

// The parts of the line a status affects: lists of station IDs. This needs the detailed
// status (?detail=true). null when the status has no station data.
function affectedSections(status) {
    const disruption = status.disruption;
    if (!disruption)
        return null;
    const routes = (disruption.affectedRoutes ?? [])
        .map(r => (r.routeSectionNaptanEntrySequence ?? []).map(e => e.stopPoint?.id).filter(Boolean))
        .filter(ids => ids.length > 0);
    if (routes.length > 0)
        return routes;
    const stops = (disruption.affectedStops ?? []).map(s => s.id).filter(Boolean);
    return stops.length > 0 ? [stops] : null;
}

// The places (indexes in stretch.stops) where a part of the line touches the stretch.
// It touches when it has two or more of the stretch's stations, or when all its stations are
// on the stretch. So a problem from Acton Town to Uxbridge does not touch Earl's Court →
// Hounslow Central, although Acton Town is on both: the trains on the stretch still run.
function touches(section, stretch) {
    const hit = new Set();
    let all = true;
    for (const id of section) {
        const i = stretch.stops.indexOf(id);
        if (i < 0)
            all = false;
        else
            hit.add(i);
    }
    return hit.size >= 2 || (all && hit.size > 0) ? hit : new Set();
}

// One status against the stretches: {shown, hits: [{stretch, stops: Set of indexes}]}.
// A status without station data is shown, so that no problem is missed.
function checkStatus(status, stretches) {
    const sections = affectedSections(status);
    if (!sections)
        return {shown: true, hits: []};
    const hits = [];
    for (const stretch of stretches) {
        const stops = new Set();
        for (const section of sections)
            touches(section, stretch).forEach(i => stops.add(i));
        if (stops.size > 0)
            hits.push({stretch, stops});
    }
    return {shown: hits.length > 0, hits};
}

function summary(statuses, lineName) {
    return {
        level: worst(statuses.map(s => level(s.statusSeverity))),
        status: [...new Set(statuses.map(s => s.statusSeverityDescription))].join(', ') || 'Unknown',
        reasons: [...new Set(statuses
            .map(s => s.reason)
            .filter(Boolean)
            .map(r => cleanReason(r, lineName)))],
    };
}

// Selected lines first (in the order of the selection), then A to Z.
export function sortLines(lines, selected = DEFAULT_LINES) {
    const rank = id => {
        const i = selected.indexOf(id);
        return i === -1 ? selected.length : i;
    };
    return lines.sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
}

// The API answer → [{id, name, level, status, reasons, stretches, hits, skipped}],
// selected lines first, then A to Z. A line can have more than one status, for example
// "Part Closure" and "Minor Delays".
// stretches (line ID → [stretch], see activeStretches): problems that miss all the stretches
// of their line do not count. They are in `skipped` ({level, status, reasons} or null).
// hits: per stretch with a problem, {name, stops, hit: [index, ...], level}.
export function parseLines(json, selected = DEFAULT_LINES, stretches = {}) {
    const lines = json.map(line => {
        const statuses = line.lineStatuses ?? [];
        const own = stretches[line.id] ?? [];
        const shown = [];
        const skipped = [];
        const hits = new Map(); // stretch → {name, stops, hit: Set, level}
        for (const status of statuses) {
            if (own.length === 0 || level(status.statusSeverity) === 'good') {
                shown.push(status);
                continue;
            }
            const check = checkStatus(status, own);
            (check.shown ? shown : skipped).push(status);
            for (const {stretch, stops} of check.hits) {
                const entry = hits.get(stretch) ??
                    {name: stretch.name, stops: stretch.stops, hit: new Set(), level: 'good'};
                stops.forEach(i => entry.hit.add(i));
                entry.level = worst([entry.level, level(status.statusSeverity)]);
                hits.set(stretch, entry);
            }
        }
        return {
            id: line.id,
            name: line.name,
            ...summary(shown.length ? shown : [GOOD_SERVICE], line.name),
            stretches: own.map(s => s.name),
            hits: [...hits.values()].map(h => ({...h, hit: [...h.hit].sort((a, b) => a - b)})),
            skipped: skipped.length ? summary(skipped, line.name) : null,
        };
    });
    return sortLines(lines, selected);
}

// GET a URL and parse the JSON. Calls back with {json} or {error} or {cancelled: true}.
function getJson(session, url, cancellable, callback) {
    const message = Soup.Message.new('GET', url);
    session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
        let bytes;
        try {
            bytes = s.send_and_read_finish(res);
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                callback({cancelled: true});
            else
                callback({error: e.message});
            return;
        }
        const code = message.get_status();
        if (code !== Soup.Status.OK) {
            callback({error: `TfL API: HTTP ${code}`});
            return;
        }
        try {
            callback({json: JSON.parse(new TextDecoder().decode(bytes.get_data()))});
        } catch (e) {
            callback({error: `TfL API: bad answer (${e.message})`});
        }
    });
}

// GET the status. Calls back with one object:
// {lines, json, raw} on success, {error} on failure, {cancelled: true} when cancelled.
// `json` is the API answer (to filter again when the config changes), `raw` the same as
// JSON text, for the cache. `config`: see loadConfig.
//
// 1. The status of all lines, without station data (small answer).
// 2. For each line with stretches and a problem: its status with station data.
//    If this fails, the line keeps the status from step 1, so that the problem shows.
export function fetchLines(session, cancellable, config, callback) {
    const stretches = activeStretches(config);
    getJson(session, STATUS_URL, cancellable, summary => {
        if (!summary.json) {
            callback(summary);
            return;
        }
        const json = summary.json;
        const toDetail = json.filter(line => stretches[line.id] &&
            (line.lineStatuses ?? []).some(s => level(s.statusSeverity) !== 'good'));

        const finish = () => {
            try {
                callback({lines: parseLines(json, config.lines, stretches), json, raw: JSON.stringify(json)});
            } catch (e) {
                callback({error: `TfL API: bad answer (${e.message})`});
            }
        };
        const next = i => {
            if (i >= toDetail.length) {
                finish();
                return;
            }
            const line = toDetail[i];
            getJson(session, detailUrl(line.id), cancellable, detail => {
                if (detail.cancelled) {
                    callback(detail);
                    return;
                }
                const detailed = Array.isArray(detail.json) ? detail.json.find(l => l.id === line.id) : null;
                if (detailed)
                    json[json.indexOf(line)] = detailed;
                else
                    console.warn(`TfL Panel: no station data for ${line.id}: ${detail.error ?? 'bad answer'}`);
                next(i + 1);
            });
        };
        next(0);
    });
}

// GET the stations and routes of a line. Calls back with {route} (see parseRoute),
// {error} or {cancelled: true}.
export function fetchRoute(session, lineId, cancellable, callback) {
    getJson(session, routeUrl(lineId), cancellable, answer => {
        if (!answer.json) {
            callback(answer);
            return;
        }
        const route = parseRoute(answer.json);
        callback(route.routes.length ? {route} : {error: 'TfL API: no stations for this line'});
    });
}

export function detailUrl(lineId) {
    return `https://api.tfl.gov.uk/Line/${lineId}/Status?detail=true`;
}

export function newSession() {
    return new Soup.Session({timeout: 20, user_agent: 'tfl-panel-gnome-extension'});
}
