# Fixtures

Used by the unit tests, which never touch the network.

- `boe-*`, `borme-*`, `legislacion-*`: real responses recorded from the BOE open-data API on 2026-12-25, trimmed for size.
- `ine-*`: real responses recorded from the INE Tempus JSON API on 2026-12-25, trimmed for size.
- `aemet-*`: hand-written from the shapes in the official AEMET OpenData documentation. They contain no real API key and no real data URL. Check the live shape with `npm run smoke` and your own key.
