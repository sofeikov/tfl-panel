# TfL Panel

GNOME Shell extension. It shows the London Underground line status in the top bar. You choose which lines to follow (Piccadilly and District by default).

## What it shows

Lines with good service are not shown.

- Top bar: a pill in the line colour for each chosen line with a problem, then its status. Amber ! = minor problems, red ✕ = severe problems (severe delays, suspension, closure). `+N` = N other lines have problems. The colour of `+N` is the worst of these lines. With no problems on any line, only a grey "TfL" shows.
- Menu: only the lines with problems, chosen lines first (in bold). Each line has its colour, its status, and the TfL reason text. With no problems on any line, the menu says "No disruptions on the tube".
- Piccadilly: a problem only on the Uxbridge branch (Ealing Common to Uxbridge, from Acton Town) is not shown. A problem on the Heathrow branch, at Acton Town, or on the shared part from Acton Town to Cockfosters is shown.
- "Open TfL status page" opens https://tfl.gov.uk/tube-dlr-overground/status/.

## Data

- Source: the public TfL Unified API, `https://api.tfl.gov.uk/Line/Mode/tube/Status`. No API key is needed.
- A line can have more than one status, for example "Part Closure, Minor Delays". The worst one sets the colour.
- Severity groups: `level()` in `extension/tfl.js`.
- Ignored branches: `IGNORED_BRANCHES` in `extension/tfl.js`. For each line: the branch stations and the junction. A status is dropped when all the stations it affects are branch stations or the junction. The plain status answer has no station data, so when Piccadilly has a problem the extension also gets `https://api.tfl.gov.uk/Line/piccadilly/Status?detail=true`. If that request fails, or a status has no station data, the problem is shown.
- Chosen lines: see "Choosing lines". Default: `DEFAULT_LINES` in `extension/tfl.js`. Short top-bar names: `SHORT_NAMES`.

## Choosing lines

Open the menu and click **Lines: …** at the bottom. It opens a grid with the 11 tube lines. A click on a line turns it on (line colour) or off. It takes effect at once and the menu stays open, so you can change several lines. The row is closed by default, so it stays out of the way.

The choice is saved in `~/.config/tfl-panel/config.json`, for example `{"lines": ["piccadilly", "district"]}`. The order is the order of the pills in the top bar. A missing or broken file means the default lines. You can edit the file by hand, but the extension only reads it at login.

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

This checks the parser and the Uxbridge branch filter with fixed answers, then gets the live status and prints it. Chosen lines have a `*`.

## Remove

```bash
gnome-extensions disable tfl-panel@sofeikov
rm ~/.local/share/gnome-shell/extensions/tfl-panel@sofeikov
```
