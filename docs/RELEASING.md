# Releasing

One tag releases the desktop app and the CLI, at the same version. Versions only move forward: a
tag, an npm publish and an auto-update can't be taken back.

## Once, before the first release

1. **The repository must be public.** Installed apps read releases and the model table from it,
   and npm only records provenance for public repositories.
2. **Environment.** Settings → Environments → New environment, `release`:
   - *Required reviewers*: yourself (on a free plan GitHub offers this for public repositories only).
   - *Deployment branches and tags*: tags matching `v*`.
   - Add the environment variable `RELEASE_APPROVAL_CONFIGURED` = `yes`. Without it the release
     stops, so that a missing environment can't publish unapproved.
3. **npm Trusted Publishing.** On npmjs.com → `@caspianmd/caspian` → Settings → Trusted Publisher →
   GitHub Actions: organisation `caspianmd`, repository `caspian`, workflow `release.yml`,
   environment `release`. This replaces any publisher set up earlier. No token is needed.
4. **Signing** (optional): see [SIGNING.md](SIGNING.md). Without it installers build unsigned.

## Each release

1. Set the version in both packages and their lockfiles:

   ```
   npm pkg set version=X.Y.Z && npm pkg set --prefix cli version=X.Y.Z
   npm i --package-lock-only && npm i --package-lock-only --prefix cli
   ```

2. In `CHANGELOG.md`, rename `## Unreleased` to `## X.Y.Z` (or add that section). The release notes
   are that section.
3. Copy `model-table.json` to `cli/model-table.json` if you changed it (a test checks they match).
4. Commit, merge to `main`, and wait for CI to pass.
5. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.
6. When the workflow asks, approve the `release` environment (Actions → the run → Review
   deployments). It asks before the GitHub Release and again before npm.
7. Check the [Release](https://github.com/caspianmd/caspian/releases) has the three installers,
   `latest.yml`, `latest-mac.yml` and the `.tgz`, and that
   `npm view @caspianmd/caspian version` shows X.Y.Z.

A tag with a suffix (`v1.2.0-rc.1`) makes a draft pre-release on GitHub and publishes to npm under
`next`, not `latest`.

**Dry run:** Actions → Release → Run workflow. It tests and builds everything and publishes nothing;
the installers are attached to the run.
