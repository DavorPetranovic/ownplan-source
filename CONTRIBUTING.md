# Contributing to Ownplan

Check the [source-available terms](LICENSE) before working on Ownplan. Start with the [example house](README.md#try-the-example-house) and the [architecture guide](docs/architecture.md). Use a branch for your work. For a larger change, open an issue to describe the drawing workflow, the intended result and how you would test it.

## Report a problem

Include the build commit from **Help → About This Build**, your browser and operating system, and the shortest steps that reproduce the problem. For a rendering bug, include the view type, display style and a screenshot if it is safe to share. Explain what you expected to see.

Use invented geometry. Remove client names, addresses, site coordinates, title blocks and embedded references. A small test that constructs the model is often the clearest example. For a possible security issue, use the [private reporting instructions](SECURITY.md).

## Make a change

1. Use the Node version in `.node-version`, then run `npm ci`. Keep the lockfile in sync with dependency changes.
2. Find a test covering a similar case. For example, `npm test -- tests/pdfVector.test.ts` exercises PDF line work. Add a failing case for the behaviour you want to fix.
3. Make the smallest change that passes the case. Check undo, redo and reload if an edit changes a model. For interface changes, include before and after images of a synthetic example.
4. Stage the files you intend to submit. Review `git diff --cached` and run the checks below. Never commit local saves, credentials, private notes or licensed libraries.

```sh
npm run leaks:check
npm run typecheck
npm test
npm run build
npm run notices:check
```

The leak check inspects staged files and prints paths only. Review fixture contents yourself. It cannot recognise every client name, site or credential. The shell tests use Bash, supplied by Git for Windows on Windows.

### Changes that need an extra check

- **Saved data** — When changing saved model keys, update `SCHEMA_VERSION` and its history in [types.ts](src/core/types.ts). Load older projects in a migration test. Compare your branch with the current target using `npm run schema:check -- origin/main` after fetching it.
- **Dependencies** — Run `npm audit` and `npm run notices`. Review and stage both generated notice files. The [notice generator](scripts/third-party-notices.mjs) uses the bundled code and assets.
- **Geometry and rendering** — Keep core code independent of the UI. Check both the viewport and printed output. See the [geometry block contracts](src/core/blocks/README.md).
- **Performance** — Report a repeatable measurement with a synthetic scene. After building, `npm run bundle:check` compares the entry chunk with its recorded size.

## Submit a pull request

Explain the user-visible effect, link related issues and list the checks you ran. Mention migration, performance or hosting effects. Include only material you have permission to share under the [project licence](LICENSE). Keep third-party attribution with any vendored work. Follow the [code of conduct](CODE_OF_CONDUCT.md).

Authors retain copyright in their contributions. Before merging a contribution into a version offered under separate commercial terms, maintainers need permission from the relevant rights holders for that use. Identify any employer or third-party rights that need to be addressed.
