# Contributing to Caspian

Bug reports, ideas and pull requests are welcome. By taking part you agree to the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Before a large change

Open an issue first and say what you want to change and why.

## Working on the code

```
npm ci && npm ci --prefix cli
npm run dev
```

The layout: `src/` (Electron app: `main`, `preload`, `renderer`), `cli/` (the `caspian` command,
which the app also imports), `canvases/` (built-in project types), `shared/` (types both use),
`scripts/` (build and test scripts).

While developing, point the app at a throwaway folder so your own data is not touched:
`CASPIAN_USER_DATA=<folder>` for app settings and `CASPIAN_HOME=<folder>` instead of `~/.caspian`.

## Before opening a pull request

```
npm run typecheck && npm run build
npm test --prefix cli
npm run test:<name>          # each test:* script in package.json
```

- Keep a pull request to one change.
- Add or update a test when behaviour changes.
- Never delete or overwrite a user's files without keeping a copy. Old settings must keep loading.
- Don't commit keys, tokens, personal data or absolute paths from your machine.
- After changing dependencies, run `node scripts/third-party-notices.mjs`.

## Licence

Contributions are accepted under the [Apache License 2.0](LICENSE), as its section 5 describes.
