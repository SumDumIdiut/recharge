# Repo structure

A map of what lives where in this repository and how a change becomes a release.
Recharge is a community launcher + mod toolkit for [IGTAP](https://store.steampowered.com/app/2440380/IGTAP/);
the user-facing download is at **[codecade.co.za/recharge](https://codecade.co.za/recharge)**, not GitHub releases.

## Top-level layout

| Path | What it is |
|---|---|
| `next/` | **The current app — "Recharge", a .NET host that renders its UI in a web view (WebView2 on Windows, WebKitGTK on Linux).** This is what ships today on both channels. See the sync note below. |
| `launcher/` | The tiny Rust bootstrapper users actually download. It installs the app, keeps it updated from the hub/CDN (only changed files are fetched, a bad update self-rolls-back), and serves both channels. |
| `installer/` | Version-independent bootstrap installers (NSIS on Windows, shell on Linux, Arch `PKGBUILD`). |
| `tools/` | Build and publish scripts (`publish-update.mjs`, `build-next-dir.sh`) and developer utilities (multiplayer test bots, the `course-solver/`, devtools). |
| `versions/` | Version counters: `version.json` + `beta.json` (raised by `ship.sh` on every push) and `live.json` (the API level CI publishes). |
| `docs/modding/` | Mod author docs: [`creating-a-mod.md`](modding/creating-a-mod.md) and [`api-reference.md`](modding/api-reference.md). The loader itself (RechargeLoader + `Recharge.ModApi`) lives in `next/src/`. |
| `.github/workflows/` | CI. See the pipeline below. |
| `.cargo/` | Cargo config for the launcher crate. |

## `next/` is a mirror — do not reorganize it

`next/` is **synced from the canonical `recharge-next` tree** (by that tree's
`tools/sync-to-recharge.sh`). Its internal layout must stay byte-for-byte
compatible with the sync, so do not move, rename, or restructure anything under
`next/`. Make changes to the app in the `recharge-next` tree and let the sync
bring them here.

## How a change ships

Distribution is the community **update hub + CDN** ([codecade.co.za/recharge](https://codecade.co.za/recharge)),
not GitHub releases. Branches map to channels:

- **`dev` → beta**
- **`master` → stable**

CI (`.github/workflows/`) reacts to pushes:

| Workflow | Fires on | Does |
|---|---|---|
| `update-hub.yml` | pushes touching `versions/**`, `next/**`, `launcher/**`, or the listed `tools/` build scripts | Builds the app for Windows + Linux and publishes it to the hub for the branch's channel. The launcher binary is re-published only when `launcher/**` changed. |
| `bootstrap.yml` | pushes touching `installer/bootstrap/**` (on `master`) | Rebuilds the permanent, version-independent installer. |

Because a push to `dev`/`master` auto-publishes, **the branch tip is the
release.** Land work on a feature branch first; only move it to `dev`/`master`
when it is meant to go out.

## Reading more

- Per-component details live in each directory's `README.md`.
- Mod authors: [`modding/creating-a-mod.md`](modding/creating-a-mod.md) and [`modding/api-reference.md`](modding/api-reference.md).
- Contributing workflow: [`../CONTRIBUTING.md`](../CONTRIBUTING.md).
