# Timings

How long each check really took, newest first. Used for time estimates.

| Check | Took | When | Notes |
|---|---|---|---|
| `node --test letmeknow/tests/` (185 tests) | about 3 s | 2026-12-13 | Mini PC. |
| `letmeknow/dev/controls.mjs` full run (77 states, about 930 presses) | about 2 h 30 min | 2026-12-13 | Mini PC, one headless Edge, about 6 presses a minute. Long runs mark some alert and settings screens "frozen" (a timer did not fire within 5 s), on the old app version too: rerun those states alone with `--only=` before keeping a table. |
| `controls.mjs --only=<10 alert states>` | about 45 min | 2026-12-13 | Mini PC. |
