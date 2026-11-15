# M0: Confirm the stack (issue #4)

Checked 14 November 2026 against the AppKit docs at developers.databricks.com (`/docs/appkit/v0`), the AppKit source and its app template (`github.com/databricks/appkit`, commit `0168210`, 13 Nov 2026), and the Databricks Apps docs.

## Result

The proposed stack works: **TypeScript, Databricks AppKit and React**. The hello-world in `app/` builds locally and deploys to Databricks Apps. On deploy, Databricks Apps runs `npm install` and `npm run build` itself, and the deployment took 32 s from upload to running.

What the hello-world proves:

- AppKit's `server` plugin serves the React client in production. It looks for the built client in `client/dist` without configuration.
- `server.extend()` adds ordinary Express routes. `/api/hello` reads the signed-in user from the `x-forwarded-email` header.
- AppKit's `lakebase` plugin connects to the bundle's Lakebase project as the app's service principal and refreshes the OAuth token itself. It needs only `LAKEBASE_ENDPOINT` (`valueFrom: postgres`); Databricks injects the `PG*` variables from the app's database resource.
- `@databricks/appkit-ui` components and styles work with Tailwind 4 through Vite.

## Versions

| Package | Version | Note |
|---|---|---|
| `@databricks/appkit`, `@databricks/appkit-ui` | 0.95.0 | Released 13 Nov 2026. Pre-1.0: expect breaking changes; pin exact versions |
| React | 19.2.4 | As the template |
| Vite | `rolldown-vite` 7.1.14 | As the template; npm warns it is deprecated in favour of Vite 8 |
| Tailwind | 4.1.17 | `appkit-ui` styles also need `tw-animate-css` |
| TypeScript | 5.9.3 | The template pins TypeScript 7.0.2 (the native compiler). 5.9.3 was used here; choose in issue #5 |
| Node (Apps runtime) | 22 | Apps docs: Node.js 22. The template asks for `>=22.23.4` |

## Differences from what this repo assumed

1. **Layout (decision 22).** AppKit expects one Node package with `server/` and `client/` inside it, deployed as one app with one `package.json`. The layout proposed in `CLAUDE.md` has `app/` (frontend) and `server/` (API) as separate top-level folders. Proposal: `app/` is the one AppKit package, holding `app/server/` and `app/client/`. `worker/`, `engines/` and `bundle/` stay top-level. Shared code between the app and the worker needs a way into the app's deployed build, because Databricks Apps installs and builds only the app's own folder (open question 22, decided in issue #5).
2. **Build dependencies.** The Apps docs say packages needed by the build step belong in `dependencies`, not `devDependencies`, because devDependencies are skipped when `NODE_ENV=production`. The template keeps them in `devDependencies`. This hello-world follows the docs.
3. **The app needs `DATABRICKS_HOST` to start.** AppKit fails at startup without it, so local runs need workspace credentials (`databricks auth login`). Unit tests must not start the full app.
4. **Bundles were renamed** "Declarative Automation Bundles" (open question 20). AppKit's template uses a bundle (`databricks.yml`) with `lifecycle.started: true`, which starts the app on deploy.

## Node for the worker (decision 23)

S1 found that serverless job compute is aarch64 and its preinstalled `node` is an x86-64 binary, so a TypeScript worker must bring its own Node. Three ways were measured in fresh serverless jobs, each producing a working `v22.11.0 arm64`:

| Way | Run 1 | Run 2 |
|---|---|---|
| Run `node` directly from a Unity Catalog volume | 13.3 s | 13.4 s |
| Copy the tarball from the volume and extract it | 4.0 s | 4.1 s |
| Download from nodejs.org, check SHA-256, extract | 3.3 s | 3.8 s |

- Caching Node in a volume does not help: reads through the volume mount ran at roughly 9 MB/s, so the 120 MB binary takes 13 s to load.
- Extracting the Node tree *into* the volume took 17.5 minutes. Never write many small files to a volume from a job.
- Downloading is fastest. S1 measured 6 to 7.6 s for the same step, so the cost varies between about 3.3 and 7.6 s per stage run.
- The volume `workspace.grain.runtime` keeps the hash-checked tarball (`node/node-v22.11.0-linux-arm64.tar.xz` and its `.sha256`) as a fallback if nodejs.org is unreachable. The extracted tree beside it is unused.
