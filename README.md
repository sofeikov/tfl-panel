# TfL Panel

GNOME Shell extension. It shows the London Underground line status in the top bar. It follows all 11 tube lines by default; you can choose which lines to follow.

## What it shows

Lines with good service are not shown.

- Top bar: a pill in the line colour for each chosen line with a problem, then its status. Amber ! = minor problems, red ✕ = severe problems (severe delays, suspension, closure). `+N` = N other lines have problems. The colour of `+N` is the worst of these lines. With no problems on any line, only a grey "TfL" shows. You can limit the problems on your lines to severe ones only, see "Choosing the alert level".
- Menu: only the lines with problems, chosen lines first (in bold). Each line has its colour, its status, and the TfL reason text. With no problems on any line, the menu says "No disruptions on the tube". With no problems on your lines, it says "Your lines are clear" (or "Your stretches are clear").
- Stretches: for a chosen line you can watch only the parts you ride, for example Earl's Court → Hounslow Central on the Piccadilly line. Then a problem on that line counts only when it touches one of your stretches. See "Choosing stretches".
- "Open TfL status page" opens https://tfl.gov.uk/tube-dlr-overground/status/.

## Data

- Source: the public TfL Unified API, `https://api.tfl.gov.uk/Line/Mode/tube/Status`. No API key is needed.
- A line can have more than one status, for example "Part Closure, Minor Delays". The worst one sets the colour.
- Severity groups: `level()` in `extension/tfl.js`.
- Stretches need station data. The plain status answer has none, so when a line with stretches has a problem, the extension also gets `https://api.tfl.gov.uk/Line/<line>/Status?detail=true`. If that request fails, or a status has no station data, the problem is shown.
- The stations of a line, for adding a stretch: `https://api.tfl.gov.uk/Line/<line>/Route/Sequence/outbound`. The extension gets them when you click **Add stretch**.
- Chosen lines: see "Choosing lines". Default: `DEFAULT_LINES` in `extension/tfl.js`. Short top-bar names: `SHORT_NAMES`.

## Choosing lines

Open the menu and click **Lines: …** at the bottom. It opens a grid with the 11 tube lines. A click on a line turns it on (line colour) or off. It takes effect at once and the menu stays open, so you can change several lines. The row is closed by default, so it stays out of the way.

The choice is saved in GSettings (schema `org.gnome.shell.extensions.tfl-panel`, key `lines`), for example `['piccadilly', 'district']`. The order is the order of the pills in the top bar. A missing or broken value means the default lines and no stretches. You can change it with `gsettings` or dconf Editor, but the extension only reads it at login.

Earlier versions saved the choice in `~/.config/tfl-panel/config.json`. The first start of this version imports that file and renames it to `config.json.migrated`.

## Choosing the alert level

Open the menu and click **Top bar: …** at the bottom. Two options:

- **All alerts** (default): the top bar shows every problem on your lines.
- **Severe & closures**: the top bar shows only severe delays, suspensions and closures on your lines. Minor delays and other small changes are left out. A line with both a minor and a severe status still shows.

This changes the top bar only. The menu always shows every problem, so you see the full picture when you open it. `+N` (other lines) is not changed. Stretches still apply first: a problem off your stretches never shows in the top bar.

The choice is saved in the `alerts` key as `'all'` or `'severe'`.

## Choosing stretches

Open the menu and click **Stretches: …** at the bottom. It shows each chosen line with its stretches.

- **＋ Add stretch**: type in **From**, pick a station, then type in **To**. To only offers stations on the same route as From, with the number of stations. Enter takes the first suggestion. **Add stretch** saves it.
- **✕** on a stretch removes it.
- **Whole line**: on = every problem on the line counts, and the stretches are kept for later. A line without stretches is always whole line. Lines you do not follow always show every problem.

A stretch is the stations from From to To along one route of the line, ends included. Earl's Court → Hounslow Central goes via Acton Town onto the Heathrow branch. Two stations on different branches (Uxbridge and Hounslow Central) are not a stretch.

A problem touches a stretch when it covers two or more of its stations, or when all its stations are on the stretch. So with Earl's Court → Hounslow Central:

- Hammersmith to Heathrow: counts. The top bar shows it, and the menu shows "Hits Earl's Court → Hounslow Central · 9 of 11 stations" with a bar of the stretch, the problem part in the problem colour.
- Acton Town to Uxbridge: does not count. Only Acton Town is on the stretch, and the trains on the stretch still run.
- Arnos Grove to Cockfosters: does not count.

Problems that do not count are not in the top bar and not in "+N". The menu lists them dimmed under "Not on your stretches".

In the settings, the `stretches` key holds JSON text such as `{"piccadilly": [{"name": "Earl's Court → Hounslow Central", "stops": ["940GZZLUECT", ...]}]}` (station IDs, in order), and the `whole-line` key holds `['piccadilly']`.

## How it works

1. At login, GNOME Shell loads the extension.
2. The extension shows the last data from `~/.cache/tfl-panel/status.json` at once.
3. The extension gets new data from the TfL API every 10 minutes. If a fetch fails, it tries again after 1 minute and shows ⚠.
4. When you open the menu and the data is more than 1 minute old, it gets new data.

## Install

```bash
./install.sh
```

Then restart GNOME Shell once: on X11, press Alt+F2, type `r`, press Enter. On Wayland, log out and log in.

User extensions must be on:

```bash
gsettings set org.gnome.shell disable-user-extensions false
```

## Test

```bash
gjs -m test.js
```

This checks the parser, the stretches and the config with fixed answers, then gets the live status and prints it. Chosen lines have a `*`. Last, it gets the Piccadilly stations and prints the example stretch Earl's Court → Hounslow Central.

## Publish on extensions.gnome.org

```bash
./pack.sh
```

This runs the tests and builds `dist/tfl-panel@sofeikov.shell-extension.zip`. Upload it at https://extensions.gnome.org/upload/ (log in first). Reviewers check it against the [review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html). To publish an update, upload a new zip; the store sets the version number.

Before the first upload, add at least one screenshot to the listing page.

## Credits

Status data: Powered by TfL Open Data (https://tfl.gov.uk/info-for/open-data-users/). This extension is not affiliated with or endorsed by Transport for London.

## Remove

```bash
gnome-extensions disable tfl-panel@sofeikov
rm ~/.local/share/gnome-shell/extensions/tfl-panel@sofeikov
```

To also forget the settings: `dconf reset -f /org/gnome/shell/extensions/tfl-panel/`.
