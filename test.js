// Fetch the live status with the same code as the extension and print it.
// Run: gjs -m test.js

import GLib from 'gi://GLib';
import System from 'system';
import * as Tfl from './extension/tfl.js';

// Parser check with a fixed answer.
const sample = [
    {id: 'victoria', name: 'Victoria', lineStatuses: [{statusSeverity: 10, statusSeverityDescription: 'Good Service'}]},
    {id: 'district', name: 'District', lineStatuses: [
        {statusSeverity: 9, statusSeverityDescription: 'Minor Delays', reason: 'District Line: Minor delays due to train cancellations. '},
        {statusSeverity: 5, statusSeverityDescription: 'Part Closure', reason: 'DISTRICT LINE: No service between Earl\'s Court and Wimbledon.'},
    ]},
    {id: 'piccadilly', name: 'Piccadilly', lineStatuses: [{statusSeverity: 10, statusSeverityDescription: 'Good Service'}]},
];
const parsed = Tfl.parseLines(sample);
const check = (ok, what) => {
    if (!ok) {
        printerr(`FAIL: ${what}`);
        System.exit(1);
    }
};
check(parsed.map(l => l.id).join() === 'piccadilly,district,victoria', 'pinned lines first');
check(parsed[1].level === 'severe', 'worst status wins');
check(parsed[1].status === 'Minor Delays, Part Closure', 'statuses joined');
check(parsed[1].reasons[0] === 'Minor delays due to train cancellations.', 'line prefix removed');
check(parsed[1].reasons[1] === 'No service between Earl\'s Court and Wimbledon.', 'upper-case prefix removed');

// Piccadilly: a problem only on the Uxbridge branch is not shown.
const ID = {
    uxbridge: '940GZZLUUXB', rayners: '940GZZLURYL', ealingCommon: '940GZZLUECM',
    acton: '940GZZLUACT', hounslowWest: '940GZZLUHWT', earlsCourt: '940GZZLUECT', cockfosters: '940GZZLUCKS',
};
const route = (...stops) => ({
    routeSectionNaptanEntrySequence: stops.map((id, ordinal) => ({ordinal, stopPoint: {id}})),
});
const picc = (...statuses) => Tfl.parseLines([{id: 'piccadilly', name: 'Piccadilly', lineStatuses: statuses}])[0];
const delay = (disruption, severity = 9, description = 'Minor Delays') => ({
    statusSeverity: severity, statusSeverityDescription: description,
    reason: 'Piccadilly Line: delays.', disruption,
});

check(picc(delay({affectedRoutes: [route(ID.rayners, ID.uxbridge)]})).level === 'good',
    'Uxbridge branch only: hidden');
check(picc(delay({affectedRoutes: [route(ID.acton, ID.ealingCommon, ID.rayners), route(ID.rayners, ID.ealingCommon, ID.acton)]})).level === 'good',
    'Acton Town to Rayners Lane: hidden');
check(picc(delay({affectedRoutes: [], affectedStops: [{id: ID.ealingCommon}]})).level === 'good',
    'Uxbridge branch station only (affectedStops): hidden');
check(picc(delay({affectedRoutes: [route(ID.acton, ID.hounslowWest)]})).level === 'minor',
    'Heathrow branch: shown');
check(picc(delay({affectedRoutes: [route(ID.earlsCourt)]})).level === 'minor',
    'central section: shown');
check(picc(delay({affectedRoutes: [route(ID.acton)]})).level === 'minor',
    'Acton Town only: shown');
check(picc(delay({affectedRoutes: [route(ID.uxbridge, ID.rayners, ID.acton, ID.earlsCourt, ID.cockfosters)]})).level === 'minor',
    'whole Uxbridge-Cockfosters route: shown');
check(picc(delay({affectedRoutes: [route(ID.rayners, ID.uxbridge), route(ID.acton, ID.hounslowWest)]})).level === 'minor',
    'Uxbridge and Heathrow branches: shown');
check(picc(delay({affectedRoutes: [], affectedStops: []})).level === 'minor',
    'no station data: shown');
check(picc(delay(undefined)).level === 'minor',
    'summary status without disruption: shown');
const mixed = picc(
    delay({affectedRoutes: [route(ID.rayners, ID.uxbridge)]}, 6, 'Severe Delays'),
    delay({affectedRoutes: [route(ID.earlsCourt)]}));
check(mixed.level === 'minor' && mixed.status === 'Minor Delays', 'only the Uxbridge status is dropped');

// Line selection.
check(Tfl.cleanSelection(['victoria', 'nope', 'victoria', 'district']).join() === 'victoria,district',
    'selection: unknown and repeated IDs dropped, order kept');
check(Tfl.cleanSelection(undefined).join() === 'piccadilly,district', 'selection: default when missing');
check(Tfl.cleanSelection([]).length === 0, 'selection: empty is allowed');
check(Tfl.parseLines(sample, ['victoria']).map(l => l.id).join() === 'victoria,district,piccadilly',
    'selected line first, then A to Z');
check(Object.keys(Tfl.LINE_NAMES).every(id => id in Tfl.LINE_COLOURS && id in Tfl.SHORT_NAMES),
    'every line has a colour and a short name');
{
    const [, file] = GLib.file_open_tmp('tfl-config-XXXXXX');
    Tfl.saveSelection(['northern', 'central'], file);
    check(Tfl.loadSelection(file).join() === 'northern,central', 'selection: saved and loaded');
    GLib.file_set_contents(file, 'not json');
    check(Tfl.loadSelection(file).join() === 'piccadilly,district', 'selection: broken file gives default');
    GLib.unlink(file);
    check(Tfl.loadSelection(file).join() === 'piccadilly,district', 'selection: missing file gives default');
}

// Live fetch.
const loop = new GLib.MainLoop(null, false);
let exitCode = 0;
Tfl.fetchLines(Tfl.newSession(), null, result => {
    if (result.error) {
        printerr(result.error);
        exitCode = 1;
    } else {
        for (const l of result.lines) {
            const pin = Tfl.loadSelection().includes(l.id) ? '*' : ' ';
            print(`${pin} ${l.name.padEnd(20)} ${l.level.padEnd(7)} ${l.status}`);
            for (const r of l.reasons)
                print(`      ${r}`);
        }
    }
    loop.quit();
});
loop.run();
System.exit(exitCode);
