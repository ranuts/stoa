# Publishing app updates

Installed apps load new code from `https://stoa.chaxus.com/ota/` without a new download. One
workflow signs and publishes it.

## Publish

Three equivalent ways once your change is pushed to `main`:

1. **GitHub UI**: open **Actions → Publish app update → Run workflow**, on `main`.
2. **CLI (remote workflow)**: `bun run ota:ci` (or include `[ota]` in the commit message on `main` to publish automatically on push).
3. **Local machine** (with keys in `~/.stoa-keys` and Cloudflare signed in): `bun run ota`.

Check what is currently live at any time:

```bash
bun run ota:status
```

The workflow runs every check, takes the live build number plus one, signs, deploys and compares
the live files with what it signed. Nothing has to be committed afterwards.

An update carries the app's code and the capabilities in `nsh.json`. A new NSH runtime, icon, URL
scheme or updater key needs a new installer.

Publish from one place at a time, and do not roll `stoa-ota` back in Cloudflare: a build number would
be used twice, and apps that have it would skip the update. To go back, revert on `main` and publish.

## New installers

Installed apps compare only build numbers, so an installer behind the live update would run the
update's older code. Before pushing a `v*` tag, set `build` in `nsh.json` above the live one. This
shows whether it is, and the tag's workflow refuses to build when it is not:

```bash
bun scripts/publish-ota.ts --installer
```

## Set up once

The repository is private, so GitHub starts workflows only while **Billing & plans** has no failed
payment and the spending limit allows it.

Run these on the computer that has the signing keys. They send the files to GitHub without
showing them:

```bash
gh secret set STOA_OTA_RELEASE_SECRET -R chaxus/stoa < ~/.stoa-keys/release.secret
gh secret set STOA_OTA_RELEASE_CERT -R chaxus/stoa < ~/.stoa-keys/release.cert
gh secret set STOA_OTA_MANIFEST_SECRET -R chaxus/stoa < ~/.stoa-keys/manifest.secret
```

Then the Cloudflare account and a token of its own (each command asks for the value):

```bash
gh secret set CLOUDFLARE_ACCOUNT_ID -R chaxus/stoa
gh secret set CLOUDFLARE_API_TOKEN -R chaxus/stoa
```

Create the token from Cloudflare's **Edit Cloudflare Workers** template, limited to this account
and to the zone `chaxus.com`.

- **Back up the keys offline.** GitHub never shows a secret again, and installed apps accept no
  other key.
- **Never upload the root key.** It is needed only to renew `release.cert`, which expires.
- **Write access to this repository is access to the keys**: whoever can change a workflow can
  use them.

## The website

`/ota/*` is a Worker of its own (`stoa-ota`), so publishing an update does not touch the website.
`cd site && bun run deploy` deploys the website, and refuses until the first update has been
published this way: before that, the live update files are still part of the old website.

## From a computer

With the keys in `~/.stoa-keys` (or `STOA_OTA_KEY_DIR`) and Cloudflare signed in:

```bash
bun scripts/publish-ota.ts
```
