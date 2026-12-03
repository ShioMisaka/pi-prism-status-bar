---
name: release
description: Tag a version and publish the GitHub Release for pi-prism-status-bar. Use when the user wants to release, cut a version, tag, or publish — and before creating any git tag or GitHub Release.
---

# Release

The agent runs the whole release but never starts one on its own, and never tags before the user has said yes to a specific version and its contents.

## 1. Check the ground

- `git status` is clean; `git switch main && git pull` is a no-op; `git log origin/main..main` is empty.
- `gh run list --limit 1 --branch main` shows `success`. A red `main` is not released.
- Anything else: report it and stop.

## 2. Read what the release would contain

- Everything under `## [Unreleased]` in `CHANGELOG.md`. If the section is empty, say so and stop — there is nothing to release.
- Count the entries under Added, Changed, Removed and Fixed. `Internal` does not move the version.
- Propose the version from the current `package.json` one: any Added → minor (`0.4.0` → `0.5.0`); only Fixed → patch (`0.4.0` → `0.4.1`); a Removed, or a Changed that breaks a setting, → minor while the major is 0, major once it is 1 or more — say which and why.

## 3. Ask, then wait

Present, in the user's language:

> Release **v0.5.0** — 2 added, 1 changed, 4 fixed.
> - Added: …
> - Changed: …
> - Fixed: …
> Bump: minor — a new setting under `piPrism.tps`.
> Steps: CHANGELOG, package.json, PRISM_VERSION → commit `chore: 0.5.0` → push → CI green → tag `v0.5.0` → GitHub Release with these notes.

Then stop. Do nothing else until the user says yes to that version. If they change the version or the notes, present again.

## 4. Bump — three files, one commit

1. `CHANGELOG.md`: `## [Unreleased]` becomes `## [X.Y.Z] - YYYY-MM-DD`; add a fresh, empty `## [Unreleased]` above it.
2. `package.json`: `"version": "X.Y.Z"`.
3. `index.ts`: `PRISM_VERSION = "X.Y.Z"` — `test/entry.test.ts` fails when the two disagree.

`npm test` green, then `git commit -am "chore: X.Y.Z"` and `git push`.

## 5. Wait for CI, then tag

- Watch the run on this exact commit and let the exit code carry the verdict. A bare `gh run watch` has no run ID outside a TTY and exits 0 on a red run:

  ```bash
  sha=$(git rev-parse HEAD)
  until id=$(gh run list --branch main --limit 5 --json databaseId,headSha --jq ".[] | select(.headSha==\"$sha\") | .databaseId"); [ -n "$id" ]; do sleep 5; done
  gh run watch "$id" --exit-status
  ```

  If it exits non-zero, stop: a red `main` is not released. Do not tag before this passes.
- `git tag -a vX.Y.Z -m "vX.Y.Z"` and `git push origin vX.Y.Z`. A plain `git push` does not upload tags.

## 6. Publish

- Write the X.Y.Z section of `CHANGELOG.md` to a temp file; `gh release create vX.Y.Z --title "vX.Y.Z" --notes-file <file>`. No assets — users install from `git:`.
- `gh release view vX.Y.Z`; give the user the URL.
