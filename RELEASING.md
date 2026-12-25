# Releasing boe-api

Releases are automatic: [semantic-release](https://github.com/semantic-release/semantic-release) reads the
conventional commit titles on `main`, picks the version, publishes to npm and creates the GitHub release.
The first release is `1.0.0`.

The first publish needs your npm account. Do these 3 steps once.

1. **Create an npm token and store it.**
   1. Log in at npmjs.com. Open Access Tokens, then Generate New Token, then Granular Access Token.
   2. Give it read and write permission for packages, and a 7-day expiry.
   3. In GitHub, open Settings, Secrets and variables, Actions. Add a repository secret named `NPM_TOKEN` with that token.
2. **Run the first release.**
   1. Open the Actions tab, then the **Release** workflow, then **Run workflow** on `main`.
   2. The workflow lints, tests, builds, publishes `boe-api@1.0.0` to npm with provenance, and creates the GitHub release.
3. **Switch to tokenless publishing.**
   1. On npmjs.com, open the `boe-api` package, then Settings, then Trusted Publisher.
   2. Choose GitHub Actions. Enter owner `lewisdonovan`, repository `boe-api`, workflow file `release.yml`.
   3. In GitHub, delete the `NPM_TOKEN` secret.
   4. Add the repository variable `RELEASE_ENABLED` with the value `true`. From now on, every merge to `main` that contains a `feat`, `fix` or `perf` commit publishes a new version.

## Commit titles decide the version

| Title | Release |
| --- | --- |
| `fix: ...`, `perf: ...` | patch (1.0.1) |
| `feat: ...` | minor (1.1.0) |
| `feat!: ...` or a `BREAKING CHANGE:` footer | major (2.0.0) |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:` | no release |

## Live smoke test

Before a release you may want to check the real services. This is manual and never runs in CI on its own.

```sh
npm run build
AEMET_API_KEY=your-key npm run smoke   # the key is optional
```

You can also run the **Smoke test (live network)** workflow from the Actions tab.
