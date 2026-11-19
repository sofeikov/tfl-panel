// Fetch the live status with the same code as the extension and print it.
// Run: gjs -m test.js

import Gio from 'gi://Gio';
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
const parsed = Tfl.parseLines(sample, ['piccadilly', 'district']);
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

// Stretches. A small Piccadilly line: two routes that share Acton Town → Cockfosters.
const ID = {
    uxbridge: '940GZZLUUXB', rayners: '940GZZLURYL', ealingCommon: '940GZZLUECM',
    acton: '940GZZLUACT', hammersmith: '940GZZLUHSD', earlsCourt: '940GZZLUECT', cockfosters: '940GZZLUCKS',
    t5: '940GZZLUHR5', hounslowWest: '940GZZLUHWT', hounslowCentral: '940GZZLUHWC',
};
const NAMES = {
    uxbridge: 'Uxbridge', rayners: 'Rayners Lane', ealingCommon: 'Ealing Common', acton: 'Acton Town',
    hammersmith: 'Hammersmith (Dist&Picc Line)', earlsCourt: "Earl's Court", cockfosters: 'Cockfosters',
    t5: 'Heathrow Terminal 5', hounslowWest: 'Hounslow West', hounslowCentral: 'Hounslow Central',
};
const ids = (...keys) => keys.map(k => ID[k]);
const route = Tfl.parseRoute({
    stopPointSequences: [{stopPoint: Object.keys(ID).map(k => ({id: ID[k], name: `${NAMES[k]} Underground Station`}))}],
    orderedLineRoutes: [
        {naptanIds: ids('uxbridge', 'rayners', 'ealingCommon', 'acton', 'hammersmith', 'earlsCourt', 'cockfosters')},
        {naptanIds: ids('t5', 'hounslowWest', 'hounslowCentral', 'acton', 'hammersmith', 'earlsCourt', 'cockfosters')},
    ],
});
check(route.names[ID.hammersmith] === 'Hammersmith', 'station name: "(… Line)" and "Underground Station" removed');
check(Tfl.stationName('Edgware Road (Circle Line) Underground Station') === 'Edgware Road', 'station name: Edgware Road');
check(Tfl.stretchStops(route, ID.earlsCourt, ID.hounslowCentral).join() ===
    ids('earlsCourt', 'hammersmith', 'acton', 'hounslowCentral').join(), 'stretch: follows the Heathrow branch, in order');
check(Tfl.stretchStops(route, ID.uxbridge, ID.hounslowCentral) === null, 'stretch: two branches is not a stretch');
const reach = Tfl.reachable(route, ID.earlsCourt);
check(reach.get(ID.hounslowCentral) === 4 && reach.get(ID.uxbridge) === 6 && !reach.has(ID.earlsCourt),
    'reachable: stations with counts, not the start');
const mine = Tfl.makeStretch(route, ID.earlsCourt, ID.hounslowCentral);
check(mine.name === "Earl's Court → Hounslow Central", 'stretch name');

const section = (...keys) => ({
    routeSectionNaptanEntrySequence: ids(...keys).map((id, ordinal) => ({ordinal, stopPoint: {id}})),
});
const picc = (...statuses) => Tfl.parseLines(
    [{id: 'piccadilly', name: 'Piccadilly', lineStatuses: statuses}], undefined, {piccadilly: [mine]})[0];
const delay = (disruption, severity = 9, description = 'Minor Delays') => ({
    statusSeverity: severity, statusSeverityDescription: description,
    reason: 'Piccadilly Line: delays.', disruption,
});
const hidden = (line, what) => check(line.level === 'good' && line.skipped?.level === 'minor', `${what}: not shown`);
const shown = (line, what) => check(line.level === 'minor' && !line.skipped, `${what}: shown`);

hidden(picc(delay({affectedRoutes: [section('rayners', 'uxbridge')]})), 'Uxbridge branch only');
hidden(picc(delay({affectedRoutes: [section('acton', 'ealingCommon', 'rayners'), section('rayners', 'ealingCommon', 'acton')]})),
    'Acton Town to Rayners Lane (only the junction is on the stretch)');
hidden(picc(delay({affectedRoutes: [], affectedStops: [{id: ID.ealingCommon}]})), 'off-stretch station (affectedStops)');
hidden(picc(delay({affectedRoutes: [section('earlsCourt', 'cockfosters')]})), 'from the end of the stretch away from it');
hidden(picc(delay({affectedRoutes: [section('hounslowCentral', 'hounslowWest', 't5')]})), 'from the other end away from it');
const heathrow = picc(delay({affectedRoutes: [section('acton', 'hounslowCentral', 'hounslowWest')]}));
shown(heathrow, 'Heathrow branch');
check(heathrow.hits.length === 1 && heathrow.hits[0].hit.join() === '2,3' && heathrow.hits[0].level === 'minor',
    'hit: the stretch stations it touches');
check(heathrow.stretches.join() === "Earl's Court → Hounslow Central", 'line knows its stretches');
shown(picc(delay({affectedRoutes: [section('earlsCourt')]})), "Earl's Court only");
shown(picc(delay({affectedRoutes: [section('acton')]})), 'Acton Town only');
shown(picc(delay({affectedRoutes: [], affectedStops: [{id: ID.hammersmith}, {id: ID.acton}]})), 'stations on the stretch (affectedStops)');
shown(picc(delay({affectedRoutes: [section('uxbridge', 'rayners', 'acton', 'earlsCourt', 'cockfosters')]})), 'whole Uxbridge-Cockfosters route');
shown(picc(delay({affectedRoutes: [], affectedStops: []})), 'no station data');
shown(picc(delay(undefined)), 'summary status without disruption');
const mixed = picc(
    delay({affectedRoutes: [section('rayners', 'uxbridge')]}, 6, 'Severe Delays'),
    delay({affectedRoutes: [section('earlsCourt')]}));
check(mixed.level === 'minor' && mixed.status === 'Minor Delays' && mixed.skipped.status === 'Severe Delays',
    'only the off-stretch status is dropped');
const free = Tfl.parseLines([{id: 'piccadilly', name: 'Piccadilly',
    lineStatuses: [delay({affectedRoutes: [section('rayners', 'uxbridge')]})]}])[0];
check(free.level === 'minor' && free.skipped === null && free.hits.length === 0, 'no stretches: every problem shows');

// Config.
check(Tfl.cleanSelection(['victoria', 'nope', 'victoria', 'district']).join() === 'victoria,district',
    'selection: unknown and repeated IDs dropped, order kept');
check(Tfl.cleanSelection(undefined).join() === Object.keys(Tfl.LINE_NAMES).join(), 'selection: default is all lines');
check(Tfl.cleanSelection([]).length === 0, 'selection: empty is allowed');
check(Tfl.parseLines(sample, ['victoria']).map(l => l.id).join() === 'victoria,district,piccadilly',
    'selected line first, then A to Z');
check(Object.keys(Tfl.LINE_NAMES).every(id => id in Tfl.LINE_COLOURS && id in Tfl.SHORT_NAMES),
    'every line has a colour and a short name');
{
    const clean = Tfl.cleanConfig({
        lines: ['piccadilly', 'district', 'central'],
        stretches: {piccadilly: [mine, {name: 'bad', stops: ['one']}], nope: [mine], district: 'bad', central: [mine]},
        wholeLine: ['central', 'nope'],
    });
    check(Object.keys(clean.stretches).join() === 'piccadilly,central' && clean.stretches.piccadilly.length === 1,
        'config: bad stretches and unknown lines dropped');
    check(clean.wholeLine.join() === 'central', 'config: whole line, unknown lines dropped');
    check(Object.keys(Tfl.activeStretches(clean)).join() === 'piccadilly', 'active: whole line switches stretches off');
    check(Object.keys(Tfl.activeStretches({...clean, lines: ['district']})).length === 0,
        'active: lines you do not follow show every problem');
    const empty = Tfl.cleanConfig(null);
    check(empty.lines.join() === Object.keys(Tfl.LINE_NAMES).join() && Object.keys(empty.stretches).length === 0 &&
        empty.wholeLine.length === 0 && empty.alerts === 'all', 'config: default');
    check(Tfl.cleanConfig({alerts: 'severe'}).alerts === 'severe', 'config: severe alert filter kept');
    check(Tfl.cleanConfig({alerts: 'nope'}).alerts === 'all', 'config: unknown alert filter gives all');

    // The top bar alert filter.
    check(Tfl.showsInPanel('minor', 'all') && Tfl.showsInPanel('severe', 'all'), 'alerts all: minor and severe show');
    check(!Tfl.showsInPanel('minor', 'severe') && Tfl.showsInPanel('severe', 'severe'),
        'alerts severe: only severe shows');
    check(!Tfl.showsInPanel('good', 'all') && !Tfl.showsInPanel('good', 'severe'), 'alerts: good service never shows');
    check(Tfl.showsInPanel('minor'), 'alerts: default is all');
    check(Tfl.showsInPanel(parsed[1].level, 'severe'), 'alerts severe: minor delays + part closure still shows');
    check(Tfl.ALERT_FILTERS[Tfl.DEFAULT_ALERTS] !== undefined, 'alerts: default is a known filter');

    // Config in GSettings: compile the schema into a temp folder and use a memory backend.
    const schemaDir = GLib.dir_make_tmp('tfl-schema-XXXXXX');
    const schemaFile = GLib.build_filenamev([Gio.File.new_for_uri(import.meta.url).get_parent().get_path(),
        'extension', 'schemas', `${Tfl.SETTINGS_SCHEMA}.gschema.xml`]);
    GLib.spawn_command_line_sync(`cp ${GLib.shell_quote(schemaFile)} ${GLib.shell_quote(schemaDir)}`);
    GLib.spawn_command_line_sync(`glib-compile-schemas ${GLib.shell_quote(schemaDir)}`);
    const source = Gio.SettingsSchemaSource.new_from_directory(schemaDir, Gio.SettingsSchemaSource.get_default(), false);
    const newSettings = () => new Gio.Settings({
        settings_schema: source.lookup(Tfl.SETTINGS_SCHEMA, false),
        backend: Gio.memory_settings_backend_new(),
    });

    let settings = newSettings();
    check(Tfl.loadConfig(settings).lines.join() === Object.keys(Tfl.LINE_NAMES).join(), 'settings: default lines are all');
    check(Tfl.loadConfig(settings).alerts === 'all', 'settings: default alerts');
    Tfl.saveConfig({...clean, lines: ['northern', 'piccadilly']}, settings);
    const loaded = Tfl.loadConfig(settings);
    check(loaded.lines.join() === 'northern,piccadilly' && loaded.stretches.piccadilly[0].stops.join() === mine.stops.join(),
        'settings: saved and loaded');
    Tfl.saveConfig({...clean, alerts: 'severe'}, settings);
    check(Tfl.loadConfig(settings).alerts === 'severe', 'settings: alert filter saved and loaded');
    settings.set_string('stretches', 'not json');
    check(Object.keys(Tfl.loadConfig(settings).stretches).length === 0, 'settings: broken stretches give none');

    // Import of the config file of earlier versions.
    settings = newSettings();
    check(!Tfl.applyLegacyConfig(settings, 'not json'), 'migrate: broken text is not imported');
    const [, file] = GLib.file_open_tmp('tfl-config-XXXXXX');
    GLib.file_set_contents(file, JSON.stringify({lines: ['victoria'], alerts: 'severe', wholeLine: []}));
    const migrateLoop = new GLib.MainLoop(null, false);
    const migrate = () => {
        let result = null;
        Tfl.migrateLegacyConfig(settings, null, imported => {
            result = imported;
            migrateLoop.quit();
        }, file);
        migrateLoop.run();
        return result;
    };
    check(migrate() === true, 'migrate: legacy file imported');
    const migrated = Tfl.loadConfig(settings);
    check(migrated.lines.join() === 'victoria' && migrated.alerts === 'severe', 'migrate: values kept');
    check(!GLib.file_test(file, GLib.FileTest.EXISTS) && GLib.file_test(`${file}.migrated`, GLib.FileTest.EXISTS),
        'migrate: file renamed');
    check(migrate() === false, 'migrate: nothing to import twice');
    GLib.unlink(`${file}.migrated`);
}

// Live fetch: the status, and the Piccadilly stations for an example stretch.
const loop = new GLib.MainLoop(null, false);
let exitCode = 0;
const config = Tfl.cleanConfig(null);
const session = Tfl.newSession();
Tfl.fetchLines(session, null, config, result => {
    if (result.error) {
        printerr(result.error);
        exitCode = 1;
    } else {
        for (const l of result.lines) {
            const pin = config.lines.includes(l.id) ? '*' : ' ';
            print(`${pin} ${l.name.padEnd(20)} ${l.level.padEnd(7)} ${l.status}`);
            for (const r of l.reasons)
                print(`      ${r}`);
            if (l.skipped)
                print(`      not on your stretches: ${l.skipped.status}`);
        }
    }
    Tfl.fetchRoute(session, 'piccadilly', null, answer => {
        if (answer.error) {
            printerr(answer.error);
            exitCode = 1;
        } else {
            const s = Tfl.makeStretch(answer.route, ID.earlsCourt, ID.hounslowCentral);
            if (!s) {
                printerr("FAIL: no live stretch Earl's Court → Hounslow Central");
                exitCode = 1;
            } else {
                print(`\nExample stretch ${s.name}: ${s.stops.map(id => answer.route.names[id]).join(', ')}`);
            }
        }
        loop.quit();
    });
});
loop.run();
System.exit(exitCode);
