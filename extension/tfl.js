// TfL data: fetch and parse the tube line status. No GNOME Shell imports here,
// so that test.js can run this file with plain gjs.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

export const STATUS_URL = 'https://api.tfl.gov.uk/Line/Mode/tube/Status';
export const PAGE_URL = 'https://tfl.gov.uk/tube-dlr-overground/status/';

// The lines shown by default. The user can change them in the menu (see config below).
// Selected lines come first in the menu and show in the top bar.
export const DEFAULT_LINES = ['piccadilly', 'district'];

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

// The chosen lines are saved in ~/.config/tfl-panel/config.json as {"lines": [...]}.
// A missing or broken file means the default lines.
export const CONFIG_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'tfl-panel', 'config.json']);

// Keep known line IDs only, once each. Anything else gives the default lines.
export function cleanSelection(ids) {
    if (!Array.isArray(ids))
        return [...DEFAULT_LINES];
    return [...new Set(ids.filter(id => id in LINE_NAMES))];
}

export function loadSelection(file = CONFIG_FILE) {
    try {
        const [ok, bytes] = GLib.file_get_contents(file);
        if (ok)
            return cleanSelection(JSON.parse(new TextDecoder().decode(bytes)).lines);
    } catch (e) {
        // No config yet.
    }
    return [...DEFAULT_LINES];
}

export function saveSelection(ids, file = CONFIG_FILE) {
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(file), 0o755);
        GLib.file_set_contents(file, `${JSON.stringify({lines: ids}, null, 2)}\n`);
    } catch (e) {
        console.warn(`TfL Panel: cannot save ${file}: ${e.message}`);
    }
}

// Branches you do not care about. A disruption on such a line is not shown when all the
// stations it affects are on the branch (the junction station may be in the list too).
// Station IDs are from https://api.tfl.gov.uk/Line/piccadilly/Route/Sequence/outbound.
export const IGNORED_BRANCHES = {
    piccadilly: {
        name: 'Uxbridge branch',
        junction: '940GZZLUACT', // Acton Town
        stops: new Set([
            '940GZZLUECM', // Ealing Common
            '940GZZLUNEN', // North Ealing
            '940GZZLUPKR', // Park Royal
            '940GZZLUALP', // Alperton
            '940GZZLUSUT', // Sudbury Town
            '940GZZLUSUH', // Sudbury Hill
            '940GZZLUSHH', // South Harrow
            '940GZZLURYL', // Rayners Lane
            '940GZZLUEAE', // Eastcote
            '940GZZLURSM', // Ruislip Manor
            '940GZZLURSP', // Ruislip
            '940GZZLUICK', // Ickenham
            '940GZZLUHGD', // Hillingdon
            '940GZZLUUXB', // Uxbridge
        ]),
    },
};

// TfL status severity → level.
// good: 10 Good Service, 18 No Issues, 19 Information.
// severe: 1 Closed, 2 Suspended, 3 Part Suspended, 4 Planned Closure, 5 Part Closure,
//         6 Severe Delays, 8 Bus Service, 11 Part Closed, 16 Not Running, 20 Service Closed.
// minor: everything else (9 Minor Delays, 7 Reduced Service, 14 Change of frequency, ...).
const GOOD = new Set([10, 18, 19]);
const SEVERE = new Set([1, 2, 3, 4, 5, 6, 8, 11, 16, 20]);
const LEVEL_RANK = {good: 0, minor: 1, severe: 2};

export function level(severity) {
    if (GOOD.has(severity))
        return 'good';
    if (SEVERE.has(severity))
        return 'severe';
    return 'minor';
}

// "District Line: Minor delays due to ..." → "Minor delays due to ...".
function cleanReason(reason, lineName) {
    let text = reason.trim().replace(/\s+/g, ' ');
    const prefix = new RegExp(`^${lineName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( line)?:\\s*`, 'i');
    return text.replace(prefix, '');
}

// True when the stations are on the branch only (plus maybe the junction).
function onBranchOnly(stopIds, branch) {
    const ids = stopIds.filter(Boolean);
    return ids.some(id => branch.stops.has(id)) &&
        ids.every(id => branch.stops.has(id) || id === branch.junction);
}

// True when a status affects only an ignored branch. This needs the detailed status
// (?detail=true). Without station data the status is kept, so that no problem is missed.
export function onIgnoredBranchOnly(status, branch) {
    const disruption = status.disruption;
    if (!disruption)
        return false;
    const routes = disruption.affectedRoutes ?? [];
    if (routes.length > 0) {
        return routes.every(r => onBranchOnly(
            (r.routeSectionNaptanEntrySequence ?? []).map(e => e.stopPoint?.id), branch));
    }
    const stops = disruption.affectedStops ?? [];
    return stops.length > 0 && onBranchOnly(stops.map(s => s.id), branch);
}

// The statuses that matter: a status that affects only an ignored branch is dropped.
// With no status left, the line has good service.
function relevantStatuses(line) {
    const statuses = line.lineStatuses ?? [];
    const branch = IGNORED_BRANCHES[line.id];
    if (!branch)
        return statuses;
    const kept = statuses.filter(s => !onIgnoredBranchOnly(s, branch));
    if (kept.length === 0)
        return [{statusSeverity: 10, statusSeverityDescription: 'Good Service'}];
    return kept;
}

// Selected lines first (in the order of the selection), then A to Z.
export function sortLines(lines, selected = DEFAULT_LINES) {
    const rank = id => {
        const i = selected.indexOf(id);
        return i === -1 ? selected.length : i;
    };
    return lines.sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
}

// The API answer → [{id, name, level, status, reasons}], selected lines first, then A to Z.
// A line can have more than one status, for example "Part Closure" and "Minor Delays".
export function parseLines(json, selected = DEFAULT_LINES) {
    const lines = json.map(line => {
        const statuses = relevantStatuses(line);
        const descriptions = [...new Set(statuses.map(s => s.statusSeverityDescription))];
        const reasons = [...new Set(statuses
            .map(s => s.reason)
            .filter(Boolean)
            .map(r => cleanReason(r, line.name)))];
        const worst = statuses
            .map(s => level(s.statusSeverity))
            .reduce((a, b) => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a), 'good');
        return {
            id: line.id,
            name: line.name,
            level: worst,
            status: descriptions.join(', ') || 'Unknown',
            reasons,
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
// {lines, raw} on success, {error} on failure, {cancelled: true} when cancelled.
// `raw` is the API answer as JSON text, for the cache.
//
// 1. The status of all lines, without station data (small answer).
// 2. For each line with an ignored branch and a problem: its status with station data.
//    If this fails, the line keeps the status from step 1, so that the problem shows.
export function fetchLines(session, cancellable, callback) {
    getJson(session, STATUS_URL, cancellable, summary => {
        if (!summary.json) {
            callback(summary);
            return;
        }
        const json = summary.json;
        const toDetail = json.filter(line => IGNORED_BRANCHES[line.id] &&
            (line.lineStatuses ?? []).some(s => level(s.statusSeverity) !== 'good'));

        const finish = () => {
            try {
                callback({lines: parseLines(json), raw: JSON.stringify(json)});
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

export function detailUrl(lineId) {
    return `https://api.tfl.gov.uk/Line/${lineId}/Status?detail=true`;
}

export function newSession() {
    return new Soup.Session({timeout: 20, user_agent: 'tfl-panel-gnome-extension'});
}
