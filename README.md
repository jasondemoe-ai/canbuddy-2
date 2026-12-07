# CanBuddy 2

The app I built for my son's can-collection business, which has brought in over $8,000 so far. It shows which houses
gave, who to go back to and when, the best route for the time he has, and what he earned. Plain HTML, CSS and
JavaScript: no build step, no map service, and it works fully offline on an old iPhone.

It's version 2, rebuilt from scratch with an AI coding agent to replace a v1 built in Lovable. It has shipped 18+
versions since, nearly all from his feedback. 79 automated tests.

> **About this copy:** the neighborhood, houses and history here are made up. The real map and data are private.

![CanBuddy map with made-up demo data](docs/map.jpg)

## Try it

```
python3 -m http.server 8642
```

Open http://localhost:8642. To see it with history, go to **More → Backup file → Restore / import file** and pick
`demo/demo-backup.json`. Cloud backup is off until you add your own Supabase project under **More → Cloud backup**.

## What's in here

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/` | The app |
| `js/map.js` | Our own canvas map: streets and house symbols with numbers |
| `js/model.js` | Visit history → map symbol rules |
| `js/route.js` | Route planner that follows the streets and learns his real pace |
| `js/db.js` | On-phone storage (IndexedDB) |
| `js/sync.js` | Background backup to Supabase |
| `sw.js`, `manifest.webmanifest`, `icons/` | Home-screen app and offline support |
| `supabase/schema.sql` | Cloud tables; only signed-in users can read or write |
| `tools/make_demo.py` | Builds the made-up neighborhood and demo history |
| `tools/import_v1.py` | Imports history from v1 |

## Map symbols

Square = has given cans before. Circle = never has.

- Gray circle: not visited (or reset)
- Yellow-orange circle: no answer, never gave
- Blue circle: said come back, never gave yet
- Dark gray circle: no thanks
- Orange square: gave before, no answer last time
- Blue square: gave, return scheduled (or no date)
- Pink ring and `+Nd` label: return due today, or overdue by N days
- Red square with ✕: do not return
- Corner flag: note (yellow, orange or red by importance)

## Tests

```
tools/test.sh
```

Covers the map symbol rules and return dates, label placement, route planning, undo, sync merging and the v1 importer.
Uses only Node's and Python's built-in test runners.
