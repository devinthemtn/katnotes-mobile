# Vendored from katnotes-gui

These files are copied unchanged from `katnotes/katnotes-gui/frontend/src/`
(at commit 5294c5c), so the phone renders and edits notes exactly as the
desktop does. The one exception is `links.ts`: it imports `rank` from `rank.ts`, which
holds just the two functions it needs from `slash.ts`.

When the desktop changes one of them, copy it again and run `npm test`.
