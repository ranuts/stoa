# Publish App Updates From GitHub

## Highlights

- **A "Publish app update" workflow** checks, signs, deploys and verifies an update from `main`, so it no longer depends on one computer.
- **The build number follows the live feed**, and the packages that patches are made from are fetched from it. Nothing has to be committed after publishing.
- **Updates have a Worker of their own** (`stoa-ota`, on `/ota/*`). Publishing one no longer replaces the website, and deploying the website can no longer remove the update feed.
- **An installer must have a higher build number than the live update**, checked before a `v*` tag is built. Otherwise apps would run the update's older code.
- **The lowest runtime is set to 0.11.0**, instead of following the version of the tool that built the package.
- Two tests that measured time no longer fail on a busy or slow machine.
- Signing keys are removed before the deploy step, and `wrangler` is pinned.

Setup: `docs/publish-app-updates.md`.

## Verification

- The signing step was run as written in the workflow, with temporary keys and a local feed: it produced build N+1 with patches from both earlier packages. A wrong manifest key, a damaged live package and a build that is live already each stop it.
- `wrangler deploy --dry-run` accepts the Worker, and its headers and 404s were checked locally.
- Not run yet: the workflow on GitHub, a real deploy, and the route taking over `/ota/*` from the live website.
