# Running the Worker

The ordinary editor runs with `npm run dev`. Use the optional Cloudflare Worker to test online accounts, project storage, the public demo, requests and issue records. The Worker serves a production frontend from `dist/` and stores application data in SQLite-backed Durable Objects.

## Local setup

1. Install dependencies with `npm ci`, then run `npm run build`.
2. Create a private `.dev.vars` file in the repository root. The command below creates a new file with independent random values and refuses to overwrite a file. Keep this file out of version control.

```sh
node --input-type=module -e "import { randomBytes } from 'node:crypto'; import { writeFileSync } from 'node:fs'; writeFileSync('.dev.vars', ['AUTH_SECRET','AGENT_TOKEN'].map(k => k + '=' + randomBytes(32).toString('hex')).join('\n'), { flag: 'wx', mode: 0o600 })"
```

3. Run `npx wrangler@4 dev --local` and open the local address it prints. Click **Log in** and create the owner account. Use a separate browser profile for a member account when testing permissions.
4. Save a project and reload. Local Worker data stays in `.wrangler/`, separate from the Vite server’s `dev-saves/`. Rebuild the frontend after changing browser code.

| Setting | Purpose |
| --- | --- |
| `AUTH_SECRET` | Required to sign sessions. Without it the Worker returns HTTP 503 on API routes. |
| `AGENT_TOKEN` | Optional bearer secret for headless tools. Leave it unset to disable bearer access. |
| `ANTHROPIC_API_KEY` | Optional. Enables the agent proxy to send messages to an external provider. Review data sharing and costs before enabling it. |
| `PROJECT_DOMAIN` | Optional domain for project subdomains. Set as a Worker variable. |

## Host your own instance

First check the [licence](../LICENSE) for your organisation and intended use. Choose a unique Worker name in [wrangler.jsonc](../wrangler.jsonc) and configure only domains you control. Keep the Durable Object binding, migration and API routing. The CI workflow runs checks only.

**Restrict access during installation.** The first person to complete setup becomes the owner. Protect every route, including the default Worker hostname, until you have created the owner and checked registration settings. Local setup does not create an owner on a deployed instance.

Configure fresh production secrets with Wrangler or the Cloudflare dashboard. Use `npx wrangler@4 secret put AUTH_SECRET` for the session secret, and repeat for optional secrets you need. Use different values from development. Never put them in a frontend variable or the Wrangler config.

When distributing the browser bundle under the source-available licence, provide matching source to recipients. Set `VITE_OWNPLAN_SOURCE_URL` at build time to the public HTTPS download for that exact version, including your changes. This adds a link in **Help → About This Build**. The URL is visible to every visitor. Alternatively, supply the source alongside the build as described in the [licence](../LICENSE).

Run `npm run build`, then `npx wrangler@4 deploy --dry-run` to check packaging. When access controls, secrets and the target account are ready, deploy with `npx wrangler@4 deploy`. Check **Help → About This Build**, create the owner, save and reload a private project, and confirm a signed-out browser sees only public content before opening access.

## Demos and assets

**File → Publish as Public Demo** replaces the shared example. A look-only demo disables save and export controls for visitors. Treat its contents as public. Before rolling back to a version without look-only support, replace that demo with one you are willing to share unrestricted. An older app may need the demo republished in its own save format.

Plant images are optional and licensed separately. Without them, the editor draws procedural plants. The dev server looks in `CADD_VEG_PACKS` or `~/.cadd/veg-packs`. Check redistribution rights before uploading any assets.

The Requests and plant tools accept `--host` or `OWNPLAN_HOST`. The library uploader accepts `--host`. The default is `http://localhost:8787`. Set the matching `AGENT_TOKEN` in your shell for these commands. Use HTTPS for remote hosts. Start with a dry run of `npm run plants:upload -- --host https://your-host.example --dry`. An upload without `--dry` can delete unlisted packs unless you add `--keep`.
