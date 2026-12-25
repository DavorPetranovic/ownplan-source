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

## Permission to include a contribution

You keep copyright in your work. Ownplan offers a source-available edition and separate commercial licences. For code, documentation or artwork to be merged, each author or authorised rights holder must explicitly agree to both uses. Reporting a problem or suggesting a feature requires no grant.

If you have authority to grant the rights, include the following statement in your pull request or in a comment on it. Confirm it against the final revision after material changes.

> I have the right to submit my original contribution in this pull request. I license it under the Ownplan Source Available Licence 1.0. I also grant Davor Petranovic a worldwide, perpetual, irrevocable, non-exclusive, royalty-free copyright licence to use, reproduce, modify, distribute and sublicense this contribution as part of Ownplan and its derivatives, including under separate commercial terms.

Identify any third-party material and its terms separately. If an employer or another person controls rights, obtain their permission first. Contact [hello@ownplan.org](mailto:hello@ownplan.org) privately for questions about authority. Keep contracts, addresses and signatures out of the public thread.

Maintainers should verify grants from all relevant parties, record the pull request, revision and permission links, and review third-party terms before merging. Hold the change if authority is unclear. A checked box alone does not supply the grant.
