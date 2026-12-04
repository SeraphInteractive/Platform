# Changelog

Release notes for the Project Stairway Blender add-on (`stairway_sync`).

## Unreleased

## v0.3.0-alpha.1 (2026-12-04)

- Added a `Sync & Push Scene Files` toggle in `4. Submit to Grab-box` so artists can push playblast-only submissions (`Render` or `Upload File`) without saving, link-checking, or pushing `.blend` scene files.
- Locked `4. Submit to Grab-box` (`Submit Claimed Shot` and playblast inputs) once a claimed task is submitted (`isSubmitted`) and waiting for supervisor review, keeping `Save WIP` available.
- Added live pre-render submission checks plus automatic unlocking and inline supervisor review notes when a submission is sent back with `revision_requested`.
- Rendered `Render` playblast videos into a temporary directory and cleaned them up automatically after upload so preview files stay out of `Shots/`.

## v0.2.2-alpha.1 (2026-12-03)

- Opened synced `.blend` scenes with Python auto-execution disabled (`use_scripts=False`) and added embedded script / scripted-driver warnings so Rigify UI rigs stay inspectable without running unknown scripts automatically.
- Blocked symlinks and unsafe/executable file extensions (`.exe`, `.dll`, `.bat`, `.sh`, `.lnk`, etc.) from workspace sync and added `.blend` magic-header verification before upload.
- Switched browser loopback sign-in to PKCE (`S256`) + POST callback handoff, removed legacy direct-token query callbacks, and deferred downloads of >256 MB workspace files until the background fingerprint check finishes.

## v0.2.1-alpha.1 (2026-12-03)

- Added a `Department Task (Leads)` push target and task selector in `3. Save WIP Checkpoint` so supervisors and admins can upload starter scenes into any open task folder without claiming it first.
- Added `Open / Init Task Scene` under `Department Task (Leads)` with a guard that prompts to pull first if remote files already exist for that task.
- Updated `Pull Latest` (`Assets + My Shot`) to explicitly report when a claimed task has no starter files on the server yet instead of silently showing up-to-date.
- Improved department folder routing using live `/departments` metadata alongside workspace tokens so tasks open and upload into the right folder.

## v0.2.0-alpha.1 (2026-12-03)

- Split `Save WIP` from `Submit Claimed Shot` and added a dedicated `4. Submit to Grab-box` section so WIP saves do not double as final shot turn-ins.
- Added playblast options when submitting (`Render` viewport H.264 MP4, `Upload File`, or `None`). Submitting auto-saves dirty `.blend` edits and pushes local shot changes first.
- Sessions, server preset, custom URLs, and workspace folder now save to `stairway_sync_auth.json` (`0600`) across restarts instead of needing `Save Preferences`, with startup auto-verify and clean reset on expired `401` tokens.
- Switched Discord login to single-use loopback auth codes scoped to workspace endpoints, with a static confirmation page after login.
- Added an automatic open/save link check popup that points to the exact object, material, node, or linked library referencing files outside the workspace, plus a one-click copy into `Assets/` or your shot and UDIM checks.
- Added studio Blender version mismatch warnings, live quota/freeze status (`Limits: X MB 24h | Y MB max`, `Assets R/W`), and multi-claim shot switching.
- Replaced hard deletes during pulls with `.stairway-trash/` backups and added `.stairwayignore` rules, upload retries, SHA verification checks, and optimistic version conflict checks.
- Cleaned up `R2` wording in panels and added full `importlib.reload` on add-on reload.

## v0.1.0-alpha.1 (2026-12-02)

- First alpha for Blender 4.0+ and 5.x (`Project Stairway Sync`).
- Local loopback (`127.0.0.1`) Discord sign-in for CLA-signed contributors plus manual session key verification.
- Unified `~/Stairway/` workspace layout with `Assets/` and `Shots/<department>/<shotCode>/` sync scopes (`Assets + My Shot`, `Assets Only`, `Assets + Department`, `Everything`).
- SHA-256 cached scanning, presigned single/multipart uploads and downloads, deletion sync, relative-path cleanup, and over-quota Discord DM supervisor approvals.
