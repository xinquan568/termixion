# Release runbook

**Distribution (Alpha):** GitHub Releases only. Since v0.1.1 (trmx-187) each release ships **one
platform**: an **Apple-silicon** (`aarch64`) macOS `.dmg` built on `macos-14` (signed + notarized when the
Apple secrets are configured; see **Unsigned mode** below). The pipeline
[`.github/workflows/release.yml`](../.github/workflows/release.yml) (E-2) triggers on a pushed `v*` tag and
runs **two jobs**: `build-macos` builds + validates the installer and uploads it as an artifact; a final
**`publish`** job downloads it, assembles `latest.json` with the `darwin-aarch64` updater entry (signed by
the minisign key), and creates the single draft Release exactly once. (Linux shipped v0.0.9–v0.1.0 and was
dropped — see the **Linux** section below.)

> ⚠️ **The repo ships the pipeline but NOT the secrets.** Signing/notarization credentials live **only**
> as GitHub Actions secrets (R5 / P0-2); `.gitignore` blocks `*.p12`/`*.p8`/`*.cer`/`*.mobileprovision`
> and the secret-scan hook refuses key material. The job's first step decides the **signing mode**
> (trmx-49): **all six** Apple secrets → signed + notarized; **none** → a deliberate **unsigned**
> personal-alpha build; a **partial** set fails fast — so a half-configured (accidentally unsigned)
> release can never be published. `TAURI_SIGNING_PRIVATE_KEY` is required in every mode.

## Apple GitHub Actions secrets (signed mode)

Set these under **Settings → Secrets and variables → Actions** on `xinquan568/termixion`. Set **all six
or none** — the workflow's mode gate refuses a partial set. They require an Apple Developer Program
membership (US$99/year); without one, ship unsigned (below).

| Secret | What it is | How to get it |
|---|---|---|
| `APPLE_CERTIFICATE` | Base64 of your **Developer ID Application** cert as a `.p12` | Export the cert+key from Keychain Access to `cert.p12`, then `base64 -i cert.p12 \| pbcopy`. |
| `APPLE_CERTIFICATE_PASSWORD` | The password you set on that `.p12` export | Chosen at export time. |
| `APPLE_SIGNING_IDENTITY` | The exact identity string | `Developer ID Application: <Your Name> (<TEAMID>)` — run `security find-identity -v -p codesigning` to copy it verbatim. |
| `APPLE_ID` | Apple Developer account email (for notarization) | Your Apple Developer login. |
| `APPLE_PASSWORD` | An **app-specific password** for `notarytool` (not your Apple ID password) | Create at [appleid.apple.com](https://appleid.apple.com) → Sign-In and Security → App-Specific Passwords. |
| `APPLE_TEAM_ID` | Your 10-character Apple Developer Team ID (P0-1) | [developer.apple.com](https://developer.apple.com) → Membership. |

> **App Store Connect API key alternative.** Instead of `APPLE_ID` + `APPLE_PASSWORD` + `APPLE_TEAM_ID`
> you may notarize with an API key (`APPLE_API_ISSUER` + `APPLE_API_KEY` + `APPLE_API_KEY_PATH`). If you
> prefer that path, swap those three into the workflow's `env:` and the guard-step list. The default
> wired here is the Apple-ID path.

## Unsigned mode — personal alpha (trmx-49)

With **zero** Apple secrets configured, the release job builds a **deliberately unsigned** `.dmg`
(0.0.x personal alpha; the audience is the maintainer's own machines). What changes:

- No codesign / notarize / staple; the `stapler validate` + `spctl` verification is skipped (both would
  rightly fail) — the verify step only asserts the `.dmg` exists and logs its signature state.
- `TAURI_SIGNING_PRIVATE_KEY` is **still required**: the updater artifact is signed and the in-app
  updater verifies it against the committed pubkey, so **auto-update stays cryptographically verified**
  even though Apple never signed the app.
- Adding the six Apple secrets later upgrades the **next** tag to the signed path — no workflow edit.

**Installing an unsigned build** (Gatekeeper blocks quarantined downloads): copy `Termixion.app` from
the `.dmg` to `/Applications`, launch once to trigger the block, then approve it under **System
Settings → Privacy & Security → "Open Anyway"** — or clear quarantine from a terminal instead:

```sh
xattr -d com.apple.quarantine /Applications/Termixion.app
```

## How a release happens

Defer nonessential dependency updates until publication. For upgrades included in this release,
review the [dependency checklist](CONTRIBUTING.md#dependency-updates-trmx-234-trmx-266)
and confirm the PR records the relevant smoke results for the current commit.

1. Land everything for the version on `main` (CI green — see `.github/workflows/ci.yml`, E-1).
2. Confirm the version identity is consistent: `bash scripts/check-release-metadata.sh` (also run as a
   gate inside the release job). Bump the version in the three places it checks if needed (E-2a).
3. Tag and push: `git tag v0.0.1 && git push origin v0.0.1`. **The tag must be `v<crate version>`** —
   the gate asserts `github.ref_name == v<workspace.package version>`, so a tag that disagrees with the
   crate version (which names the `.dmg`) fails before building.
4. The `release` workflow runs **two jobs** (trmx-187): (a) **`build-macos`** (`macos-14`): signing-mode
   gate → metadata + tag gate → build the `.dmg` (+ codesign + notarize + staple in signed mode) →
   **verify** (`stapler validate` + `spctl` in signed mode; existence in unsigned mode) → upload the
   `.dmg` + `.app.tar.gz(.sig)`. (b) **`publish`** (`needs` it): download the artifacts, assemble
   `latest.json` (the `darwin-aarch64` entry, signature verified) → create a **draft** release with the
   installer + updater artifact + `latest.json` attached. **Not a prerelease** — the auto-updater's
   `/releases/latest/` endpoint resolves only to the newest *full* release (trmx-48). The `--draft` gate
   holds it for human sign-off.
5. Review the draft Release on GitHub, then **publish** it. (The job creates a draft on purpose so a
   human signs off on the first signed artifact — flip `--draft` off in the workflow's publish step once
   you trust the pipeline. Re-running the same tag: delete the prior draft Release first.)

## What the pipeline does (and which secret drives each step)

`tauri-action` runs Tauri's bundler, which performs the whole signing chain from the `APPLE_*` env:

| Step | Driven by |
|---|---|
| Import the cert into a fresh, ephemeral keychain | `APPLE_CERTIFICATE` + `APPLE_CERTIFICATE_PASSWORD` |
| Codesign the `.app` with the Developer ID identity (hardened runtime) | `APPLE_SIGNING_IDENTITY` |
| Build `Termixion_<version>_aarch64.dmg` | `--bundles dmg` (overrides the local-only `["app"]` target) |
| Notarize via `notarytool` (submit + wait) | `APPLE_ID` + `APPLE_PASSWORD` + `APPLE_TEAM_ID` |
| Staple the notarization ticket to the artifact | automatic, post-notarization |
| Verify the staple, then publish a draft Release with only the `.dmg` (`gh release create`) | `GITHUB_TOKEN` (auto-provided) |

The build step deliberately runs tauri-action **without** release inputs (so it only builds/signs and
uploads nothing). The **Verify notarization** step is an independent gate — `xcrun stapler validate` +
`spctl --assess` on the produced `.dmg` — and runs **before** publishing, so a silently-unsigned or
un-notarized artifact fails the job instead of shipping a Gatekeeper-blocked download. Only the verified
`.dmg` is then uploaded.

## Verifying a downloaded artifact (manual)

```sh
xcrun stapler validate Termixion_0.0.1_aarch64.dmg   # "The validate action worked!"
spctl --assess --type open --context context:primary-signature -vvv Termixion_0.0.1_aarch64.dmg
```

## Linux — dropped in v0.1.1 (trmx-187)

Linux support (x86_64 `.AppImage` + `.deb`, added in v0.0.9 by trmx-102/FR-1.7 with the Tauri v2
updater artifact shape from trmx-139) was **dropped starting v0.1.1** — Termixion is macOS-only.
What that means in practice:

- **v0.1.0 and earlier releases are untouched**: their Linux assets stay downloadable on the
  Releases page and their published manifests keep both platform entries.
- **From v0.1.1**, `latest.json` carries only the `darwin-aarch64` entry, so existing Linux
  installs find no update at the `/releases/latest/` endpoint and silently stay on their version
  (intended — Linux installs no longer receive updates).
- The `build-linux` release job, the `full gate (linux)` CI job, and `scripts/smoke-linux.sh` were
  removed with this change; the platform-agnostic core is still built + tested headless on Linux
  runners by the `core-linux` and `seam-guard` CI jobs (R1 — architecture verification, not product
  support).

## Release metadata (E-2a)

The `v0.0.1` release identity is fixed and **machine-checked** by
[`scripts/check-release-metadata.sh`](../scripts/check-release-metadata.sh) (run it in CI before a
release build):

| Field | Value | Where |
|---|---|---|
| Version | `0.0.1` | `Cargo.toml` `[workspace.package]` (source of truth), `app/package.json`, `tauri.conf.json` |
| Product name | `Termixion` | `tauri.conf.json` `productName` |
| Bundle identifier | `dev.termixion.terminal` | `tauri.conf.json` `identifier` |
| Release asset | **`Termixion_0.0.1_aarch64.dmg`** | the only artifact for v0.0.1 (Apple-silicon only; Q-g M1 Pro) |

The script asserts the three version fields are equal and that `identifier` / `productName` exactly match
`dev.termixion.terminal` / `Termixion` (so a rename can't slip through), then prints the expected asset name.
Any drift fails the check (and, once wired, the release job).

> **Bundle target.** Normal/local `cargo tauri build` produces the `.app` only (`bundle.targets: ["app"]`
> in `tauri.conf.json`, to keep local builds fast). The **`.dmg` is produced by the E-2 release pipeline**,
> which must build with the `dmg` bundle target (via `tauri-action` / a release-only bundle target). E-2
> owns producing and verifying that `.dmg`; E-2a only fixes its name + identity.

## Auto-update (trmx-48) — the updater signing key + manifest

The app self-updates (Settings → About → "Check for updates"). The in-app updater reads a signed
manifest from a fixed endpoint and verifies the downloaded artifact against a **public** key baked into
the app; the matching **private** key signs the artifact at release time.

**What is committed (safe):** the default [`tauri.conf.json`](../crates/termixion-tauri/tauri.conf.json)
carries the **public** key (`plugins.updater.pubkey`) and the endpoint
(`https://github.com/xinquan568/termixion/releases/latest/download/latest.json`) — inert without the
build-time signing flag, so dev/debug builds can check for updates but never require the key. The
release-only overlay
[`crates/termixion-tauri/tauri.updater.conf.json`](../crates/termixion-tauri/tauri.updater.conf.json)
adds only `bundle.createUpdaterArtifacts: true`, applied **only** by the release job (`--config
tauri.updater.conf.json`), so the default `cargo tauri build --debug` in CI never needs the signing key.

**Update-bearing releases must be full releases (not prereleases).** The endpoint above resolves only to
the newest *published, non-prerelease* release, so `release.yml` publishes update releases as full
(still `--draft` for sign-off).

**What is a secret (never committed, R5):**

| Secret | What it is | How to get it |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | The updater **private** key (minisign) — signs the update artifact | `cargo tauri signer generate -w ~/.tauri/termixion-updater.key`, then paste the **private** key file's contents. **Required** — the release job's guard fails without it. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The password for that key (if you set one) | Chosen at `signer generate` time. Optional — omit if the key has no password. |

**Rotating / issuing the keypair (one-time):**

1. `cargo tauri signer generate -w ~/.tauri/termixion-updater.key` → prints a **public** key and writes
   the **private** key file. Keep the private key out of the repo (`.gitignore` blocks `*.key`).
2. Put the **public** key into `tauri.updater.conf.json` (`plugins.updater.pubkey`) if you rotated it.
3. Add `TAURI_SIGNING_PRIVATE_KEY` (the private key file's contents) as a GitHub Actions secret; add
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if the key has one.

**What the release job does (trmx-48 additions):** with the overlay applied and the key present,
tauri-action produces a **signed** updater artifact (`*.app.tar.gz` + `.sig`) alongside the notarized
`.dmg`; the "Assemble updater manifest" step writes `latest.json` (version, pub_date, the `.sig`
contents, and the artifact URL for `darwin-aarch64`) and the publish step attaches the `.dmg`, the
`.app.tar.gz`, and `latest.json` to the Release.

**End-to-end verification (at REL-1 / after a real release):** build and install version *A*, publish a
higher version *B* through this pipeline, then in *A* open Settings → About → "Check now": it should
detect *B*, download, verify the signature, and offer "Restart to update". A tampered artifact (wrong
signature) must be **rejected**. This live check needs two real signed releases and is done at release
time — it is out of scope for the PR's CI.

## Rollback — what to do about a bad release (trmx-242)

**Read this before reaching for anything.** The updater only ever moves FORWARD: it installs when
`version > current`. So the thing you cannot do is **recall a bad version N from clients already
running it** — there is no downgrade, no un-publish that reaches them. What you can do is contain
and then supersede.

1. **Contain.** Delete (or un-publish) release N on GitHub. This stops *further* downloads and stops
   `latest.json` offering it to anyone who has not yet updated. It does nothing for installs that
   already took N — that is what step 2 is for.
2. **Supersede — through main, not from the old tag.** A higher version number carrying the older
   code is the only shape the updater will deliver as a repair. Get there by *restoring the code*,
   not by tagging the old commit:

   - Branch from **current main** and restore the N-1 *application* code onto it (e.g.
     `git checkout v<N-1> -- crates/ app/`), keeping the current release infrastructure —
     workflows, scripts, gates — as it is on main.
   - Apply the N+1 version bump (`[workspace.package]` version, `app/package.json`,
     `tauri.conf.json` — `scripts/check-release-metadata.sh` requires all three to agree with the
     tag) plus whatever compatibility changes step 3 turns up.
   - Merge it to main and **let main CI go green on the merge commit**.
   - Tag **that** commit `v<N+1>`.

   Do not tag the N-1 commit itself, or a new commit based directly on it. The `ci-green` job
   (trmx-242) requires the released SHA to be an ancestor of `origin/main` *and* to have a green
   push-to-main `ci.yml` run of its own; an old tag has neither, so the release would be refused
   before it built — during an incident, which is the worst moment to discover it.
3. **Mind the state.** N+1 is *older code with a newer version*, so it must tolerate anything N wrote
   — a migrated config, a new cache format, a settings key N introduced. Check that before shipping,
   or the repair reproduces the outage in a different way.
4. Then fix forward properly in N+2.

Because `update.autoDownload` is on by default (`app/src/update/useUpdateAuthority.ts`), a bad
`latest.json` reaches every installed copy on next launch without anyone choosing it. That is the
reason step 1 is first.

**This is a manual procedure.** Nothing in CI performs it.

## Signing-key compromise (trmx-242)

**minisign has no revocation.** If the updater signing key leaks, anyone holding it can sign an
update this app will install and trust. There are two different situations and conflating them is
dangerous.

### Before any evidence the key has been used

This is a race you may still win, and it is *migration*, not recovery.

1. **Contain first.** Freeze releases. Rotate the credentials that can serve or alter the manifest
   and the release assets (GitHub tokens, any hosting/CDN credentials). A leaked signing key is much
   less useful to an attacker who cannot publish.
2. **Ship the successor.** Publish an emergency release **signed by the OLD key** whose payload
   carries the **NEW public key**, so existing clients accept it and thereafter trust only the new
   key.
3. **Rotate.** Retire the old key; store the new one only in GitHub Actions secrets (R5); publish the
   new pubkey wherever the old one was documented.

### After any evidence the key has been used

**Stop treating this as a key-rotation problem.** A compromised key cannot authenticate its own
successor: any client an attacker can reach, they can reach with an equally valid signature, and
step 2 above buys nothing against someone already exercising it. Assume some installs have taken a
malicious update.

- The updater is **the compromised channel**, so it cannot be the recovery channel.
- Recovery is **out-of-band**: an announcement through a channel the attacker does not control,
  pointing at a fresh install from a source users can verify independently.
- Treat it as an incident: work out what was served, to whom, and for how long; rotate every related
  credential; and expect that "the updater will fix it" is exactly the assumption an attacker is
  relying on.

**This is a manual procedure.** Nothing in CI performs it.

## Release profile (E-3)

`[profile.release]` in the workspace `Cargo.toml` is tuned for a small, fast desktop binary: `opt-level=3`,
`lto="thin"`, `codegen-units=1`, `panic="abort"`, `strip=true`. (`panic="abort"` is auto-overridden to
unwind for test/bench, so `cargo test` is unaffected.) Installed size is printed in CI as an **advisory**
NFR-2 smoke, not a gate, for v0.0.1.
