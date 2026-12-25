# Contributing

Thanks for helping. The short version:

1. Fork, then `npm ci`.
2. Make your change with tests. Unit tests must not call the network: add or reuse a fixture in `test/fixtures`.
3. Run `npm run check`. It runs lint, type check, tests with coverage thresholds and the build.
4. Open a pull request with a [Conventional Commits](https://www.conventionalcommits.org) title, for example `feat(ine): add table search` or `fix(boe): handle empty summary`. The title decides the next version.

Do not commit API keys. Tests use fake keys such as `fake-test-key`.

To record a new fixture from a live service, fetch it by hand, trim it, and note it in `test/fixtures/README.md`.
